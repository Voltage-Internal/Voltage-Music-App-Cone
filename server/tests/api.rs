//! End-to-end tests: start the real server on a random port with a fresh data folder and drive
//! it over HTTP, the same way the app does.

use reqwest::{Client, StatusCode};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use voltage_shared::{FriendsList, Profile, Relation, Session};

struct Server {
    base: String,
    http: Client,
    _dir: tempfile::TempDir,
}

impl Server {
    async fn start() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let app = voltage_server::app(dir.path()).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(voltage_server::serve(listener, app, std::future::pending()));
        Self { base: format!("http://{addr}/api"), http: Client::new(), _dir: dir }
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base)
    }

    async fn register(&self, username: &str) -> Session {
        let r = self
            .http
            .post(self.url("/auth/register"))
            .json(&json!({ "username": username, "password": "correct horse", "display_name": username.to_uppercase(), "email": format!("{username}@example.com") }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::OK, "register {username}: {}", r.text().await.unwrap());
        r.json().await.unwrap()
    }

    async fn get(&self, path: &str, token: Option<&str>) -> reqwest::Response {
        let mut req = self.http.get(self.url(path));
        if let Some(t) = token {
            req = req.bearer_auth(t);
        }
        req.send().await.unwrap()
    }
}

async fn error_of(r: reqwest::Response) -> String {
    r.json::<Value>().await.unwrap()["error"].as_str().unwrap_or_default().to_string()
}

#[tokio::test]
async fn register_login_logout() {
    let s = Server::start().await;
    let alice = s.register("alice").await;
    assert_eq!(alice.profile.username, "alice");
    assert_eq!(alice.profile.display_name, "ALICE");
    assert_eq!(alice.profile.relation, Relation::Me);

    // Same name again, in a different case, is taken.
    let r = s.http.post(s.url("/auth/register")).json(&json!({ "username": "Alice", "password": "another pass", "email": "other@example.com" })).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::CONFLICT);

    // New accounts need an email, one account per address, in any case.
    let r = s.http.post(s.url("/auth/register")).json(&json!({ "username": "dave", "password": "longenough" })).send().await.unwrap();
    assert!(error_of(r).await.contains("email"));
    let r = s.http.post(s.url("/auth/register")).json(&json!({ "username": "dave", "password": "longenough", "email": "not-an-email" })).send().await.unwrap();
    assert!(error_of(r).await.contains("doesn't look like an email"));
    let r = s.http.post(s.url("/auth/register")).json(&json!({ "username": "dave", "password": "longenough", "email": " ALICE@Example.com " })).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::CONFLICT);
    assert!(error_of(r).await.contains("email already has an account"));

    // Bad input is rejected with a readable reason.
    let r = s.http.post(s.url("/auth/register")).json(&json!({ "username": "x", "password": "longenough" })).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::BAD_REQUEST);
    let r = s.http.post(s.url("/auth/register")).json(&json!({ "username": "carol", "password": "short" })).send().await.unwrap();
    assert!(error_of(r).await.contains("at least 8"));

    // Wrong password and unknown user give the same answer.
    let wrong = s.http.post(s.url("/auth/login")).json(&json!({ "username": "alice", "password": "nope nope" })).send().await.unwrap();
    assert_eq!(wrong.status(), StatusCode::UNAUTHORIZED);
    let ghost = s.http.post(s.url("/auth/login")).json(&json!({ "username": "ghost", "password": "nope nope" })).send().await.unwrap();
    assert_eq!(ghost.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(error_of(wrong).await, error_of(ghost).await);

    let r = s.http.post(s.url("/auth/login")).json(&json!({ "username": "ALICE", "password": "correct horse" })).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let session: Session = r.json().await.unwrap();

    assert_eq!(s.get("/me", Some(&session.token)).await.status(), StatusCode::OK);
    assert_eq!(s.get("/me", None).await.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(s.get("/me", Some("not-a-real-token")).await.status(), StatusCode::UNAUTHORIZED);

    let r = s.http.post(s.url("/auth/logout")).bearer_auth(&session.token).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    assert_eq!(s.get("/me", Some(&session.token)).await.status(), StatusCode::UNAUTHORIZED);
    // The first session is unaffected by logging out the second.
    assert_eq!(s.get("/me", Some(&alice.token)).await.status(), StatusCode::OK);
}

#[tokio::test]
async fn profile_edits_and_images() {
    let s = Server::start().await;
    let a = s.register("dj_volt").await;

    let r = s.http.patch(s.url("/me")).bearer_auth(&a.token)
        .json(&json!({ "display_name": "  DJ Volt  ", "bio": "Bass\nand more bass", "accent": "#FF00AA" }))
        .send().await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let p: Profile = r.json().await.unwrap();
    assert_eq!(p.display_name, "DJ Volt");
    assert_eq!(p.bio, "Bass\nand more bass");
    assert_eq!(p.accent, "#ff00aa");

    let long_bio = "x".repeat(301);
    let r = s.http.patch(s.url("/me")).bearer_auth(&a.token).json(&json!({ "bio": long_bio })).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::BAD_REQUEST);
    let r = s.http.patch(s.url("/me")).bearer_auth(&a.token).json(&json!({ "accent": "red" })).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::BAD_REQUEST);

    // An SVG (or anything that isn't a real image) is refused, whatever it claims to be.
    let r = s.http.put(s.url("/me/avatar")).bearer_auth(&a.token).header("Content-Type", "image/png")
        .body("<svg onload=alert(1)>").send().await.unwrap();
    assert_eq!(r.status(), StatusCode::BAD_REQUEST);

    let png = [b"\x89PNG\r\n\x1a\n".as_slice(), &[0u8; 64]].concat();
    let r = s.http.put(s.url("/me/avatar")).bearer_auth(&a.token).body(png.clone()).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let p: Profile = r.json().await.unwrap();
    let name = p.avatar.expect("avatar set");
    assert!(name.ends_with(".png"));

    let img = s.get(&format!("/images/{name}"), None).await;
    assert_eq!(img.status(), StatusCode::OK);
    assert_eq!(img.headers()["content-type"], "image/png");
    assert_eq!(img.bytes().await.unwrap().as_ref(), png.as_slice());

    // Path tricks don't escape the images folder.
    assert_eq!(s.get("/images/..%2Fvoltage.db", None).await.status(), StatusCode::NOT_FOUND);

    // Oversized uploads are refused before they are stored.
    let huge = [b"\x89PNG\r\n\x1a\n".as_slice(), &vec![0u8; 4 * 1024 * 1024 + 10]].concat();
    let r = s.http.put(s.url("/me/avatar")).bearer_auth(&a.token).body(huge).send().await.unwrap();
    assert!(r.status().is_client_error());
}

#[tokio::test]
async fn friends_and_now_playing() {
    let s = Server::start().await;
    let alice = s.register("alice").await;
    let bob = s.register("bob").await;
    let carol = s.register("carol").await;

    // Alice asks, Bob sees the request and accepts by adding her back.
    let r = s.http.post(s.url("/friends/bob")).bearer_auth(&alice.token).send().await.unwrap();
    assert_eq!(r.json::<Profile>().await.unwrap().relation, Relation::Outgoing);
    let bobs: FriendsList = s.get("/friends", Some(&bob.token)).await.json().await.unwrap();
    assert_eq!(bobs.incoming.len(), 1);
    assert_eq!(bobs.incoming[0].username, "alice");
    let r = s.http.post(s.url("/friends/alice")).bearer_auth(&bob.token).send().await.unwrap();
    assert_eq!(r.json::<Profile>().await.unwrap().relation, Relation::Friend);

    let r = s.http.post(s.url("/friends/alice")).bearer_auth(&alice.token).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::BAD_REQUEST, "can't friend yourself");

    // Alice plays something. Bob (a friend) sees it; Carol and strangers don't.
    let track = json!({ "track": { "kind": "yt", "id": "kPa7bsKwL-c", "title": "Family Matters", "artist": "Skye Newman", "cover": "https://lh3.googleusercontent.com/x=w544-h544" } });
    let r = s.http.put(s.url("/me/now-playing")).bearer_auth(&alice.token).json(&track).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::NO_CONTENT);

    let seen_by_bob: Profile = s.get("/users/alice", Some(&bob.token)).await.json().await.unwrap();
    let np = seen_by_bob.now_playing.expect("friend sees now playing");
    assert_eq!(np.title, "Family Matters");
    assert_eq!(np.id, "kPa7bsKwL-c");
    let seen_by_carol: Profile = s.get("/users/alice", Some(&carol.token)).await.json().await.unwrap();
    assert!(seen_by_carol.now_playing.is_none());
    assert_eq!(seen_by_carol.relation, Relation::None);
    let seen_anon: Profile = s.get("/users/alice", None).await.json().await.unwrap();
    assert!(seen_anon.now_playing.is_none());
    assert_eq!(seen_anon.friends, 1);

    let bobs: FriendsList = s.get("/friends", Some(&bob.token)).await.json().await.unwrap();
    assert_eq!(bobs.friends.len(), 1);
    assert!(bobs.friends[0].now_playing.is_some());

    // A local file's path never reaches friends.
    let local = json!({ "track": { "kind": "local", "id": "C:/Users/alice/Music/secret.mp3", "title": "Demo", "artist": "Me", "cover": "voltage://localhost/abc" } });
    s.http.put(s.url("/me/now-playing")).bearer_auth(&alice.token).json(&local).send().await.unwrap();
    let np = s.get("/users/alice", Some(&bob.token)).await.json::<Profile>().await.unwrap().now_playing.unwrap();
    assert_eq!(np.id, "");
    assert!(np.cover.is_none());

    // Clearing it, and unfriending, both work.
    s.http.put(s.url("/me/now-playing")).bearer_auth(&alice.token).json(&json!({ "track": null })).send().await.unwrap();
    assert!(s.get("/users/alice", Some(&bob.token)).await.json::<Profile>().await.unwrap().now_playing.is_none());
    s.http.delete(s.url("/friends/alice")).bearer_auth(&bob.token).send().await.unwrap();
    let bobs: FriendsList = s.get("/friends", Some(&bob.token)).await.json().await.unwrap();
    assert!(bobs.friends.is_empty());

    assert_eq!(s.get("/users/nobody_here", None).await.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn login_attempts_are_limited() {
    let s = Server::start().await;
    s.register("target").await;
    let mut statuses = vec![];
    for _ in 0..12 {
        let r = s.http.post(s.url("/auth/login")).json(&json!({ "username": "target", "password": "guess guess" })).send().await.unwrap();
        statuses.push(r.status());
    }
    assert!(statuses.contains(&StatusCode::TOO_MANY_REQUESTS), "got {statuses:?}");
    // Even the right password is refused from the guessing address.
    let r = s.http.post(s.url("/auth/login")).json(&json!({ "username": "target", "password": "correct horse" })).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
    // The owner on another address still gets in.
    let r = s.http.post(s.url("/auth/login")).header("x-forwarded-for", "203.0.113.9")
        .json(&json!({ "username": "target", "password": "correct horse" })).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
}

#[tokio::test]
async fn every_route_is_rate_limited_and_hardened() {
    let s = Server::start().await;
    let r = s.http.get(s.url("/health")).send().await.unwrap();
    assert_eq!(r.headers()["x-content-type-options"], "nosniff");
    assert_eq!(r.headers()["x-frame-options"], "DENY");
    assert_eq!(r.headers()["cache-control"], "no-store");
    assert_eq!(r.headers()["content-security-policy"], "default-src 'none'; frame-ancestors 'none'");
    assert!(r.headers().contains_key("permissions-policy"));
    let mut limited = false;
    for _ in 0..260 {
        if s.http.get(s.url("/health")).send().await.unwrap().status() == StatusCode::TOO_MANY_REQUESTS {
            limited = true;
            break;
        }
    }
    assert!(limited, "one address should hit the per-minute limit");
}

#[tokio::test]
async fn library_saves_per_account_and_detects_conflicts() {
    let s = Server::start().await;
    let alice = s.register("alice").await;
    let bob = s.register("bobby").await;
    let put = |token: &str, base: i64, data: Value| s.http.put(s.url("/me/library")).bearer_auth(token.to_string()).json(&json!({ "base_version": base, "data": data })).send();

    // Nothing saved yet; signed-out requests are refused.
    let empty: Value = s.get("/me/library", Some(&alice.token)).await.json().await.unwrap();
    assert_eq!(empty, json!({ "version": 0, "data": null }));
    assert_eq!(s.get("/me/library", None).await.status(), StatusCode::UNAUTHORIZED);

    // A save from version 0 becomes version 1 and reads back.
    let lib = json!({ "liked": [{ "t": { "key": "yt:dQw4w9WgXcQ" }, "at": 1 }], "playlists": [] });
    let r = put(&alice.token, 0, lib.clone()).await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.json::<Value>().await.unwrap()["version"], 1);
    let got: Value = s.get("/me/library", Some(&alice.token)).await.json().await.unwrap();
    assert_eq!(got, json!({ "version": 1, "data": lib }));

    // A device still on version 0 gets 409 and the current library, to merge and retry.
    let r = put(&alice.token, 0, json!({ "liked": [] })).await.unwrap();
    assert_eq!(r.status(), StatusCode::CONFLICT);
    assert_eq!(r.json::<Value>().await.unwrap(), json!({ "version": 1, "data": lib }));

    // Each account has its own library, and only JSON objects are accepted.
    let theirs: Value = s.get("/me/library", Some(&bob.token)).await.json().await.unwrap();
    assert_eq!(theirs["version"], 0);
    assert_eq!(put(&bob.token, 0, json!([1, 2])).await.unwrap().status(), StatusCode::BAD_REQUEST);

    // Too big is refused before it's stored.
    let huge = json!({ "x": "a".repeat(voltage_shared::limits::LIBRARY_BYTES_MAX) });
    let r = put(&bob.token, 0, huge).await.unwrap();
    assert!(r.status() == StatusCode::PAYLOAD_TOO_LARGE, "got {}", r.status());
}

/// RUSTSEC-2026-0650: nested "RawValue" keys got past serde_json's depth limit and overflowed the
/// stack, which ends the whole process.
#[tokio::test]
async fn deeply_nested_library_is_refused() {
    let s = Server::start().await;
    let alice = s.register("alice").await;
    let mut nested = "1".to_string();
    for _ in 0..50 {
        let text = format!("{}{nested}{}", "[".repeat(120), "]".repeat(120)).replace('\\', "\\u005c").replace('"', "\\u0022");
        nested = format!(r#"{{"$serde_json::private::RawValue":"{text}"}}"#);
    }
    let body = format!(r#"{{"base_version":0,"data":{{"x":{nested}}}}}"#);
    let r = s.http.put(s.url("/me/library")).bearer_auth(&alice.token).header("content-type", "application/json").body(body).send().await.unwrap();
    assert!(r.status().is_client_error(), "got {}", r.status());
    assert_eq!(s.get("/health", None).await.status(), StatusCode::OK);
}

#[tokio::test]
async fn changing_the_password_signs_out_other_devices() {
    let s = Server::start().await;
    let here = s.register("alice").await;
    let login = |pw: &'static str| s.http.post(s.url("/auth/login")).json(&json!({ "username": "alice", "password": pw })).send();
    let there: Session = login("correct horse").await.unwrap().json().await.unwrap();
    let change = |current: &'static str, new: &'static str| {
        s.http.post(s.url("/me/password")).bearer_auth(&here.token).json(&json!({ "current": current, "new": new })).send()
    };

    // A wrong current password or a short new one changes nothing.
    assert_eq!(change("wrong wrong", "battery staple").await.unwrap().status(), StatusCode::BAD_REQUEST);
    assert_eq!(change("correct horse", "short").await.unwrap().status(), StatusCode::BAD_REQUEST);
    assert_eq!(s.get("/me", Some(&there.token)).await.status(), StatusCode::OK);

    assert_eq!(change("correct horse", "battery staple").await.unwrap().status(), StatusCode::NO_CONTENT);
    assert_eq!(s.get("/me", Some(&here.token)).await.status(), StatusCode::OK);
    assert_eq!(s.get("/me", Some(&there.token)).await.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(login("correct horse").await.unwrap().status(), StatusCode::UNAUTHORIZED);
    assert_eq!(login("battery staple").await.unwrap().status(), StatusCode::OK);
}

#[tokio::test]
async fn oversized_usernames_are_never_remembered() {
    let s = Server::start().await;
    // Past the ten-failure limit: these aren't counted per name, so the answer stays 401.
    for _ in 0..12 {
        let r = s.http.post(s.url("/auth/login")).json(&json!({ "username": "x".repeat(60_000), "password": "guess guess" })).send().await.unwrap();
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    }
}
