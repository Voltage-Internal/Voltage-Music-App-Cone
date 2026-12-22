//! YouTube Music: the online catalogue and audio streams.
//!
//! - Catalogue (search, albums, artists, charts, lyrics) comes from rustypipe.
//! - Stream URLs come from yt-dlp. rustypipe's own stream extraction currently fails against
//!   YouTube's player (its deobfuscator is out of date, and the iOS client is cut off after
//!   about 2 MB without a PO token), while yt-dlp keeps pace with YouTube's changes.
//!
//! Every request goes through `throttle`, so heavy use does not get the user's IP rate-limited.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rustypipe::client::RustyPipe;
use rustypipe::model::{AlbumItem, ArtistId, ArtistItem, Thumbnail, TrackItem, TrackType};
use serde::Serialize;

use crate::media::StreamBuffer;
use crate::throttle;

// ---------------------------------------------------------------------------
// Types sent to the UI
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct ArtistRef {
    pub id: Option<String>,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct OnlineTrack {
    /// YouTube video id.
    pub id: String,
    pub title: String,
    pub artists: Vec<ArtistRef>,
    /// Artist names joined for display.
    pub artist: String,
    pub artist_id: Option<String>,
    pub album: Option<String>,
    pub album_id: Option<String>,
    pub duration_ms: u64,
    pub cover: Option<String>,
    /// A music video or upload rather than an album track.
    pub video: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct OnlineAlbum {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub artist_id: Option<String>,
    pub year: Option<u16>,
    pub cover: Option<String>,
    /// "album", "single", "ep", ...
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct OnlineArtist {
    pub id: String,
    pub name: String,
    pub avatar: Option<String>,
    pub subscribers: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchResults {
    pub tracks: Vec<OnlineTrack>,
    pub albums: Vec<OnlineAlbum>,
    pub artists: Vec<OnlineArtist>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PlaylistDetail {
    pub id: String,
    pub name: String,
    pub cover: Option<String>,
    pub tracks: Vec<OnlineTrack>,
}

/// Imports stop here; YouTube pages playlists 100 songs at a time, one request per page.
const PLAYLIST_MAX: usize = 500;

#[derive(Debug, Clone, Serialize)]
pub struct AlbumDetail {
    pub album: OnlineAlbum,
    pub tracks: Vec<OnlineTrack>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ArtistDetail {
    pub artist: OnlineArtist,
    pub banner: Option<String>,
    pub description: Option<String>,
    pub tracks: Vec<OnlineTrack>,
    pub albums: Vec<OnlineAlbum>,
    pub similar: Vec<OnlineArtist>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Home {
    pub top_tracks: Vec<OnlineTrack>,
    pub trending: Vec<OnlineTrack>,
    pub artists: Vec<OnlineArtist>,
    pub new_albums: Vec<OnlineAlbum>,
}

// ---------------------------------------------------------------------------
// Conversions
// ---------------------------------------------------------------------------

/// Picks the thumbnail nearest `want` pixels wide, and asks Google's image server for exactly
/// that size when the URL allows it (`...=w120-h120-l90-rj` becomes `=w544-h544-l90-rj`).
fn thumb(list: &[Thumbnail], want: u32) -> Option<String> {
    let best = list.iter().min_by_key(|t| {
        let d = t.width as i64 - want as i64;
        // Prefer images at least as big as wanted; a small one would look blurry.
        if d < 0 { (-d) * 4 } else { d }
    })?;
    Some(resize_google_image(&best.url, want))
}

/// Google image URLs carry their size in the last `=` segment; rewrite it to `want` pixels.
/// Other URLs are returned unchanged.
fn resize_google_image(url: &str, want: u32) -> String {
    if url.contains("googleusercontent.com") || url.contains("ggpht.com") {
        if let Some(eq) = url.rfind('=') {
            let params = &url[eq + 1..];
            if let Some(rest) = params.strip_prefix('w') {
                if let Some(h) = rest.find("-h") {
                    let after_h = &rest[h + 2..];
                    let digits = after_h.bytes().take_while(u8::is_ascii_digit).count();
                    if h > 0 && digits > 0 {
                        return format!("{}=w{want}-h{want}{}", &url[..eq], &after_h[digits..]);
                    }
                }
            }
        }
    }
    url.to_string()
}

fn artists(list: &[ArtistId]) -> (Vec<ArtistRef>, String) {
    let refs: Vec<ArtistRef> = list.iter().map(|a| ArtistRef { id: a.id.clone(), name: a.name.clone() }).collect();
    let joined = refs.iter().map(|a| a.name.as_str()).collect::<Vec<_>>().join(", ");
    (refs, if joined.is_empty() { "Unknown artist".into() } else { joined })
}

fn track(t: &TrackItem, fallback_cover: Option<&str>, fallback_album: Option<(&str, &str)>) -> OnlineTrack {
    let (refs, joined) = artists(&t.artists);
    let (album, album_id) = match (&t.album, fallback_album) {
        (Some(a), _) => (Some(a.name.clone()), Some(a.id.clone())),
        (None, Some((id, name))) => (Some(name.to_string()), Some(id.to_string())),
        (None, None) => (None, None),
    };
    OnlineTrack {
        id: t.id.clone(),
        title: t.name.clone(),
        artist_id: t.artist_id.clone().or_else(|| refs.iter().find_map(|a| a.id.clone())),
        artists: refs,
        artist: joined,
        album,
        album_id,
        duration_ms: t.duration.map(|s| s as u64 * 1000).unwrap_or(0),
        cover: thumb(&t.cover, 544).or_else(|| fallback_cover.map(str::to_string)),
        video: t.track_type != TrackType::Track,
    }
}

fn album(a: &AlbumItem) -> OnlineAlbum {
    let (_, joined) = artists(&a.artists);
    OnlineAlbum {
        id: a.id.clone(),
        title: a.name.clone(),
        artist: joined,
        artist_id: a.artist_id.clone().or_else(|| a.artists.iter().find_map(|x| x.id.clone())),
        year: a.year,
        cover: thumb(&a.cover, 544),
        kind: format!("{:?}", a.album_type).to_lowercase(),
    }
}

fn artist(a: &ArtistItem) -> OnlineArtist {
    OnlineArtist { id: a.id.clone(), name: a.name.clone(), avatar: thumb(&a.avatar, 400), subscribers: a.subscriber_count }
}

fn err(e: impl std::fmt::Display) -> String {
    let s = e.to_string();
    if s.contains("error sending request") || s.contains("dns") || s.contains("connect") {
        "Can't reach YouTube Music. Check your internet connection.".into()
    } else {
        format!("YouTube Music: {s}")
    }
}

/// YouTube ids are short base64url strings. Anything else is rejected before it reaches a
/// URL or, for video ids, a yt-dlp command line.
pub fn valid_id(id: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// AI song generators took off in 2024. Artists who first released something before that count as
/// real; later ones need a following or a Wikipedia page. YouTube doesn't label AI music, so this
/// is a guess: it also leaves out new, small, real artists.
const AI_ERA: u16 = 2024;
const NEW_ARTIST_MIN_SUBSCRIBERS: u64 = 100_000;

fn established(subscribers: u64, wikipedia: bool, description: &str, first_release: Option<u16>) -> bool {
    let d = description.to_lowercase();
    let says_ai = ["ai-generated", "ai generated", "generated by ai", "generative ai", "ai music", "ai artist", "ai-assisted", "artificial intelligence"]
        .iter()
        .any(|p| d.match_indices(p).any(|(i, _)| !d[..i].ends_with(char::is_alphanumeric)));
    !says_ai && (wikipedia || subscribers >= NEW_ARTIST_MIN_SUBSCRIBERS || first_release.is_some_and(|y| y < AI_ERA))
}

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------

pub struct Catalogue {
    rp: RustyPipe,
    home: Mutex<Option<(Instant, Home)>>,
    http: reqwest::Client,
}

/// LRCLIB: a free, open database of time-stamped lyrics. YouTube Music's lyrics have no timings.
const LRCLIB: &str = "https://lrclib.net/api";

#[derive(serde::Deserialize)]
struct LrcLibTrack {
    #[serde(rename = "syncedLyrics")]
    synced: Option<String>,
    duration: Option<f64>,
    /// The same lyrics as YAML, which can hold a time for every word.
    lyricsfile: Option<String>,
}

#[derive(serde::Deserialize)]
struct LyricsFile {
    #[serde(default)]
    lines: Vec<LyricsLine>,
}

#[derive(serde::Deserialize)]
struct LyricsLine {
    #[serde(default)]
    text: String,
    start_ms: Option<u64>,
    #[serde(default)]
    words: Vec<LyricsWord>,
}

#[derive(serde::Deserialize)]
struct LyricsWord {
    text: String,
    start_ms: u64,
    end_ms: Option<u64>,
}

/// LRCLIB's lyrics file as LRC with a `<mm:ss.xxx>` stamp before each word and at each word's end.
/// `None` when it has no word times.
fn word_timed_lrc(yaml: &str) -> Option<String> {
    let file: LyricsFile = serde_saphyr::from_str(yaml).ok()?;
    if file.lines.iter().all(|l| l.words.is_empty()) {
        return None;
    }
    let stamp = |ms: u64| format!("{:02}:{:02}.{:03}", ms / 60_000, ms / 1000 % 60, ms % 1000);
    let clean = |s: &str| s.replace(['<', '>', '[', ']', '\n', '\r'], "");
    let mut out = String::new();
    for line in &file.lines {
        let Some(start) = line.start_ms.or(line.words.first().map(|w| w.start_ms)) else { continue };
        out += &format!("[{}]", stamp(start));
        if line.words.is_empty() {
            out += &clean(&line.text);
        }
        // Words normally carry their own trailing space; some files leave all of them out.
        let unspaced = line.text.trim().contains(' ') && !line.words.iter().any(|w| w.text.contains(' '));
        for w in &line.words {
            out += &format!("<{}>{}{}", stamp(w.start_ms), clean(&w.text), if unspaced { " " } else { "" });
            if let Some(end) = w.end_ms {
                out += &format!("<{}>", stamp(end));
            }
        }
        out.push('\n');
    }
    Some(out)
}

const HOME_TTL: Duration = Duration::from_secs(30 * 60);

impl Catalogue {
    pub fn new(storage: &Path) -> Self {
        let _ = std::fs::create_dir_all(storage);
        let rp = RustyPipe::builder()
            .storage_dir(storage)
            .timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| RustyPipe::new());
        let http = reqwest::Client::builder()
            .user_agent(concat!("VoltagePlayer/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap_or_default();
        Self { rp, home: Mutex::new(None), http }
    }

    pub async fn search(&self, q: &str) -> Result<SearchResults, String> {
        let q = q.trim();
        if q.is_empty() {
            return Ok(SearchResults { tracks: vec![], albums: vec![], artists: vec![] });
        }
        let query = self.rp.query();
        let tracks = async {
            throttle::CATALOGUE.wait().await.map_err(err)?;
            query.music_search_tracks(q).await.map_err(err)
        };
        let albums = async {
            throttle::CATALOGUE.wait().await.map_err(err)?;
            query.music_search_albums(q).await.map_err(err)
        };
        let artists_q = async {
            throttle::CATALOGUE.wait().await.map_err(err)?;
            query.music_search_artists(q).await.map_err(err)
        };
        let (t, a, ar) = tokio::join!(tracks, albums, artists_q);
        // One section failing should not blank the whole page; only fail if all three did.
        if let (Err(e), Err(_), Err(_)) = (&t, &a, &ar) {
            return Err(e.clone());
        }
        Ok(SearchResults {
            tracks: t.map(|r| r.items.items.iter().take(20).map(|x| track(x, None, None)).collect()).unwrap_or_default(),
            albums: a.map(|r| r.items.items.iter().take(16).map(album).collect()).unwrap_or_default(),
            artists: ar.map(|r| r.items.items.iter().take(12).map(artist).collect()).unwrap_or_default(),
        })
    }

    pub async fn album(&self, id: &str) -> Result<AlbumDetail, String> {
        if !valid_id(id, 5, 64) {
            return Err("Invalid album id".into());
        }
        throttle::CATALOGUE.wait().await.map_err(err)?;
        let a = self.rp.query().music_album(id).await.map_err(err)?;
        let cover = thumb(&a.cover, 544);
        let (_, joined) = artists(&a.artists);
        let tracks: Vec<OnlineTrack> = a
            .tracks
            .iter()
            .map(|t| track(t, cover.as_deref(), Some((a.id.as_str(), a.name.as_str()))))
            .collect();
        Ok(AlbumDetail {
            duration_ms: tracks.iter().map(|t| t.duration_ms).sum(),
            album: OnlineAlbum {
                id: a.id.clone(),
                title: a.name.clone(),
                artist: joined,
                artist_id: a.artist_id.clone().or_else(|| a.artists.iter().find_map(|x| x.id.clone())),
                year: a.year,
                cover,
                kind: format!("{:?}", a.album_type).to_lowercase(),
            },
            tracks,
        })
    }

    /// A YouTube or YouTube Music playlist, up to [`PLAYLIST_MAX`] songs. Each page of 100 is
    /// a separate request, and each waits its turn in the catalogue budget.
    pub async fn playlist(&self, id: &str) -> Result<PlaylistDetail, String> {
        if !valid_id(id, 10, 64) {
            return Err("That doesn't look like a playlist link.".into());
        }
        let query = self.rp.query();
        throttle::CATALOGUE.wait().await.map_err(err)?;
        let mut pl = query.music_playlist(id).await.map_err(err)?;
        while pl.tracks.items.len() < PLAYLIST_MAX {
            throttle::CATALOGUE.wait().await.map_err(err)?;
            match pl.tracks.extend(&query).await {
                Ok(true) => {}
                _ => break,
            }
        }
        Ok(PlaylistDetail {
            id: pl.id.clone(),
            name: pl.name.clone(),
            cover: thumb(&pl.thumbnail, 544),
            tracks: pl.tracks.items.iter().take(PLAYLIST_MAX).map(|t| track(t, None, None)).collect(),
        })
    }

    /// YouTube Music's radio for a song: songs that sound like it, starting with the song itself.
    pub async fn radio(&self, video_id: &str) -> Result<Vec<OnlineTrack>, String> {
        if !valid_id(video_id, 11, 11) {
            return Err("Invalid song id".into());
        }
        throttle::CATALOGUE.wait().await.map_err(err)?;
        let r = self.rp.query().music_radio_track(video_id).await.map_err(err)?;
        Ok(r.items.iter().map(|t| track(t, None, None)).collect())
    }

    /// Whether an artist looks established rather than an account that mass-produces AI songs.
    /// One request for most artists, two for small ones.
    pub async fn artist_established(&self, id: &str) -> Result<bool, String> {
        if !valid_id(id, 5, 64) {
            return Err("Invalid artist id".into());
        }
        let check = |a: &rustypipe::model::MusicArtist| {
            established(
                a.subscriber_count.unwrap_or(0),
                a.wikipedia_url.is_some(),
                a.description.as_deref().unwrap_or(""),
                a.albums.iter().filter_map(|x| x.year).min(),
            )
        };
        throttle::CATALOGUE.wait().await.map_err(err)?;
        if check(&self.rp.query().music_artist(id, false).await.map_err(err)?) {
            return Ok(true);
        }
        // The page lists only the newest releases; the full list may go back further.
        throttle::CATALOGUE.wait().await.map_err(err)?;
        Ok(check(&self.rp.query().music_artist(id, true).await.map_err(err)?))
    }

    pub async fn artist(&self, id: &str) -> Result<ArtistDetail, String> {
        if !valid_id(id, 5, 64) {
            return Err("Invalid artist id".into());
        }
        throttle::CATALOGUE.wait().await.map_err(err)?;
        let a = self.rp.query().music_artist(id, false).await.map_err(err)?;
        let banner = thumb(&a.header_image, 1280);
        Ok(ArtistDetail {
            artist: OnlineArtist {
                id: a.id.clone(),
                name: a.name.clone(),
                avatar: thumb(&a.header_image, 400),
                subscribers: a.subscriber_count,
            },
            banner,
            description: a.description.clone(),
            tracks: a.tracks.iter().take(20).map(|t| track(t, None, None)).collect(),
            albums: a.albums.iter().map(album).collect(),
            similar: a.similar_artists.iter().map(artist).collect(),
        })
    }

    pub async fn home(&self) -> Result<Home, String> {
        if let Some((at, h)) = self.home.lock().ok().and_then(|g| g.clone()) {
            if at.elapsed() < HOME_TTL {
                return Ok(h);
            }
        }
        let query = self.rp.query();
        let charts = async {
            throttle::CATALOGUE.wait().await.map_err(err)?;
            query.music_charts(None).await.map_err(err)
        };
        let new = async {
            throttle::CATALOGUE.wait().await.map_err(err)?;
            query.music_new_albums().await.map_err(err)
        };
        let (charts, new) = tokio::join!(charts, new);
        if let (Err(e), Err(_)) = (&charts, &new) {
            return Err(e.clone());
        }
        let (mut top_tracks, mut trending, artists_list): (Vec<OnlineTrack>, Vec<OnlineTrack>, _) = match &charts {
            Ok(c) => (
                c.top_tracks.iter().take(30).map(|t| track(t, None, None)).collect(),
                c.trending_tracks.iter().take(20).map(|t| track(t, None, None)).collect(),
                c.artists.iter().take(16).map(artist).collect(),
            ),
            Err(_) => (vec![], vec![], vec![]),
        };
        // YouTube Music now often leaves the chart track lists empty and publishes the charts
        // as playlists instead ("Top 100 Music Videos …", "Trending 20 …"). Load those.
        if let Ok(c) = &charts {
            let find = |prefix: &str| c.playlists.iter().find(|p| p.name.starts_with(prefix)).map(|p| p.id.clone());
            let load = |id: String, n: usize| {
                let query = &query;
                async move {
                    throttle::CATALOGUE.wait().await.ok()?;
                    let pl = query.music_playlist(&id).await.ok()?;
                    Some(pl.tracks.items.iter().take(n).map(|t| track(t, None, None)).collect::<Vec<_>>())
                }
            };
            let top_id = if top_tracks.is_empty() { find("Top 100 Music Videos") } else { None };
            let trend_id = if trending.is_empty() { find("Trending 20") } else { None };
            let (top, trend) = tokio::join!(
                async { match top_id { Some(id) => load(id, 30).await, None => None } },
                async { match trend_id { Some(id) => load(id, 20).await, None => None } },
            );
            if let Some(t) = top {
                top_tracks = t;
            }
            if let Some(t) = trend {
                trending = t;
            }
        }
        let home = Home {
            top_tracks,
            trending,
            artists: artists_list,
            new_albums: new.map(|v| v.iter().take(20).map(album).collect()).unwrap_or_default(),
        };
        if let Ok(mut g) = self.home.lock() {
            *g = Some((Instant::now(), home.clone()));
        }
        Ok(home)
    }

    /// Plain-text lyrics from YouTube Music, when it has them.
    /// Time-stamped (LRC) lyrics from LRCLIB, matched by title, first artist and length. `None`
    /// when LRCLIB has no synced version within 3 seconds of the song's length.
    pub async fn synced_lyrics(&self, title: &str, artist: &str, duration_ms: u64) -> Result<Option<String>, String> {
        let artist = artist.split(',').next().unwrap_or(artist).trim();
        if title.trim().is_empty() || artist.is_empty() {
            return Ok(None);
        }
        let secs = (duration_ms / 1000).to_string();
        let close = |t: &LrcLibTrack| duration_ms == 0 || t.duration.is_some_and(|d| (d - duration_ms as f64 / 1000.0).abs() <= 3.0);
        let synced = |t: &LrcLibTrack| t.synced.clone().filter(|s| s.contains('['));
        let worded = |t: &LrcLibTrack| t.lyricsfile.as_deref().and_then(word_timed_lrc);
        let mut by_line = None;

        throttle::CATALOGUE.wait().await.map_err(err)?;
        let mut get = vec![("track_name", title), ("artist_name", artist)];
        if duration_ms > 0 {
            get.push(("duration", secs.as_str()));
        }
        if let Ok(r) = self.http.get(format!("{LRCLIB}/get")).query(&get).send().await {
            if r.status().is_success() {
                if let Ok(t) = r.json::<LrcLibTrack>().await {
                    if let Some(l) = worded(&t) {
                        return Ok(Some(l));
                    }
                    by_line = synced(&t);
                }
            }
        }
        // Titles often differ a little ("feat.", "Remastered"), and another copy may have word times:
        // search, and take the first result of about the right length, word-timed if there is one.
        throttle::CATALOGUE.wait().await.map_err(err)?;
        let r = self
            .http
            .get(format!("{LRCLIB}/search"))
            .query(&[("track_name", title), ("artist_name", artist)])
            .send()
            .await;
        let r = match r {
            Ok(r) => r,
            Err(_) if by_line.is_some() => return Ok(by_line),
            Err(e) => return Err(err(e)),
        };
        let mut found: Vec<LrcLibTrack> = r.json().await.unwrap_or_default();
        found.retain(|t| close(t));
        Ok(found.iter().find_map(worded).or(by_line).or_else(|| found.iter().find_map(synced)))
    }

    pub async fn lyrics(&self, video_id: &str) -> Result<Option<String>, String> {
        if !valid_id(video_id, 11, 11) {
            return Err("Invalid track id".into());
        }
        throttle::CATALOGUE.wait().await.map_err(err)?;
        let details = self.rp.query().music_details(video_id).await.map_err(err)?;
        let Some(lyrics_id) = details.lyrics_id else { return Ok(None) };
        throttle::CATALOGUE.wait().await.map_err(err)?;
        match self.rp.query().music_lyrics(&lyrics_id).await {
            Ok(l) if !l.body.trim().is_empty() => Ok(Some(l.body)),
            Ok(_) => Ok(None),
            // "No lyrics" comes back as an error from YouTube; treat it as none.
            Err(_) => Ok(None),
        }
    }
}

// ---------------------------------------------------------------------------
// Streams (yt-dlp)
// ---------------------------------------------------------------------------

/// How yt-dlp is launched on this machine.
#[derive(Clone, Debug)]
struct Runner {
    program: PathBuf,
    prefix: Vec<String>,
    js_runtime: Option<String>,
    /// Shipped with the app (and so ours to keep updated), rather than installed by the user.
    bundled: bool,
}

/// Stream URLs stay valid for about six hours; reuse them well inside that.
/// Used when a stream URL carries no `expire=` time.
const URL_TTL: Duration = Duration::from_secs(4 * 3600);
/// A URL is dropped this long before YouTube's stated expiry, so a song never starts on a URL
/// that dies halfway through.
const URL_MARGIN_SECS: u64 = 45 * 60;
/// Songs looked up together in one yt-dlp run. Starting yt-dlp costs about a second, so a batch
/// of three took about 5 s where three separate runs took about 8.
const BATCH: usize = 4;

fn unix_now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// When a stream URL stops being usable, in Unix seconds, from its `expire=` parameter.
fn url_expiry(url: &str) -> u64 {
    url.split(['?', '&'])
        .find_map(|kv| kv.strip_prefix("expire="))
        .and_then(|v| v.parse::<u64>().ok())
        .map(|t| t.saturating_sub(URL_MARGIN_SECS))
        .unwrap_or_else(|| unix_now() + URL_TTL.as_secs())
}

pub struct Resolver {
    runner: Option<Runner>,
    /// Video id to (stream URL, usable until in Unix seconds). Saved to disk, so songs played
    /// before a restart start without a lookup while their URLs last.
    cache: Mutex<HashMap<String, (String, u64)>>,
    cache_file: Mutex<Option<PathBuf>>,
    /// Songs with a yt-dlp lookup running, so a click waits for a hover's prefetch instead of
    /// starting a second lookup of the same song.
    inflight: Mutex<HashSet<String>>,
    inflight_done: Condvar,
    http: reqwest::Client,
}

#[cfg(windows)]
fn no_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}
#[cfg(not(windows))]
fn no_window(_: &mut Command) {}

/// Bundled files can lose their executable bit on macOS and Linux. Fixes it in place, or runs a
/// copy from the app's data folder when the install folder is read-only (a .deb in /usr/lib).
#[cfg(unix)]
fn ensure_executable(path: PathBuf) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let is_exec = |p: &Path| std::fs::metadata(p).map(|m| m.permissions().mode() & 0o111 != 0).unwrap_or(false);
    if is_exec(&path) {
        return path;
    }
    if std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).is_ok() && is_exec(&path) {
        return path;
    }
    let Some(dir) = dirs::data_local_dir().map(|d| d.join("VoltagePlayer").join("yt-dlp")) else { return path };
    let copy = dir.join("yt-dlp");
    if std::fs::create_dir_all(&dir).is_ok()
        && std::fs::copy(&path, &copy).is_ok()
        && std::fs::set_permissions(&copy, std::fs::Permissions::from_mode(0o755)).is_ok()
    {
        return copy;
    }
    path
}
#[cfg(not(unix))]
fn ensure_executable(path: PathBuf) -> PathBuf {
    path
}

fn runs(program: &Path, args: &[&str]) -> bool {
    let mut c = Command::new(program);
    c.args(args);
    no_window(&mut c);
    c.output().map(|o| o.status.success()).unwrap_or(false)
}

impl Resolver {
    pub fn new() -> Self {
        Self {
            runner: Self::detect(),
            cache: Mutex::new(HashMap::new()),
            cache_file: Mutex::new(None),
            inflight: Mutex::new(HashSet::new()),
            inflight_done: Condvar::new(),
            http: reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                // A stalled response is abandoned and resumed from where it stopped.
                .read_timeout(Duration::from_secs(8))
                .build()
                .unwrap_or_default(),
        }
    }

    /// Looks for yt-dlp in this order:
    /// 1. bundled with the installed app: next to the exe on Windows, in `Contents/Resources`
    ///    on macOS, in `lib/Voltage Player` beside `bin` for Linux packages and AppImages,
    /// 2. on PATH, 3. as a Python module,
    /// 4. in dev builds only, the copy fetched into `app/bin` by `scripts/fetch-yt-dlp.ps1`.
    fn detect() -> Option<Runner> {
        let exe = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
        let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf));

        let mut found: Option<(PathBuf, Vec<String>, bool)> = None;
        if let Some(dir) = &exe_dir {
            let candidates = [
                dir.join("yt-dlp").join(exe),
                dir.join(exe),
                dir.join("../Resources/yt-dlp").join(exe),
                dir.join("../lib/Voltage Player/yt-dlp").join(exe),
                dir.join("../lib/voltage-player/yt-dlp").join(exe),
            ];
            for candidate in candidates {
                if candidate.is_file() {
                    found = Some((ensure_executable(candidate), vec![], true));
                    break;
                }
            }
        }
        if found.is_none() && runs(Path::new("yt-dlp"), &["--version"]) {
            found = Some((PathBuf::from("yt-dlp"), vec![], false));
        }
        if found.is_none() {
            for py in ["python3", "python", "py"] {
                if runs(Path::new(py), &["-m", "yt_dlp", "--version"]) {
                    found = Some((PathBuf::from(py), vec!["-m".into(), "yt_dlp".into()], false));
                    break;
                }
            }
        }
        #[cfg(debug_assertions)]
        if found.is_none() {
            let dev = Path::new(env!("CARGO_MANIFEST_DIR")).join("bin").join("yt-dlp").join(exe);
            if dev.is_file() {
                found = Some((dev, vec![], false));
            }
        }
        let (program, prefix, bundled) = found?;

        // yt-dlp only needs a JavaScript runtime when YouTube serves a player challenge; its
        // default client currently returns AAC without one. Deno is used automatically when
        // present; Node and a bundled QuickJS have to be named to act as a fallback.
        let js_runtime = if runs(Path::new("deno"), &["--version"]) {
            None
        } else if runs(Path::new("node"), &["--version"]) {
            Some("node".into())
        } else {
            exe_dir
                .map(|d| d.join(if cfg!(windows) { "qjs.exe" } else { "qjs" }))
                .filter(|p| p.is_file())
                .map(|p| format!("quickjs:{}", p.display()))
        };

        Some(Runner { program, prefix, js_runtime, bundled })
    }

    pub fn available(&self) -> Result<(), String> {
        match &self.runner {
            Some(_) => Ok(()),
            None => Err("Streaming needs yt-dlp. Install it (winget install yt-dlp) and restart Voltage.".into()),
        }
    }

    /// Keeps the bundled yt-dlp current, at most once a day, in the background. YouTube changes
    /// often, and an outdated yt-dlp is the usual reason streaming stops working. A yt-dlp the
    /// user installed themselves (PATH, pip) is left alone.
    pub fn auto_update(&self, data_dir: &Path) {
        let Some(runner) = self.runner.as_ref().filter(|r| r.bundled) else { return };
        let stamp = data_dir.join("yt-dlp-last-update");
        let recent = std::fs::metadata(&stamp)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age < Duration::from_secs(24 * 3600));
        if recent {
            return;
        }
        let program = runner.program.clone();
        std::thread::spawn(move || {
            let mut cmd = Command::new(&program);
            cmd.arg("-U");
            no_window(&mut cmd);
            // On failure (offline, files in use) no stamp is written, so the next launch retries.
            if let Ok(out) = cmd.output() {
                if out.status.success() {
                    let _ = std::fs::write(&stamp, &out.stdout);
                }
            }
        });
    }

    fn cached(&self, id: &str) -> Option<String> {
        let cache = self.cache.lock().ok()?;
        cache.get(id).filter(|(_, until)| *until > unix_now()).map(|(u, _)| u.clone())
    }

    /// Loads saved stream URLs and keeps saving them to `path`.
    pub fn use_cache_file(&self, path: PathBuf) {
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Ok(saved) = serde_json::from_str::<HashMap<String, (String, u64)>>(&text) {
                let now = unix_now();
                if let Ok(mut c) = self.cache.lock() {
                    c.extend(saved.into_iter().filter(|(_, (_, until))| *until > now));
                }
            }
        }
        *self.cache_file.lock().unwrap_or_else(|e| e.into_inner()) = Some(path);
    }

    fn remember(&self, found: &HashMap<String, String>) {
        if found.is_empty() {
            return;
        }
        let snapshot = {
            let Ok(mut c) = self.cache.lock() else { return };
            let now = unix_now();
            c.retain(|_, (_, until)| *until > now);
            for (id, url) in found {
                c.insert(id.clone(), (url.clone(), url_expiry(url)));
            }
            serde_json::to_string(&*c).ok()
        };
        let path = self.cache_file.lock().ok().and_then(|p| p.clone());
        if let (Some(path), Some(json)) = (path, snapshot) {
            let _ = std::fs::write(path, json);
        }
    }

    /// Drops a cached stream URL, so the next lookup asks yt-dlp again.
    pub fn forget(&self, video_id: &str) {
        if let Ok(mut c) = self.cache.lock() {
            c.remove(video_id);
        }
    }

    /// Resolves a video id to a direct AAC audio URL. Blocking: runs yt-dlp.
    pub fn resolve(&self, video_id: &str) -> Result<String, String> {
        self.resolve_with(video_id, true)
    }

    fn resolve_with(&self, video_id: &str, throttled: bool) -> Result<String, String> {
        if !valid_id(video_id, 11, 11) {
            return Err("Invalid track id".into());
        }
        let runner = self.runner.as_ref().ok_or_else(|| self.available().unwrap_err())?;

        // Reuse a cached URL, or wait for a lookup of this song that is already running.
        {
            let mut inflight = self.inflight.lock().unwrap_or_else(|e| e.into_inner());
            loop {
                if let Some(url) = self.cached(video_id) {
                    return Ok(url);
                }
                if !inflight.contains(video_id) {
                    inflight.insert(video_id.to_string());
                    break;
                }
                let (guard, timeout) = self
                    .inflight_done
                    .wait_timeout(inflight, Duration::from_secs(45))
                    .unwrap_or_else(|e| e.into_inner());
                inflight = guard;
                if timeout.timed_out() {
                    break; // the other lookup is stuck; do our own
                }
            }
        }

        let result = (|| {
            if throttled {
                throttle::STREAMS.wait_blocking().map_err(|e| e.to_string())?;
            }
            self.run_ytdlp(runner, video_id)
        })();

        let mut inflight = self.inflight.lock().unwrap_or_else(|e| e.into_inner());
        inflight.remove(video_id);
        self.inflight_done.notify_all();
        result
    }

    fn run_ytdlp(&self, runner: &Runner, video_id: &str) -> Result<String, String> {
        let (mut found, err) = self.run_ytdlp_batch(runner, &[video_id.to_string()]);
        found.remove(video_id).ok_or(err)
    }

    /// Looks up one or more songs in a single yt-dlp run and caches what it finds. Returns the
    /// URLs found and, for songs that failed, a readable reason from the last error.
    fn run_ytdlp_batch(&self, runner: &Runner, ids: &[String]) -> (HashMap<String, String>, String) {
        let mut cmd = Command::new(&runner.program);
        cmd.args(&runner.prefix);
        // AAC in M4A only: the decoder has no Opus support, and YouTube always offers AAC.
        cmd.args(["-f", "bestaudio[ext=m4a][acodec^=mp4a]/bestaudio[acodec^=mp4a]"]);
        cmd.args(["--no-warnings", "--no-playlist", "--no-progress", "--ignore-errors", "--simulate"]);
        // The HLS playlist is never used, so don't download it. The Vision Pro client's links play
        // at once; the TV client's (yt-dlp's pick when a JS runtime is present) are refused for
        // several seconds first, so it's only the fallback.
        cmd.args(["--extractor-args", "youtube:skip=hls;player_client=visionos,tv"]);
        cmd.args(["--print", "%(id)s %(url)s"]);
        if let Some(js) = &runner.js_runtime {
            cmd.args(["--js-runtimes", js]);
        }
        for id in ids {
            cmd.arg(format!("https://music.youtube.com/watch?v={id}"));
        }
        no_window(&mut cmd);

        let out = match cmd.output() {
            Ok(o) => o,
            Err(e) => return (HashMap::new(), format!("Couldn't run yt-dlp: {e}")),
        };
        let found: HashMap<String, String> = String::from_utf8_lossy(&out.stdout)
            .lines()
            .filter_map(|l| l.trim().split_once(' '))
            .filter(|(id, url)| ids.iter().any(|i| i == id) && url.starts_with("https://"))
            .map(|(id, url)| (id.to_string(), url.to_string()))
            .collect();
        self.remember(&found);

        let stderr = String::from_utf8_lossy(&out.stderr);
        let line = stderr.lines().rev().find(|l| l.contains("ERROR")).unwrap_or("no stream URL returned").trim();
        let line = line.trim_start_matches("ERROR:").trim();
        let reason = if line.contains("Sign in") || line.contains("age") {
            "This song is age-restricted on YouTube and can't be streamed.".into()
        } else if line.contains("unavailable") || line.contains("Private") {
            "This song isn't available on YouTube.".into()
        } else {
            format!("Couldn't get the stream: {line}")
        };
        (found, reason)
    }

    /// Looks up a song's stream in the background (one the user is hovering) so it starts
    /// without the yt-dlp delay.
    pub fn prefetch(self: &Arc<Self>, video_id: String) {
        self.prefetch_many(vec![video_id]);
    }

    /// Looks up the streams of the next songs together, in one yt-dlp run. Only uses the
    /// stream budget that is free right now, so it never delays a song the user clicked.
    pub fn prefetch_many(self: &Arc<Self>, ids: Vec<String>) {
        let Some(runner) = self.runner.clone() else { return };
        let mut batch: Vec<String> = Vec::new();
        {
            let Ok(mut inflight) = self.inflight.lock() else { return };
            for id in ids {
                if batch.len() >= BATCH {
                    break;
                }
                if !valid_id(&id, 11, 11) || self.cached(&id).is_some() || inflight.contains(&id) || batch.contains(&id) {
                    continue;
                }
                if !throttle::STREAMS.try_now() {
                    break;
                }
                inflight.insert(id.clone());
                batch.push(id);
            }
        }
        if batch.is_empty() {
            return;
        }
        let me = Arc::clone(self);
        std::thread::spawn(move || {
            let _ = me.run_ytdlp_batch(&runner, &batch);
            let mut inflight = me.inflight.lock().unwrap_or_else(|e| e.into_inner());
            for id in &batch {
                inflight.remove(id);
            }
            me.inflight_done.notify_all();
        });
    }

    /// Starts downloading `url` into a buffer that playback can read from immediately.
    ///
    /// Downloads in ranged chunks: YouTube throttles one long request to roughly playback
    /// speed (a 3 MB song took 90 seconds), but serves each range request at full speed.
    pub fn download(&self, url: String) -> Arc<StreamBuffer> {
        let buf = StreamBuffer::new();
        let out = Arc::clone(&buf);
        let http = self.http.clone();
        tauri::async_runtime::spawn(async move {
            let result = download_ranged(&http, &url, &out).await;
            out.finish(result.err());
        });
        buf
    }
}

/// Range size per request. yt-dlp uses 10 MB; smaller chunks get the first bytes sooner.
const CHUNK: u64 = 2 * 1024 * 1024;

async fn download_ranged(http: &reqwest::Client, url: &str, out: &StreamBuffer) -> Result<(), String> {
    let mut pos: u64 = 0;
    let mut total: Option<u64> = None;
    let mut resumes = 0;
    loop {
        let end = match total {
            Some(t) if pos >= t => return Ok(()),
            Some(t) => (pos + CHUNK).min(t) - 1,
            None => pos + CHUNK - 1,
        };

        // A dropped connection on one chunk is retried before giving up on the song. Some fresh
        // links (YouTube's TV client) answer 403 for about a second before they start working, so
        // a 403 on the first request is retried quickly for a few seconds.
        let mut attempt = 0;
        let mut early_403s = 0;
        let mut resp = loop {
            attempt += 1;
            let r = http
                .get(url)
                .header(reqwest::header::RANGE, format!("bytes={pos}-{end}"))
                .send()
                .await
                .and_then(|r| r.error_for_status());
            match r {
                Ok(r) => break r,
                Err(e) if pos == 0 && e.status() == Some(reqwest::StatusCode::FORBIDDEN) && early_403s < 20 => {
                    early_403s += 1;
                    attempt -= 1;
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
                Err(_) if attempt < 3 => tokio::time::sleep(Duration::from_millis(400 * attempt)).await,
                Err(e) => return Err(format!("Download failed: {e}")),
            }
        };

        let ranged = resp.status() == reqwest::StatusCode::PARTIAL_CONTENT;
        if total.is_none() {
            total = if ranged {
                // "Content-Range: bytes 0-2097151/4084914"
                resp.headers()
                    .get(reqwest::header::CONTENT_RANGE)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.rsplit('/').next())
                    .and_then(|t| t.parse().ok())
            } else {
                resp.content_length()
            };
            if let Some(t) = total {
                out.set_total(t);
            }
        }

        let mut got: u64 = 0;
        let mut dropped = None;
        loop {
            match resp.chunk().await {
                Ok(Some(bytes)) => {
                    if !out.push(&bytes) {
                        return Ok(()); // skipped: stop downloading
                    }
                    got += bytes.len() as u64;
                }
                Ok(None) => break,
                Err(e) => {
                    dropped = Some(e);
                    break;
                }
            }
        }
        pos += got;
        // A stalled or dropped response picks up again from the next byte, so playback only
        // pauses for the few seconds it takes to notice.
        if let Some(e) = dropped {
            resumes += 1;
            if !ranged || resumes > 8 {
                return Err(format!("Connection dropped: {e}"));
            }
            continue;
        }

        if !ranged {
            return Ok(()); // the server ignored the range and sent the whole file
        }
        if got == 0 {
            return if total.is_some_and(|t| pos >= t) { Ok(()) } else { Err("Stream ended early".into()) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_google_thumbnail_size() {
        assert_eq!(
            resize_google_image("https://lh3.googleusercontent.com/abc=w120-h120-l90-rj", 544),
            "https://lh3.googleusercontent.com/abc=w544-h544-l90-rj"
        );
    }

    #[test]
    fn leaves_other_thumbnails_alone() {
        let u = "https://i.ytimg.com/vi/x/hqdefault.jpg";
        assert_eq!(resize_google_image(u, 544), u);
        // A Google URL without a size segment is also left alone.
        let g = "https://lh3.googleusercontent.com/abc";
        assert_eq!(resize_google_image(g, 544), g);
    }

    /// Full path through the app's own code: search, yt-dlp lookup, progressive download,
    /// decode, seek. Hits the network, so it only runs with `cargo test -- --ignored`.
    #[test]
    #[ignore = "network: talks to YouTube Music"]
    fn end_to_end_stream() {
        use rodio::Source;
        let rt = tokio::runtime::Runtime::new().unwrap();
        let cat = Catalogue::new(&std::env::temp_dir().join("voltage-test"));

        let t0 = Instant::now();
        let res = rt.block_on(cat.search("Skye Newman Family Matters")).unwrap();
        println!("search: {} tracks, {} albums, {} artists in {:?}", res.tracks.len(), res.albums.len(), res.artists.len(), t0.elapsed());
        let track = res.tracks.first().expect("a track result");
        println!("first: {} by {} ({} ms) cover={}", track.title, track.artist, track.duration_ms, track.cover.is_some());

        let resolver = Resolver::new();
        resolver.available().unwrap();
        let t1 = Instant::now();
        let url = resolver.resolve(&track.id).unwrap();
        println!("resolve: {:?}", t1.elapsed());

        let _guard = rt.enter(); // download() spawns onto the async runtime
        let t2 = Instant::now();
        let buf = resolver.download(url);
        let mut src = crate::media::SymphSource::new(Box::new(crate::media::StreamReader::new(buf)), Some("m4a")).unwrap();
        println!("first audio after {:?}: {} Hz, {} ch, duration {:?}", t2.elapsed(), src.sample_rate(), src.channels(), src.total_duration());

        let three_secs = src.sample_rate() as usize * src.channels() as usize * 3;
        let peak = src.by_ref().take(three_secs).fold(0f32, |m, s| m.max(s.abs()));
        assert!(peak > 0.01, "decoded audio is silent");

        src.try_seek(Duration::from_secs(60)).unwrap();
        assert!(src.next().is_some(), "nothing after seeking to 1:00");
        println!("decode + seek ok, peak {peak:.2}");

        let t3 = Instant::now();
        let again = resolver.resolve(&track.id).unwrap();
        assert!(!again.is_empty());
        println!("cached resolve: {:?}", t3.elapsed());
    }

    /// Writes real catalogue responses to `$VOLTAGE_DUMP` (a JSON file), for checking covers in
    /// the interface with real data. Network; run with `cargo test -- --ignored dump_catalogue`.
    #[test]
    #[ignore = "network: talks to YouTube Music"]
    fn dump_catalogue() {
        let Ok(out) = std::env::var("VOLTAGE_DUMP") else { return };
        let rt = tokio::runtime::Runtime::new().unwrap();
        let cat = Catalogue::new(&std::env::temp_dir().join("voltage-test"));
        let home = rt.block_on(cat.home()).unwrap();
        let search = rt.block_on(cat.search("Skye Newman")).unwrap();
        let album_id = home.new_albums.first().map(|a| a.id.clone()).or_else(|| search.albums.first().map(|a| a.id.clone())).unwrap();
        let album = rt.block_on(cat.album(&album_id)).unwrap();
        let artist_id = home.artists.first().map(|a| a.id.clone()).or_else(|| search.artists.first().map(|a| a.id.clone())).unwrap();
        let artist = rt.block_on(cat.artist(&artist_id)).unwrap();
        let json = serde_json::json!({ "home": home, "search": search, "album": album, "artist": artist });
        std::fs::write(out, serde_json::to_string_pretty(&json).unwrap()).unwrap();
    }

    #[test]
    #[ignore = "network: talks to YouTube Music"]
    fn imports_a_long_playlist() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let cat = Catalogue::new(&std::env::temp_dir().join("voltage-test"));
        let pl = rt.block_on(cat.playlist("PL4fGSI1pDJn688ebB8czINn0_nov50e3A")).unwrap();
        println!("{}: {} tracks", pl.name, pl.tracks.len());
        assert!(pl.tracks.len() > 50, "paging should go past the first page");
    }

    #[test]
    #[ignore = "network: talks to YouTube Music"]
    fn radio_finds_similar_songs() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let cat = Catalogue::new(&std::env::temp_dir().join("voltage-test"));
        let songs = rt.block_on(cat.radio("dQw4w9WgXcQ")).unwrap();
        println!("{} songs, e.g. {:?}", songs.len(), songs.iter().take(3).map(|t| &t.title).collect::<Vec<_>>());
        assert!(songs.len() > 10, "a radio should hold a good few songs");
        assert!(rt.block_on(cat.radio("not-an-id")).is_err());
    }

    #[test]
    #[ignore = "network: talks to LRCLIB"]
    fn finds_synced_lyrics() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let cat = Catalogue::new(&std::env::temp_dir().join("voltage-test"));
        let lrc = rt.block_on(cat.synced_lyrics("Blinding Lights", "The Weeknd", 200_000)).unwrap().expect("synced lyrics");
        assert!(lrc.lines().filter(|l| l.starts_with('[')).count() > 20, "expected time-stamped lines");
        assert!(lrc.lines().filter(|l| l.contains('<')).count() > 20, "expected word times");
        assert!(rt.block_on(cat.synced_lyrics("zzqx no such song", "nobody qqq", 100_000)).unwrap().is_none());
    }

    #[test]
    fn url_expiry_reads_the_expire_param() {
        assert_eq!(url_expiry("https://x.googlevideo.com/videoplayback?expire=1800000000&ei=a"), 1800000000 - URL_MARGIN_SECS);
        let fallback = url_expiry("https://example.com/a.m4a");
        assert!(fallback > unix_now() && fallback <= unix_now() + URL_TTL.as_secs());
    }

    #[test]
    #[ignore = "network: runs yt-dlp"]
    fn batch_lookup_finds_every_song() {
        let r = Resolver::new();
        let runner = r.runner.clone().expect("yt-dlp");
        let ids: Vec<String> = ["fJ9rUzIMcZQ", "kPhpHvnnn0Q", "ekr2nIex040"].map(String::from).to_vec();
        let started = Instant::now();
        let (found, _) = r.run_ytdlp_batch(&runner, &ids);
        println!("batch of {} in {:?}", ids.len(), started.elapsed());
        assert_eq!(found.len(), ids.len());
        assert!(ids.iter().all(|id| r.cached(id).is_some()));
    }

    #[test]
    fn tells_established_artists_from_ai_song_mills() {
        // Taken from real mixes, December 2026.
        assert!(!established(3, false, "", Some(2026)), "44 releases, all this year");
        assert!(!established(5_350, false, "", Some(2026)));
        assert!(!established(0, false, "", None));
        assert!(established(6_170, false, "", Some(2023)), "small but older than AI songs");
        assert!(established(177_000, true, "", Some(2026)), "new and popular");
        assert!(!established(900_000, true, "The band is a generative AI music project.", Some(2025)));
        assert!(established(900_000, true, "A Mumbai music duo", Some(2015)), "'ai music' inside a word");
    }

    #[test]
    #[ignore = "network: talks to YouTube Music"]
    fn checks_artists_in_a_real_mix() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let cat = Catalogue::new(&std::env::temp_dir().join("voltage-test"));
        for (query, want_real) in [("Arctic Monkeys", true), ("soulful blues 2025", false)] {
            let seed = rt.block_on(cat.search(query)).unwrap().tracks.into_iter().find(|t| !t.video).unwrap();
            let mut seen = HashSet::new();
            let ids: Vec<_> = rt.block_on(cat.radio(&seed.id)).unwrap().into_iter().filter_map(|t| Some((t.artist_id?, t.artist))).filter(|(id, _)| seen.insert(id.clone())).take(8).collect();
            let real = ids.iter().filter(|(id, name)| { let ok = rt.block_on(cat.artist_established(id)).unwrap(); println!("{query}: {name}: {ok}"); ok }).count();
            assert_eq!(real * 2 > ids.len(), want_real, "{query}: {real} of {}", ids.len());
        }
    }

    #[test]
    fn reads_word_times_from_a_lyrics_file() {
        let yaml = "version: '1.0'\nlines:\n- text: 'Paper cups '\n  start_ms: 61250\n  end_ms: 62500\n  words:\n  - text: 'Paper '\n    start_ms: 61250\n    end_ms: 61800\n  - text: \"cups<\"\n    start_ms: 62000\n    end_ms: 62500\n- text: Line only\n  start_ms: 65000\n";
        assert_eq!(word_timed_lrc(yaml).unwrap(), "[01:01.250]<01:01.250>Paper <01:01.800><01:02.000>cups<01:02.500>\n[01:05.000]Line only\n");
        let unspaced = "lines:\n- text: a b\n  start_ms: 0\n  words:\n  - {text: a, start_ms: 0}\n  - {text: b, start_ms: 500}\n";
        assert_eq!(word_timed_lrc(unspaced).unwrap(), "[00:00.000]<00:00.000>a <00:00.500>b \n");
        assert!(word_timed_lrc("lines:\n- text: a\n  start_ms: 0\n").is_none(), "line times only");
        assert!(word_timed_lrc(": not yaml [").is_none());
    }

    #[test]
    fn rejects_injection_in_ids() {
        assert!(valid_id("kPa7bsKwL-c", 11, 11));
        assert!(!valid_id("--exec=calc", 11, 11));
        assert!(!valid_id("abc def ghi", 11, 11));
        assert!(!valid_id("short", 11, 11));
    }
}
