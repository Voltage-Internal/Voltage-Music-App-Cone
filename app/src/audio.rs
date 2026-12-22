//! Audio engine.
//!
//! rodio's output stream is not `Send`, so it cannot live in Tauri's shared state. A dedicated
//! thread owns the stream, the sink and the queue; the rest of the app talks to it over a
//! channel and reads a published snapshot of its state.
//!
//! Opening a track can take seconds for online songs (yt-dlp lookup, first bytes over the
//! network), so tracks are opened on short-lived loader threads. Each load carries a token;
//! a result whose token is stale (the user skipped meanwhile) is simply dropped.

use std::fs::File;
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use rodio::{OutputStream, OutputStreamHandle, Sink, Source};
use serde::{Deserialize, Serialize};

use crate::media::{StreamBuffer, StreamReader, SymphSource};
use crate::yt::Resolver;

/// What happens when a track ends.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Repeat {
    /// Stop after the last track.
    #[default]
    Off,
    /// Go back to the first track after the last.
    All,
    /// Replay the current track.
    One,
}

#[derive(Clone, Debug)]
pub enum ItemSource {
    Local(PathBuf),
    /// YouTube video id.
    Online(String),
}

#[derive(Clone, Debug)]
pub struct QueueItem {
    /// Stable identifier the UI uses: the file path, or `yt:<video id>`.
    pub key: String,
    pub source: ItemSource,
}

/// Commands the rest of the app can send to the audio thread.
pub enum AudioCmd {
    /// Replace the queue and start playing at `start`.
    PlayQueue { items: Vec<QueueItem>, start: usize },
    /// Append to the end of the queue without interrupting what is playing.
    Enqueue(Vec<QueueItem>),
    Toggle,
    Next,
    Prev,
    Seek(Duration),
    SetVolume(f32),
    SetRepeat(Repeat),
    Stop,
}

/// What the UI needs to draw the player. Cloned out on every poll.
#[derive(Clone, Serialize, Default)]
pub struct PlaybackState {
    pub playing: bool,
    /// True while the current track is being looked up or buffered.
    pub loading: bool,
    /// Index into the current queue, or `None` when nothing is loaded.
    pub index: Option<usize>,
    /// Key of the current track (file path or `yt:<id>`).
    pub current_key: Option<String>,
    pub queue_len: usize,
    pub position_ms: u64,
    pub duration_ms: Option<u64>,
    pub volume: f32,
    pub repeat: Repeat,
    /// Last problem worth showing, e.g. an unplayable song or no audio device.
    pub error: Option<String>,
}

pub struct Audio {
    tx: Sender<AudioCmd>,
    state: Arc<Mutex<PlaybackState>>,
}

impl Audio {
    pub fn spawn(resolver: Arc<Resolver>) -> Self {
        let (tx, rx) = mpsc::channel();
        let state = Arc::new(Mutex::new(PlaybackState { volume: 0.8, ..Default::default() }));
        let shared = Arc::clone(&state);
        thread::Builder::new()
            .name("audio".into())
            .spawn(move || Engine::new(shared, resolver).run(rx))
            .expect("failed to start audio thread");
        Self { tx, state }
    }

    pub fn send(&self, cmd: AudioCmd) {
        let _ = self.tx.send(cmd);
    }

    pub fn snapshot(&self) -> PlaybackState {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

/// Result from a loader thread.
struct Loaded {
    token: u64,
    result: Result<(SymphSource, Option<Arc<StreamBuffer>>), String>,
}

struct Engine {
    state: Arc<Mutex<PlaybackState>>,
    resolver: Arc<Resolver>,
    // Kept alive for the lifetime of the thread: dropping the stream silences everything.
    _stream: Option<OutputStream>,
    handle: Option<OutputStreamHandle>,
    sink: Option<Sink>,
    queue: Vec<QueueItem>,
    index: Option<usize>,
    duration: Option<Duration>,
    volume: f32,
    repeat: Repeat,
    error: Option<String>,
    /// Incremented on every load; results with an older token are discarded.
    token: u64,
    /// The same token, readable from loader threads so a retry stops once the user moves on.
    live_token: Arc<AtomicU64>,
    loading: bool,
    /// Download buffer of the current online track, cancelled when it is replaced.
    stream_buf: Option<Arc<StreamBuffer>>,
    loaded_tx: Sender<Loaded>,
    loaded_rx: Receiver<Loaded>,
}

impl Engine {
    fn new(state: Arc<Mutex<PlaybackState>>, resolver: Arc<Resolver>) -> Self {
        let (stream, handle, error) = match OutputStream::try_default() {
            Ok((s, h)) => (Some(s), Some(h), None),
            Err(e) => (None, None, Some(format!("No audio output device: {e}"))),
        };
        let (loaded_tx, loaded_rx) = mpsc::channel();
        Self {
            state,
            resolver,
            _stream: stream,
            handle,
            sink: None,
            queue: Vec::new(),
            index: None,
            duration: None,
            volume: 0.8,
            repeat: Repeat::Off,
            error,
            token: 0,
            live_token: Arc::new(AtomicU64::new(0)),
            loading: false,
            stream_buf: None,
            loaded_tx,
            loaded_rx,
        }
    }

    fn run(mut self, rx: Receiver<AudioCmd>) {
        loop {
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(cmd) => self.handle_cmd(cmd),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
            while let Ok(done) = self.loaded_rx.try_recv() {
                self.on_loaded(done);
            }
            self.advance_if_finished();
            self.publish();
        }
    }

    fn handle_cmd(&mut self, cmd: AudioCmd) {
        match cmd {
            AudioCmd::PlayQueue { items, start } => {
                self.queue = items;
                if start < self.queue.len() {
                    self.load(start);
                } else {
                    self.stop();
                }
            }
            AudioCmd::Enqueue(items) => {
                self.queue.extend(items);
                self.prefetch_next();
            }
            AudioCmd::Toggle => {
                if let Some(sink) = &self.sink {
                    if sink.is_paused() {
                        sink.play();
                    } else {
                        sink.pause();
                    }
                }
            }
            AudioCmd::Next => self.step(1),
            AudioCmd::Prev => {
                // Like most players: "previous" restarts the track unless you are near its start.
                let near_start = self.sink.as_ref().map(|s| s.get_pos() < Duration::from_secs(3)).unwrap_or(true);
                if near_start {
                    self.step(-1);
                } else if let Some(i) = self.index {
                    self.load(i);
                }
            }
            AudioCmd::Seek(pos) => {
                if let Some(sink) = &self.sink {
                    if let Err(e) = sink.try_seek(pos) {
                        self.error = Some(format!("Seek failed: {e}"));
                    }
                }
            }
            AudioCmd::SetVolume(v) => {
                self.volume = v.clamp(0.0, 1.0);
                if let Some(sink) = &self.sink {
                    sink.set_volume(gain(self.volume));
                }
            }
            AudioCmd::SetRepeat(r) => self.repeat = r,
            AudioCmd::Stop => self.stop(),
        }
    }

    /// Move `delta` tracks through the queue. Past the end it wraps on repeat-all and
    /// stops otherwise; before the start it restarts the first track.
    fn step(&mut self, delta: isize) {
        let Some(i) = self.index else { return };
        let next = i as isize + delta;
        if next >= 0 && (next as usize) < self.queue.len() {
            self.load(next as usize);
        } else if delta > 0 {
            if self.repeat == Repeat::All && !self.queue.is_empty() {
                self.load(0);
            } else {
                self.stop();
            }
        } else {
            self.load(0);
        }
    }

    /// Stops what is playing and starts opening queue entry `i` on a loader thread.
    fn load(&mut self, i: usize) {
        let Some(item) = self.queue.get(i).cloned() else {
            self.stop();
            return;
        };
        self.drop_current();
        self.token += 1;
        self.live_token.store(self.token, Ordering::Relaxed);
        self.index = Some(i);
        self.loading = true;
        self.error = None;

        let token = self.token;
        let tx = self.loaded_tx.clone();
        let resolver = Arc::clone(&self.resolver);
        let live = Arc::clone(&self.live_token);
        thread::spawn(move || {
            let result = open_with_retries(&item, &resolver, || live.load(Ordering::Relaxed) == token);
            let _ = tx.send(Loaded { token, result });
        });
    }

    fn on_loaded(&mut self, done: Loaded) {
        if done.token != self.token {
            // The user moved on while this was loading.
            if let Ok((_, Some(buf))) = done.result {
                buf.cancel();
            }
            return;
        }
        self.loading = false;
        match done.result {
            Ok((source, buf)) => {
                let Some(handle) = &self.handle else { return };
                let sink = match Sink::try_new(handle) {
                    Ok(s) => s,
                    Err(e) => {
                        self.error = Some(format!("Could not open audio output: {e}"));
                        return;
                    }
                };
                self.duration = source.total_duration();
                sink.set_volume(gain(self.volume));
                sink.append(source);
                self.sink = Some(sink);
                self.stream_buf = buf;
                self.prefetch_next();
            }
            Err(e) => {
                self.error = Some(e);
                // Skip the unplayable track instead of stalling the queue.
                self.step(1);
            }
        }
    }

    /// Look up the next few online songs' streams now, in one batch, so moving on or skipping
    /// ahead starts without waiting on yt-dlp.
    fn prefetch_next(&self) {
        let Some(i) = self.index else { return };
        let ids: Vec<String> = self
            .queue
            .iter()
            .skip(i + 1)
            .take(8)
            .filter_map(|q| match &q.source {
                ItemSource::Online(id) => Some(id.clone()),
                _ => None,
            })
            .collect();
        if let Some(next) = ids.first() {
            crate::sabr::prefetch(next);
        }
        if !ids.is_empty() {
            self.resolver.prefetch_many(ids);
        }
    }

    fn drop_current(&mut self) {
        if let Some(sink) = self.sink.take() {
            sink.stop();
        }
        if let Some(buf) = self.stream_buf.take() {
            buf.cancel();
        }
        self.duration = None;
    }

    fn stop(&mut self) {
        self.drop_current();
        self.token += 1; // invalidate any load in flight
        self.live_token.store(self.token, Ordering::Relaxed);
        self.loading = false;
        self.index = None;
    }

    /// A finished track leaves the sink empty while not paused: move on to the next one.
    fn advance_if_finished(&mut self) {
        if self.loading {
            return;
        }
        let finished = self.sink.as_ref().map(|s| s.empty() && !s.is_paused()).unwrap_or(false);
        if finished {
            match (self.repeat, self.index) {
                (Repeat::One, Some(i)) => self.load(i),
                _ => self.step(1),
            }
        }
    }

    fn publish(&self) {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        st.playing = !self.loading && self.sink.as_ref().map(|s| !s.is_paused() && !s.empty()).unwrap_or(false);
        st.loading = self.loading;
        st.index = self.index;
        st.current_key = self.index.and_then(|i| self.queue.get(i)).map(|q| q.key.clone());
        st.queue_len = self.queue.len();
        st.position_ms = if self.loading {
            0
        } else {
            self.sink.as_ref().map(|s| s.get_pos().as_millis() as u64).unwrap_or(0)
        };
        st.duration_ms = self.duration.map(|d| d.as_millis() as u64);
        st.volume = self.volume;
        st.repeat = self.repeat;
        st.error = self.error.clone();
    }
}

/// Tries an online song up to three times before giving up on it. A first attempt can fail
/// for passing reasons (a yt-dlp hiccup, or YouTube refusing a stream URL on its first
/// request), and skipping to the next song then looked like the player ignoring the click.
/// Each retry drops the cached URL and looks it up afresh. `still_wanted` stops the retries
/// once the user has moved on.
fn open_with_retries(
    item: &QueueItem,
    resolver: &Arc<Resolver>,
    still_wanted: impl Fn() -> bool,
) -> Result<(SymphSource, Option<Arc<StreamBuffer>>), String> {
    let ItemSource::Online(id) = &item.source else { return open(item, resolver) };
    let mut last = String::new();
    for attempt in 0..3u64 {
        if attempt > 0 {
            if !still_wanted() {
                break;
            }
            resolver.forget(id);
            thread::sleep(Duration::from_millis(600 * attempt));
        }
        match open(item, resolver) {
            Ok(v) => return Ok(v),
            // Retrying won't help a song YouTube won't stream at all.
            Err(e) if e.contains("age-restricted") || e.contains("isn't available") || e.contains("Invalid track") => return Err(e),
            Err(e) => last = e,
        }
    }
    Err(last)
}

/// Opens a queue item into a decodable source. Runs on a loader thread; may block.
fn open(item: &QueueItem, resolver: &Arc<Resolver>) -> Result<(SymphSource, Option<Arc<StreamBuffer>>), String> {
    match &item.source {
        ItemSource::Local(path) => {
            let file = File::open(path).map_err(|e| format!("Can't open {}: {e}", path.display()))?;
            let ext = path.extension().and_then(|e| e.to_str());
            let src = SymphSource::new(Box::new(file), ext).map_err(|e| format!("{}: {e}", path.display()))?;
            Ok((src, None))
        }
        ItemSource::Online(id) => {
            let buf = first_stream(id, resolver)?;
            match SymphSource::new(Box::new(StreamReader::new(Arc::clone(&buf))), Some("m4a")) {
                Ok(src) => Ok((src, Some(buf))),
                Err(e) => {
                    buf.cancel();
                    Err(e)
                }
            }
        }
    }
}

/// How long to wait for any audio before giving up on a song.
const FIRST_AUDIO: Duration = Duration::from_secs(20);

/// Starts a song both ways at once, over YouTube's SABR stream and through yt-dlp, and returns
/// whichever sends audio first; the other is cancelled. SABR has the next song in the queue
/// downloading already, but makes a fresh stream wait a few seconds; yt-dlp is quick for a song
/// whose link it looked up when you hovered it. Either alone keeps songs playing if the other breaks.
fn first_stream(id: &str, resolver: &Arc<Resolver>) -> Result<Arc<StreamBuffer>, String> {
    let t0 = std::time::Instant::now();
    let sabr = crate::sabr::begin(id);
    if let Some((_, buf)) = &sabr {
        if buf.progress().0 {
            eprintln!("{id}: SABR, already downloading");
            return Ok(Arc::clone(buf));
        }
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let (r, vid) = (Arc::clone(resolver), id.to_string());
    thread::spawn(move || {
        let _ = tx.send(r.resolve(&vid).map(|url| r.download(url)));
    });
    let deadline = std::time::Instant::now() + FIRST_AUDIO;
    let mut ytdlp: Option<Result<Arc<StreamBuffer>, String>> = None;
    let finish = |sabr: &Option<(u64, Arc<StreamBuffer>)>, ytdlp: Option<Result<Arc<StreamBuffer>, String>>, rx: std::sync::mpsc::Receiver<Result<Arc<StreamBuffer>, String>>| {
        if let Some((job, buf)) = sabr {
            crate::sabr::cancel(*job, buf);
        }
        match ytdlp {
            Some(Ok(buf)) => buf.cancel(),
            // Still looking the song up: cancel its download once it starts.
            None => drop(thread::spawn(move || {
                if let Ok(Ok(buf)) = rx.recv() {
                    buf.cancel();
                }
            })),
            Some(Err(_)) => {}
        }
    };
    loop {
        if ytdlp.is_none() {
            if let Ok(res) = rx.try_recv() {
                ytdlp = Some(res);
            }
        }
        let sabr_state = sabr.as_ref().map(|(_, b)| b.progress());
        if let Some((true, _)) = sabr_state {
            let buf = Arc::clone(&sabr.as_ref().expect("sabr").1);
            eprintln!("{id}: SABR first, {} ms (yt-dlp: {})", t0.elapsed().as_millis(), match &ytdlp { None => "still looking up", Some(Ok(_)) => "downloading", Some(Err(_)) => "failed" });
            finish(&None, ytdlp, rx);
            return Ok(buf);
        }
        if let Some(Ok(buf)) = &ytdlp {
            if buf.progress().0 {
                let buf = Arc::clone(buf);
                eprintln!("{id}: yt-dlp first, {} ms", t0.elapsed().as_millis());
                finish(&sabr, None, rx);
                return Ok(buf);
            }
        }
        let sabr_failed = sabr_state.is_none_or(|(_, failed)| failed);
        let ytdlp_failed = match &ytdlp {
            Some(Err(_)) => true,
            Some(Ok(buf)) => buf.progress().1,
            None => false,
        };
        if sabr_failed && ytdlp_failed {
            return Err(match ytdlp {
                Some(Err(e)) => e,
                _ => "Couldn't start this song. Check your connection.".into(),
            });
        }
        if std::time::Instant::now() > deadline {
            finish(&sabr, ytdlp, rx);
            return Err("This song took too long to start. Check your connection.".into());
        }
        thread::sleep(Duration::from_millis(25));
    }
}

/// Signal level for a slider position from 0 to 1. Ears barely notice changes near full level, so
/// a straight line would sound nearly full from halfway up; a cube spreads the change evenly. The
/// top is half the raw level (-6 dB): songs arrive mastered close to the limit, and streaming apps
/// usually turn them down. `soundcloud.js` uses the same curve.
fn gain(slider: f32) -> f32 {
    0.5 * slider.powi(3)
}

#[cfg(test)]
mod tests {
    use super::gain;

    #[test]
    fn slider_is_quiet_low_down_and_never_full_level() {
        assert_eq!(gain(0.0), 0.0);
        assert_eq!(gain(1.0), 0.5);
        assert!((gain(0.5) - 0.0625).abs() < 1e-6);
        assert!((1..=100).all(|i| gain(i as f32 / 100.0) > gain((i - 1) as f32 / 100.0)));
    }
}
