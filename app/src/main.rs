// Hide the console window in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod audio;
mod library;

use std::borrow::Cow;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use audio::{Audio, AudioCmd, PlaybackState, Repeat};
use library::{ArtSource, Library, Lyrics};
use tauri::http::{Response, StatusCode};
use tauri::{Manager, State};

/// Album id -> where its cover lives. Filled by each scan, read by the `voltage://` protocol.
#[derive(Default)]
struct Covers(Mutex<HashMap<String, ArtSource>>);

#[tauri::command]
fn default_music_dir() -> Option<String> {
    dirs::audio_dir().map(|p| p.to_string_lossy().into_owned())
}

/// Scanning a big library can take seconds, so it runs off the main thread.
#[tauri::command]
async fn scan_library(covers: State<'_, Covers>, dir: Option<String>) -> Result<Library, String> {
    let root = match dir.filter(|d| !d.trim().is_empty()) {
        Some(d) => PathBuf::from(d),
        None => dirs::audio_dir().ok_or("Couldn't find your Music folder. Enter a folder path.")?,
    };
    if !root.is_dir() {
        return Err(format!("Not a folder: {}", root.display()));
    }
    let (library, art) = tauri::async_runtime::spawn_blocking(move || library::scan(&root))
        .await
        .map_err(|e| format!("Scan failed: {e}"))?;
    *covers.0.lock().map_err(|_| "Cover cache unavailable")? = art;
    Ok(library)
}

#[tauri::command]
fn lyrics(path: String) -> Option<Lyrics> {
    library::read_lyrics(&PathBuf::from(path))
}

#[tauri::command]
fn play_queue(audio: State<Audio>, paths: Vec<String>, start: usize) {
    let paths = paths.into_iter().map(PathBuf::from).collect();
    audio.send(AudioCmd::PlayQueue { paths, start });
}

#[tauri::command]
fn enqueue(audio: State<Audio>, paths: Vec<String>) {
    audio.send(AudioCmd::Enqueue(paths.into_iter().map(PathBuf::from).collect()));
}

#[tauri::command]
fn toggle(audio: State<Audio>) {
    audio.send(AudioCmd::Toggle);
}

#[tauri::command]
fn next(audio: State<Audio>) {
    audio.send(AudioCmd::Next);
}

#[tauri::command]
fn prev(audio: State<Audio>) {
    audio.send(AudioCmd::Prev);
}

#[tauri::command]
fn seek(audio: State<Audio>, ms: u64) {
    audio.send(AudioCmd::Seek(Duration::from_millis(ms)));
}

#[tauri::command]
fn set_volume(audio: State<Audio>, volume: f32) {
    audio.send(AudioCmd::SetVolume(volume));
}

#[tauri::command]
fn set_repeat(audio: State<Audio>, repeat: Repeat) {
    audio.send(AudioCmd::SetRepeat(repeat));
}

#[tauri::command]
fn stop(audio: State<Audio>) {
    audio.send(AudioCmd::Stop);
}

#[tauri::command]
fn playback_state(audio: State<Audio>) -> PlaybackState {
    audio.snapshot()
}

fn not_found() -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .body(Cow::Borrowed(&[][..]))
        .expect("static response")
}

fn main() {
    tauri::Builder::default()
        .manage(Audio::spawn())
        .manage(Covers::default())
        // Cover art: `voltage://localhost/<album id>` (http://voltage.localhost/<id> on Windows).
        // Lookups go through album ids only, so the page cannot request arbitrary file paths.
        .register_asynchronous_uri_scheme_protocol("voltage", |ctx, request, responder| {
            let album_id = request.uri().path().trim_start_matches('/').to_string();
            let source = ctx
                .app_handle()
                .state::<Covers>()
                .0
                .lock()
                .ok()
                .and_then(|map| map.get(&album_id).cloned());

            // Reading tags off disk is slow enough to stutter the UI if done inline.
            std::thread::spawn(move || {
                let response = source
                    .and_then(|s| library::read_art(&s))
                    .map(|(bytes, mime)| {
                        Response::builder()
                            .header("Content-Type", mime)
                            .header("Cache-Control", "max-age=86400")
                            .body(Cow::Owned(bytes))
                            .expect("art response")
                    })
                    .unwrap_or_else(not_found);
                responder.respond(response);
            });
        })
        .invoke_handler(tauri::generate_handler![
            default_music_dir,
            scan_library,
            lyrics,
            play_queue,
            enqueue,
            toggle,
            next,
            prev,
            seek,
            set_volume,
            set_repeat,
            stop,
            playback_state,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Voltage Player");
}
