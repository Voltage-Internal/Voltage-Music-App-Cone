//! Audio engine.
//!
//! rodio's output stream is not `Send`, so it cannot live in Tauri's shared state. Instead a
//! dedicated thread owns the stream, the sink and the queue, and the rest of the app talks to
//! it over a channel. The thread publishes a snapshot of its state that the UI reads.

use std::fs::File;
use std::io::BufReader;
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use rodio::{Decoder, OutputStream, OutputStreamHandle, Sink, Source};
use serde::{Deserialize, Serialize};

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

/// Commands the rest of the app can send to the audio thread.
pub enum AudioCmd {
    /// Replace the queue and start playing at `start`.
    PlayQueue { paths: Vec<PathBuf>, start: usize },
    /// Append to the end of the queue without interrupting what is playing.
    Enqueue(Vec<PathBuf>),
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
    /// Index into the current queue, or `None` when nothing is loaded.
    pub index: Option<usize>,
    /// File currently loaded, so the UI can identify the track without mirroring the queue.
    pub current_path: Option<String>,
    pub queue_len: usize,
    pub position_ms: u64,
    pub duration_ms: Option<u64>,
    pub volume: f32,
    pub repeat: Repeat,
    /// Last problem worth showing, e.g. an unreadable file or no audio device.
    pub error: Option<String>,
}

pub struct Audio {
    tx: Sender<AudioCmd>,
    state: Arc<Mutex<PlaybackState>>,
}

impl Audio {
    pub fn spawn() -> Self {
        let (tx, rx) = mpsc::channel();
        let state = Arc::new(Mutex::new(PlaybackState {
            volume: 0.8,
            ..Default::default()
        }));
        let shared = Arc::clone(&state);
        thread::Builder::new()
            .name("audio".into())
            .spawn(move || Engine::new(shared).run(rx))
            .expect("failed to start audio thread");
        Self { tx, state }
    }

    pub fn send(&self, cmd: AudioCmd) {
        // If the audio thread has died there is nothing useful to do with the error here;
        // the next snapshot will still show the last state and any recorded error.
        let _ = self.tx.send(cmd);
    }

    pub fn snapshot(&self) -> PlaybackState {
        self.state.lock().expect("audio state poisoned").clone()
    }
}

struct Engine {
    state: Arc<Mutex<PlaybackState>>,
    // Kept alive for the lifetime of the thread: dropping the stream silences everything.
    _stream: Option<OutputStream>,
    handle: Option<OutputStreamHandle>,
    sink: Option<Sink>,
    queue: Vec<PathBuf>,
    index: Option<usize>,
    duration: Option<Duration>,
    volume: f32,
    repeat: Repeat,
    error: Option<String>,
}

impl Engine {
    fn new(state: Arc<Mutex<PlaybackState>>) -> Self {
        let (stream, handle, error) = match OutputStream::try_default() {
            Ok((s, h)) => (Some(s), Some(h), None),
            Err(e) => (None, None, Some(format!("No audio output device: {e}"))),
        };
        Self {
            state,
            _stream: stream,
            handle,
            sink: None,
            queue: Vec::new(),
            index: None,
            duration: None,
            volume: 0.8,
            repeat: Repeat::Off,
            error,
        }
    }

    fn run(mut self, rx: Receiver<AudioCmd>) {
        loop {
            match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(cmd) => self.handle_cmd(cmd),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
            self.advance_if_finished();
            self.publish();
        }
    }

    fn handle_cmd(&mut self, cmd: AudioCmd) {
        match cmd {
            AudioCmd::PlayQueue { paths, start } => {
                self.queue = paths;
                if start < self.queue.len() {
                    self.load(start);
                } else {
                    self.stop();
                }
            }
            AudioCmd::Enqueue(paths) => self.queue.extend(paths),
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
                let near_start = self
                    .sink
                    .as_ref()
                    .map(|s| s.get_pos() < Duration::from_secs(3))
                    .unwrap_or(true);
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
                    sink.set_volume(self.volume);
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

    /// Load and start queue entry `i`. Unreadable files are skipped rather than stalling.
    fn load(&mut self, i: usize) {
        let Some(handle) = &self.handle else { return };

        let mut i = i;
        loop {
            let Some(path) = self.queue.get(i).cloned() else {
                self.stop();
                return;
            };
            match open(&path) {
                Ok(source) => {
                    if let Some(old) = self.sink.take() {
                        old.stop();
                    }
                    let sink = match Sink::try_new(handle) {
                        Ok(s) => s,
                        Err(e) => {
                            self.error = Some(format!("Could not open audio output: {e}"));
                            self.stop();
                            return;
                        }
                    };
                    self.duration = source.total_duration();
                    sink.set_volume(self.volume);
                    sink.append(source);
                    self.sink = Some(sink);
                    self.index = Some(i);
                    self.error = None;
                    return;
                }
                Err(e) => {
                    self.error = Some(e);
                    i += 1; // skip the bad file and try the next one
                }
            }
        }
    }

    fn stop(&mut self) {
        if let Some(sink) = self.sink.take() {
            sink.stop();
        }
        self.index = None;
        self.duration = None;
    }

    /// A finished track leaves the sink empty while not paused: move on to the next one.
    fn advance_if_finished(&mut self) {
        let finished = self
            .sink
            .as_ref()
            .map(|s| s.empty() && !s.is_paused())
            .unwrap_or(false);
        if finished {
            match (self.repeat, self.index) {
                (Repeat::One, Some(i)) => self.load(i),
                _ => self.step(1),
            }
        }
    }

    fn publish(&self) {
        let mut st = self.state.lock().expect("audio state poisoned");
        st.playing = self.sink.as_ref().map(|s| !s.is_paused() && !s.empty()).unwrap_or(false);
        st.index = self.index;
        st.current_path = self
            .index
            .and_then(|i| self.queue.get(i))
            .map(|p| p.to_string_lossy().into_owned());
        st.queue_len = self.queue.len();
        st.position_ms = self.sink.as_ref().map(|s| s.get_pos().as_millis() as u64).unwrap_or(0);
        st.duration_ms = self.duration.map(|d| d.as_millis() as u64);
        st.volume = self.volume;
        st.repeat = self.repeat;
        st.error = self.error.clone();
    }
}

fn open(path: &PathBuf) -> Result<Decoder<BufReader<File>>, String> {
    let file = File::open(path).map_err(|e| format!("Can't open {}: {e}", path.display()))?;
    Decoder::new(BufReader::new(file)).map_err(|e| format!("Can't decode {}: {e}", path.display()))
}
