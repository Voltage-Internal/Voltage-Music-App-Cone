//! SQLite storage: users, sessions and friendships.

use std::path::Path;
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection, OptionalExtension};
use voltage_shared::{NowPlaying, Profile, Relation};

use crate::error::ApiErr;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS users (
    id             INTEGER PRIMARY KEY,
    username       TEXT NOT NULL UNIQUE,
    password_hash  TEXT NOT NULL,
    display_name   TEXT NOT NULL,
    bio            TEXT NOT NULL DEFAULT '',
    accent         TEXT NOT NULL DEFAULT '#ffd400',
    avatar         TEXT,
    banner         TEXT,
    now_playing    TEXT,
    now_playing_at INTEGER,
    created_at     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash BLOB PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    last_used  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS libraries (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    version    INTEGER NOT NULL,
    data       TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS friendships (
    requester  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    addressee  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    accepted   INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (requester, addressee)
);
CREATE INDEX IF NOT EXISTS friendships_addressee ON friendships(addressee);
"#;

/// A session unused for this long stops working, and the user signs in again.
const SESSION_IDLE_SECS: i64 = 90 * 24 * 3600;
/// Now playing older than this counts as stale: the app stopped without saying so.
const NOW_PLAYING_STALE_SECS: i64 = 15 * 60;

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Changes for databases created by older versions. Accounts made before emails were required
/// keep a NULL email and go on signing in as before.
fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let has_email: bool = conn
        .prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'email'")?
        .exists([])?;
    if !has_email {
        conn.execute_batch("ALTER TABLE users ADD COLUMN email TEXT")?;
    }
    conn.execute_batch("CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users(email) WHERE email IS NOT NULL")
}

#[derive(Clone)]
pub struct Db(Arc<Mutex<Connection>>);

impl Db {
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        let conn = Connection::open(path)?;
        conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;")?;
        conn.execute_batch(SCHEMA)?;
        migrate(&conn)?;
        Ok(Self(Arc::new(Mutex::new(conn))))
    }

    /// Runs `f` with the connection on a blocking thread, keeping disk work off the async runtime.
    pub async fn call<T, F>(&self, f: F) -> Result<T, ApiErr>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T, ApiErr> + Send + 'static,
    {
        let db = Arc::clone(&self.0);
        tokio::task::spawn_blocking(move || {
            let mut conn = db.lock().unwrap_or_else(|e| e.into_inner());
            f(&mut conn)
        })
        .await
        .map_err(|_| ApiErr::internal())?
    }
}

pub struct UserRow {
    pub id: i64,
    pub username: String,
    pub display_name: String,
    pub bio: String,
    pub accent: String,
    pub avatar: Option<String>,
    pub banner: Option<String>,
    pub now_playing: Option<String>,
    pub now_playing_at: Option<i64>,
    pub created_at: i64,
}

const USER_COLS: &str =
    "id, username, display_name, bio, accent, avatar, banner, now_playing, now_playing_at, created_at";

fn row_to_user(r: &rusqlite::Row<'_>) -> rusqlite::Result<UserRow> {
    Ok(UserRow {
        id: r.get(0)?,
        username: r.get(1)?,
        display_name: r.get(2)?,
        bio: r.get(3)?,
        accent: r.get(4)?,
        avatar: r.get(5)?,
        banner: r.get(6)?,
        now_playing: r.get(7)?,
        now_playing_at: r.get(8)?,
        created_at: r.get(9)?,
    })
}

pub fn insert_user(c: &Connection, username: &str, email: &str, hash: &str, display_name: &str) -> Result<i64, ApiErr> {
    match c.execute(
        "INSERT INTO users (username, email, password_hash, display_name, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![username, email, hash, display_name, now()],
    ) {
        Ok(_) => Ok(c.last_insert_rowid()),
        Err(rusqlite::Error::SqliteFailure(e, msg)) if e.code == rusqlite::ErrorCode::ConstraintViolation => {
            Err(ApiErr::conflict(if msg.as_deref().is_some_and(|m| m.contains("email")) {
                "That email already has an account."
            } else {
                "That username is taken."
            }))
        }
        Err(e) => Err(e.into()),
    }
}

pub fn user_by_id(c: &Connection, id: i64) -> Result<Option<UserRow>, ApiErr> {
    Ok(c.query_row(&format!("SELECT {USER_COLS} FROM users WHERE id = ?1"), [id], row_to_user).optional()?)
}

pub fn user_by_name(c: &Connection, username: &str) -> Result<Option<UserRow>, ApiErr> {
    Ok(c.query_row(&format!("SELECT {USER_COLS} FROM users WHERE username = ?1"), [username], row_to_user).optional()?)
}

pub fn password_hash(c: &Connection, username: &str) -> Result<Option<(i64, String)>, ApiErr> {
    Ok(c.query_row("SELECT id, password_hash FROM users WHERE username = ?1", [username], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?)
}

pub fn password_hash_by_id(c: &Connection, id: i64) -> Result<String, ApiErr> {
    Ok(c.query_row("SELECT password_hash FROM users WHERE id = ?1", [id], |r| r.get(0))?)
}

/// Sets a new password and signs out every session except `keep`.
pub fn change_password(c: &mut Connection, id: i64, hash: &str, keep: &[u8]) -> Result<(), ApiErr> {
    let tx = c.transaction()?;
    tx.execute("UPDATE users SET password_hash = ?1 WHERE id = ?2", params![hash, id])?;
    tx.execute("DELETE FROM sessions WHERE user_id = ?1 AND token_hash <> ?2", params![id, keep])?;
    tx.commit()?;
    Ok(())
}

pub fn create_session(c: &Connection, token_hash: &[u8], user_id: i64) -> Result<(), ApiErr> {
    let t = now();
    c.execute(
        "INSERT INTO sessions (token_hash, user_id, created_at, last_used) VALUES (?1, ?2, ?3, ?3)",
        params![token_hash, user_id, t],
    )?;
    Ok(())
}

/// Resolves a session token to its user, refreshing its last-used time.
pub fn session_user(c: &Connection, token_hash: &[u8]) -> Result<Option<i64>, ApiErr> {
    let t = now();
    let found: Option<(i64, i64)> = c
        .query_row("SELECT user_id, last_used FROM sessions WHERE token_hash = ?1", [token_hash], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    match found {
        Some((uid, last)) if t - last < SESSION_IDLE_SECS => {
            // Writing on every request is wasteful; an hour's resolution is plenty.
            if t - last > 3600 {
                c.execute("UPDATE sessions SET last_used = ?1 WHERE token_hash = ?2", params![t, token_hash])?;
            }
            Ok(Some(uid))
        }
        Some(_) => {
            c.execute("DELETE FROM sessions WHERE token_hash = ?1", [token_hash])?;
            Ok(None)
        }
        None => Ok(None),
    }
}

pub fn delete_session(c: &Connection, token_hash: &[u8]) -> Result<(), ApiErr> {
    c.execute("DELETE FROM sessions WHERE token_hash = ?1", [token_hash])?;
    Ok(())
}

pub fn update_profile(c: &Connection, id: i64, display_name: Option<&str>, bio: Option<&str>, accent: Option<&str>) -> Result<(), ApiErr> {
    if let Some(v) = display_name {
        c.execute("UPDATE users SET display_name = ?1 WHERE id = ?2", params![v, id])?;
    }
    if let Some(v) = bio {
        c.execute("UPDATE users SET bio = ?1 WHERE id = ?2", params![v, id])?;
    }
    if let Some(v) = accent {
        c.execute("UPDATE users SET accent = ?1 WHERE id = ?2", params![v, id])?;
    }
    Ok(())
}

#[derive(Clone, Copy)]
pub enum ImageSlot {
    Avatar,
    Banner,
}

/// Stores a new image name and returns the old one, so the caller can delete its file.
pub fn set_image(c: &Connection, id: i64, slot: ImageSlot, name: &str) -> Result<Option<String>, ApiErr> {
    let col = match slot {
        ImageSlot::Avatar => "avatar",
        ImageSlot::Banner => "banner",
    };
    let old: Option<String> = c.query_row(&format!("SELECT {col} FROM users WHERE id = ?1"), [id], |r| r.get(0))?;
    c.execute(&format!("UPDATE users SET {col} = ?1 WHERE id = ?2"), params![name, id])?;
    Ok(old)
}

pub fn set_now_playing(c: &Connection, id: i64, json: Option<&str>) -> Result<(), ApiErr> {
    c.execute(
        "UPDATE users SET now_playing = ?1, now_playing_at = ?2 WHERE id = ?3",
        params![json, json.map(|_| now()), id],
    )?;
    Ok(())
}

/// The saved library: (version, JSON text). (0, None) when nothing is saved yet.
pub fn library(c: &Connection, id: i64) -> Result<(i64, Option<String>), ApiErr> {
    Ok(c.query_row("SELECT version, data FROM libraries WHERE user_id = ?1", params![id], |r| Ok((r.get(0)?, Some(r.get(1)?))))
        .optional()?
        .unwrap_or((0, None)))
}

/// Saves the library if `base` is still the current version. Ok(new version), or Err with the
/// current version and data when another device saved first.
pub fn save_library(c: &mut Connection, id: i64, base: i64, data: &str) -> Result<Result<i64, (i64, Option<String>)>, ApiErr> {
    let tx = c.transaction()?;
    let current = library(&tx, id)?;
    if current.0 != base {
        return Ok(Err(current));
    }
    let next = base + 1;
    tx.execute(
        "INSERT INTO libraries (user_id, version, data, updated_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(user_id) DO UPDATE SET version = excluded.version, data = excluded.data, updated_at = excluded.updated_at",
        params![id, next, data, now()],
    )?;
    tx.commit()?;
    Ok(Ok(next))
}

pub fn relation(c: &Connection, me: i64, other: i64) -> Result<Relation, ApiErr> {
    if me == other {
        return Ok(Relation::Me);
    }
    let row: Option<(i64, bool)> = c
        .query_row(
            "SELECT requester, accepted FROM friendships
             WHERE (requester = ?1 AND addressee = ?2) OR (requester = ?2 AND addressee = ?1)",
            params![me, other],
            |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0)),
        )
        .optional()?;
    Ok(match row {
        Some((_, true)) => Relation::Friend,
        Some((req, false)) if req == me => Relation::Outgoing,
        Some(_) => Relation::Incoming,
        None => Relation::None,
    })
}

pub fn friend_count(c: &Connection, id: i64) -> Result<u32, ApiErr> {
    Ok(c.query_row(
        "SELECT COUNT(*) FROM friendships WHERE accepted = 1 AND (requester = ?1 OR addressee = ?1)",
        [id],
        |r| r.get::<_, i64>(0),
    )? as u32)
}

/// Sends a friend request, or accepts theirs if they already asked. Returns the new relation.
pub fn add_friend(c: &Connection, me: i64, other: i64) -> Result<Relation, ApiErr> {
    match relation(c, me, other)? {
        Relation::Me => Err(ApiErr::bad("You can't add yourself.")),
        Relation::Friend => Ok(Relation::Friend),
        Relation::Outgoing => Ok(Relation::Outgoing),
        Relation::Incoming => {
            c.execute("UPDATE friendships SET accepted = 1 WHERE requester = ?1 AND addressee = ?2", params![other, me])?;
            Ok(Relation::Friend)
        }
        Relation::None => {
            c.execute(
                "INSERT INTO friendships (requester, addressee, accepted, created_at) VALUES (?1, ?2, 0, ?3)",
                params![me, other, now()],
            )?;
            Ok(Relation::Outgoing)
        }
    }
}

/// Unfriends, cancels your request, or declines theirs.
pub fn remove_friend(c: &Connection, me: i64, other: i64) -> Result<(), ApiErr> {
    c.execute(
        "DELETE FROM friendships WHERE (requester = ?1 AND addressee = ?2) OR (requester = ?2 AND addressee = ?1)",
        params![me, other],
    )?;
    Ok(())
}

/// (friends, incoming requests, outgoing requests) as user ids, newest first.
pub fn friend_ids(c: &Connection, me: i64) -> Result<(Vec<i64>, Vec<i64>, Vec<i64>), ApiErr> {
    let mut stmt = c.prepare(
        "SELECT requester, addressee, accepted FROM friendships
         WHERE requester = ?1 OR addressee = ?1 ORDER BY created_at DESC",
    )?;
    let rows = stmt.query_map([me], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)? != 0)))?;
    let (mut friends, mut incoming, mut outgoing) = (vec![], vec![], vec![]);
    for row in rows {
        let (req, addr, accepted) = row?;
        let other = if req == me { addr } else { req };
        if accepted {
            friends.push(other);
        } else if req == me {
            outgoing.push(other);
        } else {
            incoming.push(other);
        }
    }
    Ok((friends, incoming, outgoing))
}

/// Builds the profile `viewer` gets to see. Now playing is shown only to the owner and friends.
pub fn profile(c: &Connection, u: &UserRow, viewer: Option<i64>) -> Result<Profile, ApiErr> {
    let relation = match viewer {
        Some(v) => relation(c, v, u.id)?,
        None => Relation::None,
    };
    let fresh = u.now_playing_at.is_some_and(|t| now() - t < NOW_PLAYING_STALE_SECS);
    let now_playing = if matches!(relation, Relation::Me | Relation::Friend) && fresh {
        u.now_playing.as_deref().and_then(|j| serde_json::from_str::<NowPlaying>(j).ok()).map(|mut np| {
            if np.updated_ms > 0 {
                np.age_ms = (now_ms() - np.updated_ms).max(0);
            }
            np
        })
    } else {
        None
    };
    Ok(Profile {
        username: u.username.clone(),
        display_name: u.display_name.clone(),
        bio: u.bio.clone(),
        accent: u.accent.clone(),
        avatar: u.avatar.clone(),
        banner: u.banner.clone(),
        created_at: u.created_at,
        friends: friend_count(c, u.id)?,
        now_playing,
        relation,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_databases_gain_an_email_column_and_keep_their_accounts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("old.db");
        {
            let c = Connection::open(&path).unwrap();
            c.execute_batch(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
                 display_name TEXT NOT NULL, bio TEXT NOT NULL DEFAULT '', accent TEXT NOT NULL DEFAULT '#ffd400',
                 avatar TEXT, banner TEXT, now_playing TEXT, now_playing_at INTEGER, created_at INTEGER NOT NULL);
                 INSERT INTO users (username, password_hash, display_name, created_at) VALUES ('old', 'h', 'Old', 1);",
            )
            .unwrap();
        }
        let db = Db::open(&path).unwrap();
        let c = db.0.lock().unwrap();
        let email: Option<String> = c.query_row("SELECT email FROM users WHERE username = 'old'", [], |r| r.get(0)).unwrap();
        assert_eq!(email, None);
        insert_user(&c, "new1", "a@b.co", "h", "New").unwrap();
        assert!(insert_user(&c, "new2", "a@b.co", "h", "New").is_err());
        drop(c);
        Db::open(&path).unwrap(); // a second open must not fail on the existing column
    }
}
