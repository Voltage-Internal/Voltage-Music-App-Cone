//! Music library: finds audio files under a folder, reads their tags, groups them into
//! albums, and locates cover art and lyrics.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use lofty::file::{AudioFile, TaggedFileExt};
use lofty::picture::{MimeType, PictureType};
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey, Tag};
use serde::Serialize;
use walkdir::WalkDir;

/// File types the audio engine can decode.
const AUDIO_EXTENSIONS: &[&str] = &["mp3", "flac", "wav", "ogg", "m4a", "aac"];

/// Image files commonly dropped next to rips when the art is not embedded.
const COVER_FILES: &[&str] = &[
    "cover.jpg", "cover.png", "folder.jpg", "folder.png", "front.jpg", "front.png",
    "album.jpg", "album.png", "Cover.jpg", "Folder.jpg",
];

#[derive(Debug, Clone, Serialize)]
pub struct Track {
    /// Position in `Library::tracks`; the UI refers to tracks by this.
    pub id: usize,
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_id: String,
    pub track_no: Option<u32>,
    pub disc_no: Option<u32>,
    pub year: Option<u32>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Album {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub year: Option<u32>,
    pub track_ids: Vec<usize>,
    pub duration_ms: u64,
    pub has_art: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Library {
    pub tracks: Vec<Track>,
    pub albums: Vec<Album>,
}

/// Where an album's cover comes from. Kept on the Rust side only: the UI asks for art by
/// album id, never by file path, so a page can't use the art endpoint to read arbitrary files.
#[derive(Debug, Clone)]
pub enum ArtSource {
    Embedded(PathBuf),
    File(PathBuf),
}

#[derive(Serialize)]
pub struct Lyrics {
    /// True when `text` is LRC with `[mm:ss.xx]` timestamps.
    pub synced: bool,
    pub text: String,
}

/// Raw per-file data gathered during the walk, before albums are assembled.
struct Scanned {
    track: Track,
    album_artist: String,
    embedded_art: bool,
}

/// Walks `root` and builds the library plus a map from album id to cover art.
///
/// Files with missing or unreadable tags are still included, named after the file, so a
/// badly tagged library does not silently lose tracks.
pub fn scan(root: &Path) -> (Library, HashMap<String, ArtSource>) {
    let mut scanned: Vec<Scanned> = WalkDir::new(root)
        .follow_links(true)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_file() && is_audio(e.path()))
        .map(|e| read_file(e.path()))
        .collect();

    // Artist, album, disc, track number, then title: the order people expect to browse in.
    scanned.sort_by(|a, b| {
        let key = |s: &Scanned| {
            (
                s.album_artist.to_lowercase(),
                s.track.album.to_lowercase(),
                s.track.disc_no.unwrap_or(1),
                s.track.track_no.unwrap_or(u32::MAX),
                s.track.title.to_lowercase(),
            )
        };
        key(a).cmp(&key(b))
    });

    let mut albums: Vec<Album> = Vec::new();
    let mut index_of: HashMap<String, usize> = HashMap::new();
    let mut art: HashMap<String, ArtSource> = HashMap::new();
    let mut folder_cover_cache: HashMap<PathBuf, Option<PathBuf>> = HashMap::new();
    let mut tracks = Vec::with_capacity(scanned.len());

    for (id, mut s) in scanned.into_iter().enumerate() {
        s.track.id = id;
        let album_id = s.track.album_id.clone();

        let i = *index_of.entry(album_id.clone()).or_insert_with(|| {
            albums.push(Album {
                id: album_id.clone(),
                title: s.track.album.clone(),
                artist: s.album_artist.clone(),
                year: s.track.year,
                track_ids: Vec::new(),
                duration_ms: 0,
                has_art: false,
            });
            albums.len() - 1
        });
        let album = &mut albums[i];
        album.track_ids.push(id);
        album.duration_ms += s.track.duration_ms;
        if album.year.is_none() {
            album.year = s.track.year;
        }

        // Prefer embedded art; fall back to a cover image in the track's folder.
        if !art.contains_key(&album_id) {
            let path = PathBuf::from(&s.track.path);
            if s.embedded_art {
                art.insert(album_id.clone(), ArtSource::Embedded(path));
            } else if let Some(dir) = path.parent() {
                let found = folder_cover_cache
                    .entry(dir.to_path_buf())
                    .or_insert_with(|| find_folder_cover(dir))
                    .clone();
                if let Some(file) = found {
                    art.insert(album_id.clone(), ArtSource::File(file));
                }
            }
        }
        album.has_art = art.contains_key(&album_id);
        tracks.push(s.track);
    }

    (Library { tracks, albums }, art)
}

/// Returns `(bytes, mime type)` for an album's cover.
pub fn read_art(source: &ArtSource) -> Option<(Vec<u8>, String)> {
    match source {
        ArtSource::File(path) => {
            let bytes = fs::read(path).ok()?;
            let mime = match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase) {
                Some(ref e) if e == "png" => "image/png",
                _ => "image/jpeg",
            };
            Some((bytes, mime.to_string()))
        }
        ArtSource::Embedded(path) => {
            let tagged = Probe::open(path).ok()?.read().ok()?;
            let tag = tagged.primary_tag().or_else(|| tagged.first_tag())?;
            let pic = tag
                .pictures()
                .iter()
                .find(|p| p.pic_type() == PictureType::CoverFront)
                .or_else(|| tag.pictures().first())?;
            // A type lofty doesn't know is free text from the file, and may not be valid in a header.
            let mime = pic
                .mime_type()
                .filter(|m| !matches!(m, MimeType::Unknown(_)))
                .map(|m| m.as_str().to_string())
                .unwrap_or_else(|| "image/jpeg".into());
            Some((pic.data().to_vec(), mime))
        }
    }
}

/// Lyrics for a track: a sidecar `.lrc` file (synced) first, then lyrics embedded in the tags.
pub fn read_lyrics(path: &Path) -> Option<Lyrics> {
    let lrc = path.with_extension("lrc");
    if let Ok(text) = fs::read_to_string(&lrc) {
        if !text.trim().is_empty() {
            let synced = text.lines().any(is_lrc_line);
            return Some(Lyrics { synced, text });
        }
    }

    let tagged = Probe::open(path).ok()?.read().ok()?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag())?;
    let text = tag.get_string(&ItemKey::Lyrics)?.to_string();
    if text.trim().is_empty() {
        return None;
    }
    let synced = text.lines().any(is_lrc_line);
    Some(Lyrics { synced, text })
}

fn is_lrc_line(line: &str) -> bool {
    let b = line.as_bytes();
    b.len() > 6 && b[0] == b'[' && b[1].is_ascii_digit() && line[1..].contains(':')
}

fn is_audio(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| AUDIO_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn find_folder_cover(dir: &Path) -> Option<PathBuf> {
    COVER_FILES.iter().map(|name| dir.join(name)).find(|p| p.is_file())
}

fn read_file(path: &Path) -> Scanned {
    let fallback_title = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Unknown".into());

    let mut track = Track {
        id: 0,
        path: path.to_string_lossy().into_owned(),
        title: fallback_title,
        artist: "Unknown artist".into(),
        album: "Unknown album".into(),
        album_id: String::new(),
        track_no: None,
        disc_no: None,
        year: None,
        duration_ms: 0,
    };
    let mut album_artist: Option<String> = None;
    let mut embedded_art = false;

    if let Ok(tagged) = Probe::open(path).and_then(|p| p.read()) {
        track.duration_ms = tagged.properties().duration().as_millis() as u64;
        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            apply_tag(&mut track, tag);
            album_artist = non_empty(tag.get_string(&ItemKey::AlbumArtist));
            embedded_art = !tag.pictures().is_empty();
        }
    }

    // Albums group by album artist when present, so a compilation with many track artists
    // stays one album instead of splitting into dozens.
    let album_artist = album_artist.unwrap_or_else(|| track.artist.clone());
    track.album_id = album_key(&album_artist, &track.album);

    Scanned { track, album_artist, embedded_art }
}

fn apply_tag(track: &mut Track, tag: &Tag) {
    if let Some(t) = non_empty(tag.title().as_deref()) {
        track.title = t;
    }
    if let Some(a) = non_empty(tag.artist().as_deref()) {
        track.artist = a;
    }
    if let Some(al) = non_empty(tag.album().as_deref()) {
        track.album = al;
    }
    track.track_no = tag.track();
    track.disc_no = tag.disk();
    track.year = tag
        .get_string(&ItemKey::Year)
        .or_else(|| tag.get_string(&ItemKey::RecordingDate))
        .and_then(parse_year);
}

fn non_empty(s: Option<&str>) -> Option<String> {
    s.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// First four-digit run in a date string: "2019", "2019-04-12" and "12/04/2019" all work.
fn parse_year(s: &str) -> Option<u32> {
    s.as_bytes()
        .windows(4)
        .find(|w| w.iter().all(u8::is_ascii_digit))
        .and_then(|w| std::str::from_utf8(w).ok())
        .and_then(|y| y.parse().ok())
        .filter(|y| (1000..=2999).contains(y))
}

/// Stable id for an album: FNV-1a over normalised artist and title.
fn album_key(artist: &str, album: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in artist.to_lowercase().bytes().chain([0u8]).chain(album.to_lowercase().bytes()) {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A cover whose type isn't valid in an HTTP header used to crash the app.
    #[test]
    fn odd_cover_types_become_jpeg() {
        let tag = {
            let body = [b"\0image/x\ny\0\x03\0".as_slice(), b"\x89PNG\r\n\x1a\nxxxx"].concat();
            let frame = [b"APIC".as_slice(), &(body.len() as u32).to_be_bytes(), &[0, 0], &body].concat();
            [b"ID3\x03\0\0\0\0\0".as_slice(), &[frame.len() as u8], &frame].concat()
        };
        // One second of silent 128 kbps MP3 frames.
        let mut mpeg = vec![0u8; 417];
        mpeg[..4].copy_from_slice(&[0xFF, 0xFB, 0x90, 0x00]);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.mp3");
        fs::write(&path, [tag, mpeg.repeat(38)].concat()).unwrap();
        assert_eq!(read_art(&ArtSource::Embedded(path)).unwrap().1, "image/jpeg");
    }
}
