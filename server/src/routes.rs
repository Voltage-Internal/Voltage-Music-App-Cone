//! HTTP API, all under `/api`.

use std::net::SocketAddr;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{ConnectInfo, DefaultBodyLimit, Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use voltage_shared::{
    limits, valid_email, valid_username, FriendsList, LibraryDoc, LibraryPut, LoginRequest, NowPlaying, NowPlayingUpdate,
    PasswordChange, Profile, ProfileUpdate, RegisterRequest, Session,
};

use crate::auth::{self, Authed, MaybeAuthed};
use crate::db::{self, ImageSlot};
use crate::error::ApiErr;
use crate::images;
use crate::AppState;

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/auth/register", post(register))
        .route("/auth/login", post(login))
        .route("/auth/logout", post(logout))
        .route("/me", get(me).patch(update_me))
        .route("/me/password", post(change_password))
        .route("/me/avatar", put(upload_avatar).layer(DefaultBodyLimit::max(limits::AVATAR_BYTES_MAX + 1)))
        .route("/me/banner", put(upload_banner).layer(DefaultBodyLimit::max(limits::BANNER_BYTES_MAX + 1)))
        .route("/me/now-playing", put(now_playing))
        .route("/me/library", get(library).put(save_library).layer(DefaultBodyLimit::max(limits::LIBRARY_BYTES_MAX + 1024)))
        .route("/users/{username}", get(user))
        .route("/friends", get(friends))
        .route("/friends/{username}", post(add_friend).delete(remove_friend))
        .route("/images/{name}", get(image));
    Router::new()
        .nest("/api", api)
        // JSON bodies are small; image routes raise this for themselves.
        .layer(DefaultBodyLimit::max(64 * 1024))
        .layer(axum::middleware::from_fn_with_state(state.clone(), guard))
        .with_state(state)
}

/// Every request: a per-address budget, so one client can't flood the server, and headers
/// that stop browsers sniffing types, framing responses or leaking referrers.
async fn guard(
    State(st): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    let ip = client_ip(addr, req.headers());
    // An open app polls about 10 times a minute; 240 leaves room for browsing and image loads.
    if !st.limiter.allow(&format!("all:{ip}"), 240, Duration::from_secs(60)) {
        return ApiErr::too_many().into_response();
    }
    let is_image = req.uri().path().starts_with("/api/images/");
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    h.insert(header::X_CONTENT_TYPE_OPTIONS, header::HeaderValue::from_static("nosniff"));
    h.insert(header::X_FRAME_OPTIONS, header::HeaderValue::from_static("DENY"));
    h.insert(header::REFERRER_POLICY, header::HeaderValue::from_static("no-referrer"));
    h.insert(header::STRICT_TRANSPORT_SECURITY, header::HeaderValue::from_static("max-age=31536000"));
    // The API serves data and images, never pages: nothing may run, embed or frame it.
    h.insert(header::CONTENT_SECURITY_POLICY, header::HeaderValue::from_static("default-src 'none'; frame-ancestors 'none'"));
    h.insert(header::HeaderName::from_static("permissions-policy"), header::HeaderValue::from_static("camera=(), microphone=(), geolocation=(), interest-cohort=()"));
    h.insert(header::HeaderName::from_static("cross-origin-resource-policy"), header::HeaderValue::from_static("same-origin"));
    if !is_image {
        h.insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-store"));
    }
    res
}

/// Behind cloudflared or Caddy the connection comes from localhost, and the visitor's address is
/// in `CF-Connecting-IP` or in the last `X-Forwarded-For` entry, which the proxy itself appends.
/// Those headers are only trusted on loopback connections, because anyone connecting directly
/// could set them to dodge rate limits.
fn client_ip(addr: SocketAddr, headers: &HeaderMap) -> String {
    if addr.ip().is_loopback() {
        if let Some(ip) = headers.get("cf-connecting-ip").and_then(|v| v.to_str().ok()) {
            return ip.trim().to_string();
        }
        let last = headers
            .get_all("x-forwarded-for")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .last();
        if let Some(ip) = last {
            return ip.to_string();
        }
    }
    addr.ip().to_string()
}

fn check_password(pw: &str) -> Result<(), ApiErr> {
    let n = pw.chars().count();
    if n < limits::PASSWORD_MIN {
        return Err(ApiErr::bad(format!("Use at least {} characters for your password.", limits::PASSWORD_MIN)));
    }
    if pw.len() > limits::PASSWORD_MAX {
        return Err(ApiErr::bad("That password is too long."));
    }
    Ok(())
}

fn clean_text(s: &str, max: usize, multiline: bool, field: &str) -> Result<String, ApiErr> {
    let cleaned: String = s
        .trim()
        .chars()
        .filter(|c| !c.is_control() || (multiline && *c == '\n'))
        .collect();
    if cleaned.chars().count() > max {
        return Err(ApiErr::bad(format!("{field} can be up to {max} characters.")));
    }
    Ok(cleaned)
}

fn own_profile(c: &rusqlite::Connection, id: i64) -> Result<Profile, ApiErr> {
    let u = db::user_by_id(c, id)?.ok_or_else(ApiErr::unauthorized)?;
    db::profile(c, &u, Some(id))
}

async fn register(
    State(st): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<RegisterRequest>,
) -> Result<Json<Session>, ApiErr> {
    let ip = client_ip(addr, &headers);
    if !st.limiter.allow(&format!("register:{ip}"), 10, Duration::from_secs(3600)) {
        return Err(ApiErr::too_many());
    }
    let username = req.username.trim().to_lowercase();
    if !valid_username(&username) {
        return Err(ApiErr::bad(format!(
            "Usernames are {}-{} characters: lowercase letters, numbers, underscores and dots.",
            limits::USERNAME_MIN,
            limits::USERNAME_MAX
        )));
    }
    check_password(&req.password)?;
    let email = req.email.as_deref().unwrap_or("").trim().to_lowercase();
    if email.is_empty() {
        return Err(ApiErr::bad("Add your email to create an account. If you don't see an email box, update Voltage Player."));
    }
    if !valid_email(&email) {
        return Err(ApiErr::bad("That doesn't look like an email address."));
    }
    let display = clean_text(req.display_name.as_deref().unwrap_or(&username), limits::DISPLAY_NAME_MAX, false, "Display name")?;
    let display = if display.is_empty() { username.clone() } else { display };

    let hash = auth::hash_password(req.password).await?;
    let token = auth::new_token();
    let th = auth::token_hash(&token);
    let profile = st
        .db
        .call(move |c| {
            let tx = c.transaction()?;
            let id = db::insert_user(&tx, &username, &email, &hash, &display)?;
            db::create_session(&tx, &th, id)?;
            let p = own_profile(&tx, id)?;
            tx.commit()?;
            Ok(p)
        })
        .await?;
    tracing::info!("new account: {}", profile.username);
    Ok(Json(Session { token, profile }))
}

async fn login(
    State(st): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<LoginRequest>,
) -> Result<Json<Session>, ApiErr> {
    let ip = client_ip(addr, &headers);
    if !st.limiter.allow(&format!("login:{ip}"), 20, Duration::from_secs(60)) {
        return Err(ApiErr::too_many());
    }
    let username = req.username.trim().to_lowercase();
    // No account has such a name, and the limiter below would keep it in memory whatever its size.
    if !valid_username(&username) {
        return Err(ApiErr::new(StatusCode::UNAUTHORIZED, "Wrong username or password."));
    }
    // Ten wrong passwords pause that account for 15 minutes from that address only, so a typo or
    // a stranger guessing can't lock the owner out. A hundred an hour from all addresses pauses
    // the account everywhere, which stops guessing spread across many addresses.
    let fail_key = format!("login-fail:{username}:{ip}");
    let account_key = format!("login-fail:{username}");
    if st.limiter.count(&fail_key, Duration::from_secs(900)) >= 10
        || st.limiter.count(&account_key, Duration::from_secs(3600)) >= 100
    {
        return Err(ApiErr::too_many());
    }

    let name = username.clone();
    let found = st.db.call(move |c| db::password_hash(c, &name)).await?;
    let (id, hash) = match found {
        Some((id, h)) => (Some(id), Some(h)),
        None => (None, None),
    };
    if req.password.len() > limits::PASSWORD_MAX || !auth::verify_password(req.password, hash).await {
        st.limiter.record(&fail_key);
        st.limiter.record(&account_key);
        return Err(ApiErr::new(StatusCode::UNAUTHORIZED, "Wrong username or password."));
    }
    let id = id.ok_or_else(ApiErr::internal)?;

    let token = auth::new_token();
    let th = auth::token_hash(&token);
    let profile = st
        .db
        .call(move |c| {
            db::create_session(c, &th, id)?;
            own_profile(c, id)
        })
        .await?;
    Ok(Json(Session { token, profile }))
}

async fn logout(State(st): State<AppState>, a: Authed) -> Result<StatusCode, ApiErr> {
    let th = a.token_hash;
    st.db.call(move |c| db::delete_session(c, &th)).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn me(State(st): State<AppState>, a: Authed) -> Result<Json<Profile>, ApiErr> {
    let id = a.user_id;
    Ok(Json(st.db.call(move |c| own_profile(c, id)).await?))
}

async fn update_me(State(st): State<AppState>, a: Authed, Json(up): Json<ProfileUpdate>) -> Result<Json<Profile>, ApiErr> {
    let display = match up.display_name.as_deref() {
        Some(d) => {
            let d = clean_text(d, limits::DISPLAY_NAME_MAX, false, "Display name")?;
            if d.is_empty() {
                return Err(ApiErr::bad("Display name can't be empty."));
            }
            Some(d)
        }
        None => None,
    };
    let bio = up.bio.as_deref().map(|b| clean_text(b, limits::BIO_MAX, true, "Bio")).transpose()?;
    let accent = match up.accent.as_deref() {
        Some(a) if a.len() == 7 && a.starts_with('#') && a[1..].bytes().all(|b| b.is_ascii_hexdigit()) => Some(a.to_lowercase()),
        Some(_) => return Err(ApiErr::bad("Accent colours look like #ffd400.")),
        None => None,
    };
    let id = a.user_id;
    let p = st
        .db
        .call(move |c| {
            db::update_profile(c, id, display.as_deref(), bio.as_deref(), accent.as_deref())?;
            own_profile(c, id)
        })
        .await?;
    Ok(Json(p))
}

/// Changes the password and signs out every other device.
async fn change_password(State(st): State<AppState>, a: Authed, Json(req): Json<PasswordChange>) -> Result<StatusCode, ApiErr> {
    if !st.limiter.allow(&format!("password:{}", a.user_id), 10, Duration::from_secs(900)) {
        return Err(ApiErr::too_many());
    }
    check_password(&req.new)?;
    let id = a.user_id;
    let old = st.db.call(move |c| db::password_hash_by_id(c, id)).await?;
    // Not a 401: the app takes that as "this session has ended".
    if req.current.len() > limits::PASSWORD_MAX || !auth::verify_password(req.current, Some(old)).await {
        return Err(ApiErr::bad("That isn't your current password."));
    }
    let hash = auth::hash_password(req.new).await?;
    st.db.call(move |c| db::change_password(c, id, &hash, &a.token_hash)).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn upload(st: AppState, a: Authed, body: Bytes, slot: ImageSlot, max: usize) -> Result<Json<Profile>, ApiErr> {
    if !st.limiter.allow(&format!("upload:{}", a.user_id), 30, Duration::from_secs(3600)) {
        return Err(ApiErr::too_many());
    }
    let name = images::store(&st.images_dir, &body, max).await?;
    let id = a.user_id;
    let new = name.clone();
    let (old, profile) = st
        .db
        .call(move |c| {
            let old = db::set_image(c, id, slot, &new)?;
            Ok((old, own_profile(c, id)?))
        })
        .await?;
    if let Some(old) = old {
        images::remove(&st.images_dir, &old).await;
    }
    Ok(Json(profile))
}

async fn upload_avatar(State(st): State<AppState>, a: Authed, body: Bytes) -> Result<Json<Profile>, ApiErr> {
    upload(st, a, body, ImageSlot::Avatar, limits::AVATAR_BYTES_MAX).await
}

async fn upload_banner(State(st): State<AppState>, a: Authed, body: Bytes) -> Result<Json<Profile>, ApiErr> {
    upload(st, a, body, ImageSlot::Banner, limits::BANNER_BYTES_MAX).await
}

async fn now_playing(State(st): State<AppState>, a: Authed, Json(up): Json<NowPlayingUpdate>) -> Result<StatusCode, ApiErr> {
    if !st.limiter.allow(&format!("np:{}", a.user_id), 30, Duration::from_secs(60)) {
        return Err(ApiErr::too_many());
    }
    let json = match up.track {
        None => None,
        Some(t) => {
            let kind = match t.kind.as_str() {
                "yt" | "local" => t.kind,
                _ => return Err(ApiErr::bad("Unknown track kind.")),
            };
            // Friends can play a YouTube id; a local file path means nothing to them, and
            // would leak the folder layout of your PC, so it is dropped.
            let id = if kind == "yt"
                && t.id.len() == 11
                && t.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            {
                t.id
            } else {
                String::new()
            };
            let cover = t.cover.filter(|u| u.starts_with("https://") && u.len() <= 500);
            // No song runs a day; anything longer is a bad value.
            let position_ms = t.position_ms.min(24 * 3600 * 1000);
            let np = NowPlaying {
                kind,
                id,
                title: clean_text(&t.title, 200, false, "Title")?,
                artist: clean_text(&t.artist, 200, false, "Artist")?,
                cover,
                since: db::now() - (position_ms / 1000) as i64,
                position_ms,
                paused: t.paused,
                updated_ms: db::now_ms(),
                age_ms: 0,
            };
            Some(serde_json::to_string(&np).map_err(|_| ApiErr::internal())?)
        }
    };
    let id = a.user_id;
    st.db.call(move |c| db::set_now_playing(c, id, json.as_deref())).await?;
    Ok(StatusCode::NO_CONTENT)
}

fn library_doc(version: i64, data: Option<String>) -> Result<LibraryDoc, ApiErr> {
    let data = data.map(|d| serde_json::from_str(&d)).transpose().map_err(|_| ApiErr::internal())?;
    Ok(LibraryDoc { version, data })
}

/// Your liked songs, playlists and recent plays, as last saved from any of your devices.
async fn library(State(st): State<AppState>, a: Authed) -> Result<Json<LibraryDoc>, ApiErr> {
    let id = a.user_id;
    let (version, data) = st.db.call(move |c| db::library(c, id)).await?;
    Ok(Json(library_doc(version, data)?))
}

async fn save_library(State(st): State<AppState>, a: Authed, Json(put): Json<LibraryPut>) -> Result<Response, ApiErr> {
    if !st.limiter.allow(&format!("lib:{}", a.user_id), 60, Duration::from_secs(60)) {
        return Err(ApiErr::too_many());
    }
    if !put.data.is_object() {
        return Err(ApiErr::bad("A library must be a JSON object."));
    }
    let data = serde_json::to_string(&put.data).map_err(|_| ApiErr::internal())?;
    if data.len() > limits::LIBRARY_BYTES_MAX {
        return Err(ApiErr::new(StatusCode::PAYLOAD_TOO_LARGE, "Your library is too big to save."));
    }
    let (id, base) = (a.user_id, put.base_version);
    match st.db.call(move |c| db::save_library(c, id, base, &data)).await? {
        Ok(version) => Ok(Json(LibraryDoc { version, data: None }).into_response()),
        // Another device saved first: send what's there so the client can merge and retry.
        Err((version, data)) => Ok((StatusCode::CONFLICT, Json(library_doc(version, data)?)).into_response()),
    }
}

async fn user(State(st): State<AppState>, MaybeAuthed(viewer): MaybeAuthed, Path(username): Path<String>) -> Result<Json<Profile>, ApiErr> {
    let username = username.to_lowercase();
    if !valid_username(&username) {
        return Err(ApiErr::not_found("No one has that username."));
    }
    let p = st
        .db
        .call(move |c| {
            let u = db::user_by_name(c, &username)?.ok_or_else(|| ApiErr::not_found("No one has that username."))?;
            db::profile(c, &u, viewer)
        })
        .await?;
    Ok(Json(p))
}

async fn friends(State(st): State<AppState>, a: Authed) -> Result<Json<FriendsList>, ApiErr> {
    let me = a.user_id;
    let list = st
        .db
        .call(move |c| {
            let (f, i, o) = db::friend_ids(c, me)?;
            let load = |ids: Vec<i64>| -> Result<Vec<Profile>, ApiErr> {
                let mut out = Vec::with_capacity(ids.len());
                for id in ids {
                    if let Some(u) = db::user_by_id(c, id)? {
                        out.push(db::profile(c, &u, Some(me))?);
                    }
                }
                Ok(out)
            };
            let mut friends = load(f)?;
            // People listening right now come first.
            friends.sort_by_key(|p| (p.now_playing.is_none(), p.display_name.to_lowercase()));
            Ok(FriendsList { friends, incoming: load(i)?, outgoing: load(o)? })
        })
        .await?;
    Ok(Json(list))
}

async fn friend_action(st: AppState, a: Authed, username: String, add: bool) -> Result<Json<Profile>, ApiErr> {
    if !st.limiter.allow(&format!("friend:{}", a.user_id), 60, Duration::from_secs(3600)) {
        return Err(ApiErr::too_many());
    }
    let username = username.to_lowercase();
    if !valid_username(&username) {
        return Err(ApiErr::not_found("No one has that username."));
    }
    let me = a.user_id;
    let p = st
        .db
        .call(move |c| {
            let u = db::user_by_name(c, &username)?.ok_or_else(|| ApiErr::not_found("No one has that username."))?;
            if add {
                db::add_friend(c, me, u.id)?;
            } else {
                db::remove_friend(c, me, u.id)?;
            }
            db::profile(c, &u, Some(me))
        })
        .await?;
    Ok(Json(p))
}

async fn add_friend(State(st): State<AppState>, a: Authed, Path(username): Path<String>) -> Result<Json<Profile>, ApiErr> {
    friend_action(st, a, username, true).await
}

async fn remove_friend(State(st): State<AppState>, a: Authed, Path(username): Path<String>) -> Result<Json<Profile>, ApiErr> {
    friend_action(st, a, username, false).await
}

async fn image(State(st): State<AppState>, Path(name): Path<String>) -> Result<Response, ApiErr> {
    let path = images::path(&st.images_dir, &name).ok_or_else(|| ApiErr::not_found("No such image."))?;
    let bytes = tokio::fs::read(path).await.map_err(|_| ApiErr::not_found("No such image."))?;
    Ok((
        [
            (header::CONTENT_TYPE, images::content_type(&name)),
            // Names are random per upload, so a cached copy never goes stale.
            (header::CACHE_CONTROL, "public, max-age=31536000, immutable"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        bytes,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&'static str, &'static str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in pairs {
            h.append(*k, v.parse().unwrap());
        }
        h
    }

    #[test]
    fn proxy_headers_only_count_on_loopback() {
        let local: SocketAddr = "127.0.0.1:5000".parse().unwrap();
        let remote: SocketAddr = "203.0.113.9:5000".parse().unwrap();
        // Caddy appends the real address, so a forged first entry is ignored.
        let xff = headers(&[("x-forwarded-for", "1.1.1.1, 198.51.100.7")]);
        assert_eq!(client_ip(local, &xff), "198.51.100.7");
        assert_eq!(client_ip(remote, &xff), "203.0.113.9");
        let cf = headers(&[("cf-connecting-ip", "198.51.100.8"), ("x-forwarded-for", "10.0.0.1")]);
        assert_eq!(client_ip(local, &cf), "198.51.100.8");
        assert_eq!(client_ip(local, &HeaderMap::new()), "127.0.0.1");
    }
}
