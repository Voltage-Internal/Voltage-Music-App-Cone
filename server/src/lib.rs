//! Voltage account server: sign-up and sign-in, profiles with avatars and banners, friends,
//! and what each friend is listening to. Listening rooms come next.
//!
//! Everything lives in one data folder: a SQLite database and the uploaded images. Run it on
//! any machine; put it on the internet with a Cloudflare Tunnel pointed at its local address.

mod auth;
pub mod db;
mod error;
mod images;
mod limit;
mod routes;

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::Router;
use tokio::net::TcpListener;

#[derive(Clone)]
pub struct AppState {
    pub db: db::Db,
    pub images_dir: PathBuf,
    pub limiter: Arc<limit::Limiter>,
}

/// Opens (or creates) the data folder and builds the HTTP app.
pub fn app(data_dir: &Path) -> anyhow::Result<Router> {
    let images_dir = data_dir.join("images");
    std::fs::create_dir_all(&images_dir)?;
    let state = AppState {
        db: db::Db::open(&data_dir.join("voltage.db"))?,
        images_dir,
        limiter: Arc::new(limit::Limiter::default()),
    };
    Ok(routes::router(state))
}

/// Serves `app`, passing each connection's address through for rate limiting.
pub async fn serve(listener: TcpListener, app: Router, shutdown: impl std::future::Future<Output = ()> + Send + 'static) -> std::io::Result<()> {
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(shutdown)
        .await
}
