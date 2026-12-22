//! Talking to the Voltage account server.
//!
//! All requests go through Rust instead of the web page: the page's content security policy
//! can stay locked down (it doesn't need to know the server's address), and the session token
//! never touches JavaScript. The token lives in Windows Credential Manager, not in a file.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use reqwest::{Method, StatusCode};
use serde::de::DeserializeOwned;
use serde::Serialize;
use voltage_shared::{
    ApiError, FriendsList, LoginRequest, NowPlayingTrack, NowPlayingUpdate, PasswordChange, Profile, ProfileUpdate, RegisterRequest,
    Session, LibraryDoc, LibraryPut};

const KEYRING_SERVICE: &str = "VoltagePlayer";
const KEYRING_USER: &str = "session";

/// Server address baked in at build time, so an installer can ship pointing at your server:
/// `set VOLTAGE_SERVER_URL=https://music.example.com` before `cargo tauri build`.
/// Without it, the user enters a server address in the app. Release builds get it from a CI secret.
pub const DEFAULT_SERVER: Option<&str> = option_env!("VOLTAGE_SERVER_URL");

/// A session token and the server that issued it, the only one it's ever sent to.
#[derive(Clone)]
struct Token {
    value: String,
    /// `None` for a sign-in saved before 0.4.6; it then belongs to the first server it's used with.
    server: Option<String>,
}

impl Token {
    /// Saved as "<token> <server>", or just the token by versions before 0.4.6.
    fn parse(saved: &str) -> Option<Self> {
        let (value, server) = match saved.split_once(' ') {
            Some((v, s)) => (v, Some(s.to_string())),
            None => (saved, None),
        };
        (value.len() == 43).then(|| Self { value: value.to_string(), server })
    }
}

pub struct Account {
    http: reqwest::Client,
    server: Mutex<Option<String>>,
    token: Mutex<Option<Token>>,
    /// Avatars and banners by file name. Names are random per upload, so entries never go stale.
    images: Mutex<HashMap<String, (Vec<u8>, String)>>,
    /// Whether the token is saved to Windows Credential Manager. Off in tests, so they never
    /// touch the real saved sign-in.
    persist: bool,
}

fn keyring() -> Option<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).ok()
}

/// What a library save did: saved as `version`, or refused because another device saved first.
#[derive(Debug, serde::Serialize)]
#[serde(tag = "result", rename_all = "lowercase")]
pub enum LibrarySave {
    Saved { version: i64 },
    Conflict { current: LibraryDoc },
}

impl Account {
    pub fn new() -> Self {
        let token = keyring().and_then(|e| e.get_password().ok()).and_then(|t| Token::parse(&t));
        Self::build(token, true)
    }

    #[cfg(test)]
    fn ephemeral() -> Self {
        Self::build(None, false)
    }

    /// The address used when none is set: the built-in server, or in debug builds a server on
    /// this PC, so you can try accounts without hosting anything.
    fn default_server(persist: bool) -> Option<String> {
        DEFAULT_SERVER
            .or(if cfg!(debug_assertions) && persist { Some("http://127.0.0.1:8787") } else { None })
            .map(str::to_string)
    }

    fn build(token: Option<Token>, persist: bool) -> Self {
        let default = Self::default_server(persist);
        Self {
            http: reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(8))
                .timeout(Duration::from_secs(30))
                .build()
                .unwrap_or_default(),
            server: Mutex::new(default),
            token: Mutex::new(token),
            images: Mutex::new(HashMap::new()),
            persist,
        }
    }

    /// Sets the server address after checking it is a plain http(s) URL.
    pub fn set_server(&self, url: &str) -> Result<(), String> {
        let url = url.trim().trim_end_matches('/');
        if url.is_empty() {
            // An empty box means "back to the built-in server".
            *self.server.lock().unwrap_or_else(|e| e.into_inner()) = Self::default_server(self.persist);
            return Ok(());
        }
        let parsed = reqwest::Url::parse(url).map_err(|_| "That doesn't look like a web address.".to_string())?;
        if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
            return Err("The server address should start with https://".into());
        }
        *self.server.lock().unwrap_or_else(|e| e.into_inner()) = Some(url.to_string());
        Ok(())
    }

    pub fn server(&self) -> Option<String> {
        self.server.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn base(&self) -> Result<String, String> {
        self.server().ok_or_else(|| "Add your Voltage server's address in Settings first.".into())
    }

    /// The session token for `server`, or `None` when signed out or signed in to a different one.
    fn token_for(&self, server: &str) -> Option<String> {
        let token = self.token.lock().unwrap_or_else(|e| e.into_inner()).clone()?;
        match token.server {
            Some(s) => (s == server).then_some(token.value),
            None => {
                self.store_token(Some((&token.value, server)));
                Some(token.value)
            }
        }
    }

    pub fn signed_in(&self) -> bool {
        self.server().is_some_and(|s| self.token_for(&s).is_some())
    }

    /// Saves a token with the server that issued it, or forgets the current one.
    fn store_token(&self, token: Option<(&str, &str)>) {
        *self.token.lock().unwrap_or_else(|e| e.into_inner()) =
            token.map(|(t, server)| Token { value: t.to_string(), server: Some(server.to_string()) });
        if !self.persist {
            return;
        }
        if let Some(entry) = keyring() {
            let _ = match token {
                Some((t, server)) => entry.set_password(&format!("{t} {server}")),
                None => entry.delete_credential(),
            };
        }
    }

    fn net_error(&self, e: reqwest::Error) -> String {
        let server = self.server().unwrap_or_default();
        if e.is_timeout() {
            format!("The Voltage server at {server} took too long to answer.")
        } else {
            format!("Can't reach the Voltage server at {server}. Check the address in Settings, or whether it's running.")
        }
    }

    async fn send(&self, method: Method, path: &str, body: Body, auth: bool) -> Result<reqwest::Response, String> {
        self.send_to(&self.base()?, method, path, body, auth).await
    }

    async fn send_to(&self, server: &str, method: Method, path: &str, body: Body, auth: bool) -> Result<reqwest::Response, String> {
        let mut req = self.http.request(method, format!("{server}/api{path}"));
        if auth {
            let token = self.token_for(server).ok_or("You're signed out.")?;
            req = req.bearer_auth(token);
        }
        req = match body {
            Body::None => req,
            Body::Json(v) => req.json(&v),
            Body::Bytes(b) => req.body(b),
        };
        let resp = req.send().await.map_err(|e| self.net_error(e))?;
        let status = resp.status();
        if status.is_success() {
            return Ok(resp);
        }
        if status == StatusCode::UNAUTHORIZED && auth {
            // The session expired or was signed out elsewhere: forget it.
            self.store_token(None);
        }
        Err(resp
            .json::<ApiError>()
            .await
            .map(|e| e.error)
            .unwrap_or_else(|_| format!("The server answered with an error ({status}).")))
    }

    async fn json<T: DeserializeOwned>(&self, method: Method, path: &str, body: Body, auth: bool) -> Result<T, String> {
        read_json(self.send(method, path, body, auth).await?).await
    }

    pub async fn register(&self, req: RegisterRequest) -> Result<Profile, String> {
        self.start_session("/auth/register", Body::json(&req)).await
    }

    pub async fn login(&self, req: LoginRequest) -> Result<Profile, String> {
        self.start_session("/auth/login", Body::json(&req)).await
    }

    /// Signs in or up, and saves the token with the server that answered.
    async fn start_session(&self, path: &str, body: Body) -> Result<Profile, String> {
        let server = self.base()?;
        let resp = self.send_to(&server, Method::POST, path, body, false).await?;
        let s: Session = read_json(resp).await?;
        self.store_token(Some((&s.token, &server)));
        Ok(s.profile)
    }

    /// Changes the password; the server signs out every other device.
    pub async fn change_password(&self, req: PasswordChange) -> Result<(), String> {
        self.send(Method::POST, "/me/password", Body::json(&req), true).await.map(drop)
    }

    pub async fn logout(&self) {
        if self.signed_in() {
            let _ = self.send(Method::POST, "/auth/logout", Body::None, true).await;
        }
        self.store_token(None);
    }

    /// Your profile, or `None` when signed out or the session has ended.
    pub async fn me(&self) -> Result<Option<Profile>, String> {
        if !self.signed_in() || self.server().is_none() {
            return Ok(None);
        }
        match self.json::<Profile>(Method::GET, "/me", Body::None, true).await {
            Ok(p) => Ok(Some(p)),
            Err(_) if !self.signed_in() => Ok(None), // the token was rejected and cleared
            Err(e) => Err(e),
        }
    }

    pub async fn update(&self, up: ProfileUpdate) -> Result<Profile, String> {
        self.json(Method::PATCH, "/me", Body::json(&up), true).await
    }

    pub async fn upload(&self, slot: &str, bytes: Vec<u8>) -> Result<Profile, String> {
        let path = match slot {
            "avatar" => "/me/avatar",
            "banner" => "/me/banner",
            _ => return Err("Unknown image slot.".into()),
        };
        self.json(Method::PUT, path, Body::Bytes(bytes), true).await
    }

    pub async fn profile(&self, username: &str) -> Result<Profile, String> {
        if !voltage_shared::valid_username(&username.to_lowercase()) {
            return Err("No one has that username.".into());
        }
        let auth = self.signed_in();
        self.json(Method::GET, &format!("/users/{}", username.to_lowercase()), Body::None, auth).await
    }

    pub async fn friends(&self) -> Result<FriendsList, String> {
        self.json(Method::GET, "/friends", Body::None, true).await
    }

    pub async fn friend(&self, username: &str, add: bool) -> Result<Profile, String> {
        let name = username.trim().trim_start_matches('@').to_lowercase();
        if !voltage_shared::valid_username(&name) {
            return Err("No one has that username.".into());
        }
        let method = if add { Method::POST } else { Method::DELETE };
        self.json(method, &format!("/friends/{name}"), Body::None, true).await
    }

    /// Your library as last saved from any device.
    pub async fn library(&self) -> Result<LibraryDoc, String> {
        self.json(Method::GET, "/me/library", Body::None, true).await
    }

    /// Saves your library on top of `base_version`. A conflict (another device saved first) isn't
    /// an error: it comes back with the current library so the caller can merge and retry.
    pub async fn save_library(&self, base_version: i64, data: serde_json::Value) -> Result<LibrarySave, String> {
        let server = self.base()?;
        let token = self.token_for(&server).ok_or("You're signed out.")?;
        let resp = self
            .http
            .put(format!("{server}/api/me/library"))
            .bearer_auth(token)
            .json(&LibraryPut { base_version, data })
            .send()
            .await
            .map_err(|e| self.net_error(e))?;
        let status = resp.status();
        if status.is_success() {
            Ok(LibrarySave::Saved { version: read_json::<LibraryDoc>(resp).await?.version })
        } else if status == StatusCode::CONFLICT {
            Ok(LibrarySave::Conflict { current: read_json(resp).await? })
        } else {
            if status == StatusCode::UNAUTHORIZED {
                self.store_token(None);
            }
            Err(resp.json::<ApiError>().await.map(|e| e.error).unwrap_or_else(|_| format!("The server answered with an error ({status}).")))
        }
    }

    pub async fn now_playing(&self, track: Option<NowPlayingTrack>) -> Result<(), String> {
        if !self.signed_in() || self.server().is_none() {
            return Ok(());
        }
        self.send(Method::PUT, "/me/now-playing", Body::json(&NowPlayingUpdate { track }), true).await?;
        Ok(())
    }

    /// Fetches an avatar or banner for the `voltage://localhost/img/<name>` protocol.
    pub async fn image(&self, name: &str) -> Option<(Vec<u8>, String)> {
        let valid = name.split_once('.').is_some_and(|(stem, ext)| {
            stem.len() == 32 && stem.bytes().all(|b| b.is_ascii_hexdigit()) && matches!(ext, "png" | "jpg" | "gif" | "webp")
        });
        if !valid {
            return None;
        }
        if let Some(hit) = self.images.lock().ok().and_then(|m| m.get(name).cloned()) {
            return Some(hit);
        }
        let resp = self.http.get(format!("{}/api/images/{name}", self.base().ok()?)).send().await.ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let mime = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .filter(|m| m.starts_with("image/"))
            .unwrap_or("image/png")
            .to_string();
        let bytes = resp.bytes().await.ok()?.to_vec();
        if let Ok(mut m) = self.images.lock() {
            if m.len() > 300 {
                m.clear();
            }
            m.insert(name.to_string(), (bytes.clone(), mime.clone()));
        }
        Some((bytes, mime))
    }
}

async fn read_json<T: DeserializeOwned>(resp: reqwest::Response) -> Result<T, String> {
    resp.json().await.map_err(|_| "The server sent something this version of Voltage doesn't understand.".into())
}

enum Body {
    None,
    Json(serde_json::Value),
    Bytes(Vec<u8>),
}

impl Body {
    fn json<T: Serialize>(v: &T) -> Self {
        Body::Json(serde_json::to_value(v).unwrap_or(serde_json::Value::Null))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The app's real client against the real server on a random port: sign-up, profile edits,
    /// avatar upload and proxying, friends, now playing, sign-out, and error messages.
    #[tokio::test(flavor = "multi_thread")]
    async fn talks_to_a_real_server() {
        let dir = tempfile::tempdir().unwrap();
        let app = voltage_server::app(dir.path()).unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(voltage_server::serve(listener, app, std::future::pending()));
        let server = format!("http://{addr}/");

        let alice = Account::ephemeral();
        assert!(alice.me().await.unwrap().is_none(), "no server yet means signed out");
        alice.set_server(&server).unwrap();
        assert_eq!(alice.server().unwrap(), format!("http://{addr}"), "trailing slash trimmed");

        let p = alice
            .register(RegisterRequest { username: "alice".into(), password: "correct horse".into(), display_name: Some("Alice".into()), email: Some("alice@example.com".into()) })
            .await
            .unwrap();
        assert_eq!(p.display_name, "Alice");
        assert!(alice.signed_in());
        assert_eq!(alice.me().await.unwrap().unwrap().username, "alice");

        let p = alice.update(ProfileUpdate { bio: Some("hi".into()), ..Default::default() }).await.unwrap();
        assert_eq!(p.bio, "hi");

        let png = [&[0x89u8, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A][..], &[7u8; 32]].concat();
        let p = alice.upload("avatar", png.clone()).await.unwrap();
        let name = p.avatar.unwrap();
        let (bytes, mime) = alice.image(&name).await.expect("avatar served through the proxy");
        assert_eq!(bytes, png);
        assert_eq!(mime, "image/png");
        assert!(alice.image("../../voltage.db").await.is_none(), "proxy refuses non-image names");

        let bob = Account::ephemeral();
        bob.set_server(&server).unwrap();
        bob.register(RegisterRequest { username: "bob".into(), password: "correct horse".into(), display_name: None, email: Some("bob@example.com".into()) }).await.unwrap();
        assert_eq!(alice.friend("@Bob", true).await.unwrap().relation, voltage_shared::Relation::Outgoing);
        assert_eq!(bob.friends().await.unwrap().incoming.len(), 1);
        assert_eq!(bob.friend("alice", true).await.unwrap().relation, voltage_shared::Relation::Friend);

        alice
            .now_playing(Some(NowPlayingTrack { kind: "yt".into(), id: "kPa7bsKwL-c".into(), title: "Family Matters".into(), artist: "Skye Newman".into(), cover: None, position_ms: 61_000, paused: false }))
            .await
            .unwrap();
        // Bob can join at Alice's second: her position plus how long ago she sent it.
        let np = bob.profile("alice").await.unwrap().now_playing.unwrap();
        assert_eq!(np.title, "Family Matters");
        assert_eq!(np.position_ms, 61_000);
        assert!(!np.paused);
        assert!((0..5_000).contains(&np.age_ms), "age {}", np.age_ms);

        let err = bob.login(LoginRequest { username: "alice".into(), password: "wrong password".into() }).await.unwrap_err();
        assert_eq!(err, "Wrong username or password.");

        alice.logout().await;
        assert!(!alice.signed_in());
        assert!(alice.me().await.unwrap().is_none());

        // Changing the password keeps this sign-in, and a wrong one doesn't end it.
        let pw = |c: &str| PasswordChange { current: c.into(), new: "battery staple".into() };
        assert_eq!(bob.change_password(pw("nope nope")).await.unwrap_err(), "That isn't your current password.");
        bob.change_password(pw("correct horse")).await.unwrap();
        assert!(bob.me().await.unwrap().is_some());

        // The token goes only to the server that issued it, and works again on return.
        bob.set_server("http://127.0.0.1:9").unwrap();
        assert!(!bob.signed_in());
        assert!(bob.me().await.unwrap().is_none(), "no request, so no connection error");
        bob.set_server(&server).unwrap();
        assert!(bob.me().await.unwrap().is_some());

        let lost = Account::ephemeral();
        lost.set_server("http://127.0.0.1:9").unwrap();
        let err = lost.login(LoginRequest { username: "x".into(), password: "y".into() }).await.unwrap_err();
        assert!(err.contains("Can't reach the Voltage server"), "{err}");
        assert!(lost.set_server("ftp://example.com").is_err());
        assert!(lost.set_server("not a url").is_err());
    }

    #[test]
    fn saved_sign_ins_keep_their_server() {
        let t = "a".repeat(43);
        let new = Token::parse(&format!("{t} https://a.example")).unwrap();
        assert_eq!((new.value.as_str(), new.server.as_deref()), (t.as_str(), Some("https://a.example")));
        assert!(Token::parse("short").is_none());

        // From before 0.4.6: belongs to the first server it's used with, and no other.
        let acct = Account::build(Token::parse(&t), false);
        acct.set_server("https://a.example").unwrap();
        assert!(acct.signed_in());
        acct.set_server("https://b.example").unwrap();
        assert!(!acct.signed_in());
    }
}
