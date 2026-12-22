//! Types shared by the desktop app and the server.
//!
//! Keeping these in one crate means a message can never mean one thing on the client and
//! another on the server: if a shape changes, both sides stop compiling.

use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------------------
// Accounts and profiles
// ---------------------------------------------------------------------------

/// Limits the server enforces. The app checks the same numbers first for instant feedback.
pub mod limits {
    pub const USERNAME_MIN: usize = 3;
    pub const USERNAME_MAX: usize = 20;
    pub const PASSWORD_MIN: usize = 8;
    pub const PASSWORD_MAX: usize = 128;
    pub const DISPLAY_NAME_MAX: usize = 32;
    pub const BIO_MAX: usize = 300;
    pub const EMAIL_MAX: usize = 254;
    pub const AVATAR_BYTES_MAX: usize = 4 * 1024 * 1024;
    pub const BANNER_BYTES_MAX: usize = 8 * 1024 * 1024;
    /// A whole library (liked songs, playlists, recent plays) as JSON.
    pub const LIBRARY_BYTES_MAX: usize = 2 * 1024 * 1024;
}

/// Lowercase letters, digits, `_` and `.`, between the length limits.
pub fn valid_username(name: &str) -> bool {
    (limits::USERNAME_MIN..=limits::USERNAME_MAX).contains(&name.len())
        && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'.')
}

/// A plain shape check: one `@`, something before it, a dotted domain after it, no spaces.
/// Whether the address receives mail isn't checked.
pub fn valid_email(email: &str) -> bool {
    let Some((local, domain)) = email.split_once('@') else { return false };
    email.len() <= limits::EMAIL_MAX
        && !local.is_empty()
        && !domain.contains('@')
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && !email.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// How the person viewing a profile relates to its owner.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Relation {
    Me,
    Friend,
    /// You sent them a friend request.
    Outgoing,
    /// They sent you a friend request.
    Incoming,
    None,
}

/// A track as other people see it in your profile or their friends list.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NowPlaying {
    /// "yt" or "local".
    pub kind: String,
    /// YouTube video id for online tracks. Empty for local files, which friends can't play.
    pub id: String,
    pub title: String,
    pub artist: String,
    pub cover: Option<String>,
    /// Unix seconds when it started.
    pub since: i64,
    /// Where in the song they were when this was sent, in milliseconds.
    #[serde(default)]
    pub position_ms: u64,
    #[serde(default)]
    pub paused: bool,
    /// Server time of the update, Unix milliseconds. Stored; not needed by readers.
    #[serde(default)]
    pub updated_ms: i64,
    /// How long ago the update arrived, filled in by the server on each read, so a friend can
    /// join at the right second without trusting their own clock.
    #[serde(default)]
    pub age_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Profile {
    pub username: String,
    pub display_name: String,
    pub bio: String,
    /// `#rrggbb`, used for the banner when there is no banner image.
    pub accent: String,
    /// Image file names served at `/api/images/<name>`.
    pub avatar: Option<String>,
    pub banner: Option<String>,
    pub created_at: i64,
    pub friends: u32,
    /// Only visible to the owner and their friends.
    pub now_playing: Option<NowPlaying>,
    pub relation: Relation,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Session {
    pub token: String,
    pub profile: Profile,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct FriendsList {
    pub friends: Vec<Profile>,
    pub incoming: Vec<Profile>,
    pub outgoing: Vec<Profile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegisterRequest {
    pub username: String,
    pub password: String,
    pub display_name: Option<String>,
    /// Required for new accounts. Optional on the wire so an old app gets a clear error
    /// instead of a parse failure. Never shown on profiles.
    #[serde(default)]
    pub email: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoginRequest {
    pub username: String,
    pub password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PasswordChange {
    pub current: String,
    pub new: String,
}

/// Fields left out stay unchanged.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ProfileUpdate {
    pub display_name: Option<String>,
    pub bio: Option<String>,
    pub accent: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NowPlayingTrack {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub artist: String,
    pub cover: Option<String>,
    #[serde(default)]
    pub position_ms: u64,
    #[serde(default)]
    pub paused: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NowPlayingUpdate {
    /// `None` clears it, for when playback stops.
    pub track: Option<NowPlayingTrack>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiError {
    pub error: String,
}

// ---------------------------------------------------------------------------
// Listening rooms
// ---------------------------------------------------------------------------

/// Identifies a recording well enough for a client to tell whether its own copy is the same.
///
/// Rooms sync playback, never audio, so each client resolves this against its own library.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TrackId {
    pub artist: String,
    pub title: String,
    /// Duration in milliseconds, for distinguishing different cuts of the same song.
    pub duration_ms: u64,
}

/// What a room is doing right now. The server owns this; clients mirror it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoomState {
    pub track: Option<TrackId>,
    /// Playback position in milliseconds at `updated_at_unix_ms`.
    pub position_ms: u64,
    pub playing: bool,
    /// Server clock when this state was produced, so late joiners can work out where to start.
    pub updated_at_unix_ms: u64,
}

/// Client to server.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientMessage {
    Join { room_code: String },
    Leave,
    /// Only honoured from the room host.
    SetState { track: Option<TrackId>, position_ms: u64, playing: bool },
    Reaction { emoji: String },
    /// Round-trip measurement, so clients can compensate for latency.
    Ping { client_unix_ms: u64 },
}

/// Server to client.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMessage {
    Joined { room_code: String, host: bool, state: RoomState },
    State(RoomState),
    MemberJoined { username: String },
    MemberLeft { username: String },
    Reaction { username: String, emoji: String },
    Pong { client_unix_ms: u64, server_unix_ms: u64 },
    Error { message: String },
}

#[cfg(test)]
mod tests {
    #[test]
    fn email_shapes() {
        for ok in ["a@b.co", "first.last+tag@mail.example.org"] {
            assert!(super::valid_email(ok), "{ok}");
        }
        for bad in ["", "a", "a@b", "@b.co", "a@@b.co", "a b@c.co", "a@.co", "a@b.co."] {
            assert!(!super::valid_email(bad), "{bad}");
        }
    }

    use super::*;

    #[test]
    fn usernames() {
        assert!(valid_username("thecone"));
        assert!(valid_username("dj_volt.2"));
        assert!(!valid_username("ab"));
        assert!(!valid_username("TheCone"));
        assert!(!valid_username("has space"));
        assert!(!valid_username("../etc"));
    }
}

/// Your liked songs, playlists and recent plays, saved with your account so every device you sign
/// in on has them. The server stores `data` as given (a JSON object) and only checks its size.
/// `version` goes up by one on every save; 0 means nothing is saved yet.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryDoc {
    pub version: i64,
    pub data: Option<serde_json::Value>,
}

/// A save. `base_version` is the version the client last saw; if another device saved since,
/// the server answers 409 Conflict with the current [`LibraryDoc`] so the client can merge.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryPut {
    pub base_version: i64,
    pub data: serde_json::Value,
}
