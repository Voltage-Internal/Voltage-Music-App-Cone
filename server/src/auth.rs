//! Passwords, session tokens, and the extractors that turn a request into a signed-in user.
//!
//! - Passwords are hashed with Argon2id and never stored or logged as text.
//! - A session token is 32 random bytes. The server keeps only its SHA-256 hash, so a copy of
//!   the database can't be used to sign in as anyone.

use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use rand::rngs::OsRng;
use rand::RngCore;
use argon2::Argon2;
use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::header::AUTHORIZATION;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use sha2::{Digest, Sha256};

use crate::db;
use crate::error::ApiErr;
use crate::AppState;

pub async fn hash_password(password: String) -> Result<String, ApiErr> {
    // Argon2 is deliberately slow (~50 ms); keep it off the async runtime.
    tokio::task::spawn_blocking(move || {
        let salt = SaltString::generate(&mut OsRng);
        Argon2::default().hash_password(password.as_bytes(), &salt).map(|h| h.to_string())
    })
    .await
    .map_err(|_| ApiErr::internal())?
    .map_err(|_| ApiErr::internal())
}

/// Hash of a password nobody has, checked when the username doesn't exist, so a wrong
/// username takes as long as a wrong password and response times don't reveal which accounts exist.
const DUMMY_HASH: &str = "$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$5bMfSEmGSz9VYFPyhC0lB0mRYw1y6lSmbIlXHFc4sGQ";

pub async fn verify_password(password: String, hash: Option<String>) -> bool {
    tokio::task::spawn_blocking(move || {
        let real = hash.is_some();
        let hash = hash.unwrap_or_else(|| DUMMY_HASH.to_string());
        let ok = PasswordHash::new(&hash)
            .map(|h| Argon2::default().verify_password(password.as_bytes(), &h).is_ok())
            .unwrap_or(false);
        real && ok
    })
    .await
    .unwrap_or(false)
}

pub fn new_token() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn token_hash(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

fn bearer(parts: &Parts) -> Option<String> {
    let value = parts.headers.get(AUTHORIZATION)?.to_str().ok()?;
    let token = value.strip_prefix("Bearer ")?.trim();
    // Tokens are 43 base64url characters; reject anything else before touching the database.
    (token.len() == 43 && token.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
        .then(|| token.to_string())
}

/// A signed-in request. Rejects with 401 when the token is missing or no longer valid.
pub struct Authed {
    pub user_id: i64,
    pub token_hash: Vec<u8>,
}

impl FromRequestParts<AppState> for Authed {
    type Rejection = ApiErr;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let token = bearer(parts).ok_or_else(ApiErr::unauthorized)?;
        let hash = token_hash(&token);
        let lookup = hash.clone();
        let user_id = state
            .db
            .call(move |c| db::session_user(c, &lookup))
            .await?
            .ok_or_else(ApiErr::unauthorized)?;
        Ok(Self { user_id, token_hash: hash })
    }
}

/// A request that may or may not be signed in, for public pages that show more to friends.
pub struct MaybeAuthed(pub Option<i64>);

impl FromRequestParts<AppState> for MaybeAuthed {
    type Rejection = ApiErr;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let Some(token) = bearer(parts) else { return Ok(Self(None)) };
        let hash = token_hash(&token);
        Ok(Self(state.db.call(move |c| db::session_user(c, &hash)).await?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dummy_hash_parses() {
        assert!(PasswordHash::new(DUMMY_HASH).is_ok());
    }

    #[test]
    fn tokens_are_unique_and_43_chars() {
        let a = new_token();
        let b = new_token();
        assert_eq!(a.len(), 43);
        assert_ne!(a, b);
    }
}
