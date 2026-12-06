//! SoundCloud links. Voltage plays them through SoundCloud's official embed player, so the only
//! thing the Rust side does is look up a link's title and artwork with SoundCloud's public oEmbed
//! endpoint, which needs no API key.

use std::time::Duration;

use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize)]
pub struct ScLink {
    pub url: String,
    pub title: String,
    pub artist: String,
    pub cover: Option<String>,
    /// A set (playlist or album) rather than one track.
    pub set: bool,
}

#[derive(Deserialize)]
struct OEmbed {
    title: String,
    author_name: Option<String>,
    thumbnail_url: Option<String>,
    html: Option<String>,
}

/// The api.soundcloud.com URL inside oEmbed's player iframe. The widget can't play
/// on.soundcloud.com short links, so this is what gets played.
fn api_url(html: &str) -> Option<String> {
    let src = html.split("src=\"").nth(1)?.split('"').next()?.replace("&amp;", "&");
    let url = reqwest::Url::parse(&src).ok()?;
    let api = url.query_pairs().find(|(k, _)| k == "url")?.1.into_owned();
    api.starts_with("https://api.soundcloud.com/").then_some(api)
}

/// A soundcloud.com link, normalised to https with no query or fragment; anything else is refused.
pub fn clean_link(raw: &str) -> Option<String> {
    let url = reqwest::Url::parse(raw.trim()).ok()?;
    let host = url.host_str()?;
    if !matches!(host, "soundcloud.com" | "www.soundcloud.com" | "m.soundcloud.com" | "on.soundcloud.com") {
        return None;
    }
    if url.path().trim_matches('/').is_empty() || raw.len() > 300 {
        return None;
    }
    Some(format!("https://{}{}", host.trim_start_matches("www.").trim_start_matches("m."), url.path().trim_end_matches('/')))
}

pub async fn lookup(raw: &str) -> Result<ScLink, String> {
    let url = clean_link(raw).ok_or("That isn't a SoundCloud link.")?;
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let res = http
        .get("https://soundcloud.com/oembed")
        .query(&[("format", "json"), ("url", url.as_str())])
        .send()
        .await
        .map_err(|e| format!("SoundCloud didn't answer: {e}"))?;
    if !res.status().is_success() {
        return Err("SoundCloud couldn't find that link, or it's private.".into());
    }
    let o: OEmbed = res.json().await.map_err(|e| format!("SoundCloud sent something unexpected: {e}"))?;
    let artist = o.author_name.unwrap_or_default();
    // oEmbed titles read "Song by Artist".
    let suffix = format!(" by {artist}");
    let title = o.title.strip_suffix(&suffix).unwrap_or(&o.title).to_string();
    let url = o.html.as_deref().and_then(api_url).unwrap_or(url);
    Ok(ScLink { set: url.contains("/sets/") || url.contains("/playlists/"), url, title, artist, cover: o.thumbnail_url })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_soundcloud_links() {
        assert_eq!(clean_link("https://soundcloud.com/a/b?si=x#t=1").as_deref(), Some("https://soundcloud.com/a/b"));
        assert_eq!(clean_link("https://m.soundcloud.com/a/sets/c/").as_deref(), Some("https://soundcloud.com/a/sets/c"));
        assert_eq!(clean_link("https://on.soundcloud.com/xyz").as_deref(), Some("https://on.soundcloud.com/xyz"));
        assert!(clean_link("https://soundcloud.com.evil.example/a").is_none());
        assert!(clean_link("https://soundcloud.com/").is_none());
        assert!(clean_link("http://example.com/soundcloud.com/a").is_none());
    }

    #[test]
    fn finds_the_api_url_in_the_player_html() {
        let html = r#"<iframe src="https://w.soundcloud.com/player/?visual=true&url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F2446049373&show_artwork=true"></iframe>"#;
        assert_eq!(api_url(html).as_deref(), Some("https://api.soundcloud.com/tracks/2446049373"));
        assert!(api_url(r#"<iframe src="https://w.soundcloud.com/player/?url=https%3A%2F%2Fevil.example%2Fx"></iframe>"#).is_none());
    }

    #[test]
    #[ignore = "network: talks to SoundCloud"]
    fn looks_up_a_track() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let l = rt.block_on(lookup("https://soundcloud.com/forss/flickermood")).unwrap();
        println!("{l:?}");
        assert!(!l.title.is_empty() && !l.set);
    }
}
