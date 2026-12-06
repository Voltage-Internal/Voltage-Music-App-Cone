//! Updates from the project's GitHub releases. The installer is checked against the SHA-256
//! digest GitHub publishes for each release file before it runs.

use std::process::Command;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const LATEST: &str = "https://api.github.com/repos/Voltage-Internal/Voltage-Music-App-Cone/releases/latest";
/// Only files from this repository's releases are ever downloaded.
const DOWNLOADS: &str = "https://github.com/Voltage-Internal/Voltage-Music-App-Cone/releases/download/";
const PAGES: &str = "https://github.com/Voltage-Internal/Voltage-Music-App-Cone/releases/";

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    html_url: String,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
    /// "sha256:<hex>", published by GitHub for every release file.
    digest: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct UpdateInfo {
    pub version: String,
    pub current: String,
    pub page: String,
    /// Windows installs in place; macOS and Linux open the download page.
    pub installs_itself: bool,
}

/// "v1.2.3" or "1.2.3" as numbers, so 0.10.0 sorts after 0.9.0.
fn parse(v: &str) -> Option<(u64, u64, u64)> {
    let mut p = v.trim().trim_start_matches('v').split(['.', '-']).map(|x| x.parse::<u64>().ok());
    Some((p.next()??, p.next()??, p.next()??))
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(concat!("VoltagePlayer/", env!("CARGO_PKG_VERSION")))
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .unwrap_or_default()
}

async fn latest() -> Result<Release, String> {
    let r = client().get(LATEST).send().await.map_err(|e| format!("Couldn't check for updates: {e}"))?;
    if !r.status().is_success() {
        return Err(format!("Couldn't check for updates (GitHub said {}).", r.status()));
    }
    r.json().await.map_err(|_| "GitHub sent an update list Voltage couldn't read.".into())
}

/// The newer release, if there is one.
pub async fn check() -> Result<Option<UpdateInfo>, String> {
    let rel = latest().await?;
    let current = env!("CARGO_PKG_VERSION");
    let newer = matches!((parse(&rel.tag_name), parse(current)), (Some(a), Some(b)) if a > b);
    if !newer || !rel.html_url.starts_with(PAGES) {
        return Ok(None);
    }
    Ok(Some(UpdateInfo {
        version: rel.tag_name.trim_start_matches('v').to_string(),
        current: current.to_string(),
        page: rel.html_url,
        installs_itself: cfg!(windows),
    }))
}

/// Windows: downloads the new installer, verifies it, starts it and returns true (the caller
/// then quits so the installer can replace the app). Elsewhere: opens the release page.
pub async fn install() -> Result<bool, String> {
    let rel = latest().await?;
    if !cfg!(windows) {
        if !rel.html_url.starts_with(PAGES) {
            return Err("Unexpected release address.".into());
        }
        let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        Command::new(opener).arg(&rel.html_url).spawn().map_err(|e| e.to_string())?;
        return Ok(false);
    }
    let asset = rel
        .assets
        .iter()
        .find(|a| a.name.ends_with("_x64-setup.exe"))
        .ok_or("This release has no Windows installer.")?;
    if !asset.browser_download_url.starts_with(DOWNLOADS) {
        return Err("Unexpected download address.".into());
    }
    let want = asset
        .digest
        .as_deref()
        .and_then(|d| d.strip_prefix("sha256:"))
        .ok_or("The release has no checksum, so Voltage won't install it.")?
        .to_ascii_lowercase();

    let bytes = client()
        .get(&asset.browser_download_url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Download failed: {e}"))?
        .bytes()
        .await
        .map_err(|e| format!("Download failed: {e}"))?;
    let got: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    if got != want {
        return Err("The download didn't match its checksum, so Voltage didn't install it.".into());
    }

    let path = std::env::temp_dir().join(format!("VoltagePlayer-{}-setup.exe", rel.tag_name.trim_start_matches('v')));
    std::fs::write(&path, &bytes).map_err(|e| format!("Couldn't save the installer: {e}"))?;
    // /P: NSIS passive mode, a progress window and no questions. /R: reopen the app when done.
    Command::new(&path).args(["/P", "/R"]).spawn().map_err(|e| format!("Couldn't start the installer: {e}"))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn versions_compare_as_numbers() {
        assert!(parse("v0.10.0") > parse("0.9.9"));
        assert!(parse("v0.2.1") > parse("0.2.0"));
        assert_eq!(parse("v1.2.3"), Some((1, 2, 3)));
        assert_eq!(parse("nightly"), None);
    }
}
