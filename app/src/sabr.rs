//! YouTube audio over SABR, YouTube's own streaming protocol, which most songs now need.
//!
//! The work happens in a hidden webview window running the public youtubei.js, googlevideo and
//! bgutils-js libraries (bundled as `ui/vendor/sabr-resolver.js`, built from `resolver/`). The
//! window opens https://www.youtube.com/robots.txt, a plain text page that runs none of YouTube's
//! scripts but gives the injected code youtube.com's origin, which Google's BotGuard requires
//! before it mints the token YouTube's streams need. It may open nothing else.
//!
//! This module is the Rust half: it asks that window for a song and collects the audio chunks it
//! sends back into a [`StreamBuffer`], so playback starts on the first bytes. If the window isn't
//! ready, or a song doesn't start in time, [`stream`] returns `None` and the caller uses yt-dlp.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, WebviewUrl, WebviewWindowBuilder};

use crate::media::StreamBuffer;

pub const WINDOW: &str = "resolver";
const PAGE: &str = "https://www.youtube.com/robots.txt";
const SCRIPT: &str = include_str!("../../ui/vendor/sabr-resolver.js");

/// How long a song may take to send its first audio before yt-dlp takes over.
const FIRST_BYTES: Duration = Duration::from_secs(8);

#[derive(Default)]
struct Bridge {
    app: OnceLock<AppHandle>,
    ready: AtomicBool,
    next_job: AtomicU64,
    jobs: Mutex<HashMap<u64, Arc<StreamBuffer>>>,
    /// The next song in the queue, already downloading: YouTube makes a new stream wait a few
    /// seconds before its first audio, so the next song starts early.
    upcoming: Mutex<Option<(String, u64, Arc<StreamBuffer>)>>,
}

static BRIDGE: OnceLock<Bridge> = OnceLock::new();

fn bridge() -> &'static Bridge {
    BRIDGE.get_or_init(Bridge::default)
}

/// Opens the hidden resolver window. Called once at startup.
pub fn init(app: &AppHandle) {
    let _ = bridge().app.set(app.clone());
    let page: tauri::Url = PAGE.parse().expect("resolver page url");
    if let Err(e) = WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::External(page))
        .title("Voltage resolver")
        .visible(false)
        .skip_taskbar(true)
        .focused(false)
        .initialization_script(SCRIPT)
        // The window may open its one page and nothing else.
        .on_navigation(|url| url.as_str() == PAGE)
        .build()
    {
        eprintln!("resolver window failed to open, YouTube songs will use yt-dlp: {e}");
    }
}

#[derive(Clone, Serialize)]
struct Start<'a> {
    job: u64,
    id: &'a str,
}

/// Starts streaming a YouTube song through the resolver window. Returns its buffer once the
/// first audio has arrived, or `None` (with the job cancelled) so the caller can use yt-dlp.
pub fn stream(video_id: &str) -> Option<Arc<StreamBuffer>> {
    let b = bridge();
    let upcoming = b.upcoming.lock().ok()?.take_if(|(id, ..)| id == video_id);
    let (job, buf) = match upcoming {
        Some((_, job, buf)) => (job, buf),
        None => start(video_id)?,
    };
    if !buf.wait_started(FIRST_BYTES) {
        cancel(job, &buf);
        return None;
    }
    Some(buf)
}

/// Starts downloading the song that plays next, replacing any earlier one that was never played.
pub fn prefetch(video_id: &str) {
    let Ok(mut upcoming) = bridge().upcoming.lock() else { return };
    if upcoming.as_ref().is_some_and(|(id, ..)| id == video_id) {
        return;
    }
    if let Some((_, job, buf)) = upcoming.take() {
        cancel(job, &buf);
    }
    *upcoming = start(video_id).map(|(job, buf)| (video_id.to_string(), job, buf));
}

fn start(video_id: &str) -> Option<(u64, Arc<StreamBuffer>)> {
    let b = bridge();
    if !b.ready.load(Ordering::Acquire) {
        return None;
    }
    let app = b.app.get()?;
    let job = b.next_job.fetch_add(1, Ordering::Relaxed);
    let buf = StreamBuffer::new();
    b.jobs.lock().ok()?.insert(job, Arc::clone(&buf));
    if app.emit_to(WINDOW, "sabr-start", Start { job, id: video_id }).is_err() {
        cancel(job, &buf);
        return None;
    }
    Some((job, buf))
}

fn cancel(job: u64, buf: &StreamBuffer) {
    buf.cancel();
    if let Ok(mut jobs) = bridge().jobs.lock() {
        jobs.remove(&job);
    }
    if let Some(app) = bridge().app.get() {
        let _ = app.emit_to(WINDOW, "sabr-cancel", job);
    }
}

fn job(id: u64) -> Option<Arc<StreamBuffer>> {
    bridge().jobs.lock().ok()?.get(&id).cloned()
}

/// Only the resolver window may use these commands (also enforced by its capability).
fn from_resolver(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == WINDOW { Ok(()) } else { Err("not allowed".into()) }
}

#[tauri::command]
pub fn sabr_ready(window: tauri::WebviewWindow, ready: bool, error: Option<String>) -> Result<(), String> {
    from_resolver(&window)?;
    if let Some(e) = error {
        eprintln!("SABR resolver not ready, using yt-dlp: {e}");
    }
    bridge().ready.store(ready, Ordering::Release);
    Ok(())
}

#[tauri::command]
pub fn sabr_meta(window: tauri::WebviewWindow, job: u64, total: Option<u64>) -> Result<(), String> {
    from_resolver(&window)?;
    if let (Some(buf), Some(total)) = (self::job(job), total) {
        buf.set_total(total);
    }
    Ok(())
}

/// One chunk of audio. Returns false once the song is no longer wanted, so the window stops.
#[tauri::command]
pub fn sabr_chunk(window: tauri::WebviewWindow, request: tauri::ipc::Request<'_>) -> Result<bool, String> {
    from_resolver(&window)?;
    let id: u64 = request
        .headers()
        .get("x-job")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok())
        .ok_or("missing job")?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("expected raw bytes".into()) };
    let Some(buf) = job(id) else { return Ok(false) };
    if buf.push(bytes) {
        Ok(true)
    } else {
        cancel(id, &buf);
        Ok(false)
    }
}

#[tauri::command]
pub fn sabr_end(window: tauri::WebviewWindow, job: u64, error: Option<String>) -> Result<(), String> {
    from_resolver(&window)?;
    let buf = bridge().jobs.lock().ok().and_then(|mut j| j.remove(&job));
    if let Some(e) = &error {
        eprintln!("SABR stream {job} failed: {e}");
    }
    if let Some(buf) = buf {
        buf.finish(error);
    }
    Ok(())
}
