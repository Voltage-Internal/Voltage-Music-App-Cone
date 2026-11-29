//! Runs the Voltage account server.
//!
//! Settings come from environment variables:
//! - `VOLTAGE_BIND`  address to listen on (default `127.0.0.1:8787`)
//! - `VOLTAGE_DATA`  folder for the database and images (default `voltage-data`)
//!
//! It listens on localhost only by default. To let friends reach it, run a Cloudflare Tunnel:
//! `cloudflared tunnel --url http://127.0.0.1:8787`

use std::path::PathBuf;

use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let bind = std::env::var("VOLTAGE_BIND").unwrap_or_else(|_| "127.0.0.1:8787".into());
    let data = PathBuf::from(std::env::var("VOLTAGE_DATA").unwrap_or_else(|_| "voltage-data".into()));

    let app = voltage_server::app(&data)?;
    let listener = TcpListener::bind(&bind).await?;
    tracing::info!("Voltage server on http://{bind}, data in {}", data.display());

    voltage_server::serve(listener, app, async {
        let _ = tokio::signal::ctrl_c().await;
        tracing::info!("shutting down");
    })
    .await?;
    Ok(())
}
