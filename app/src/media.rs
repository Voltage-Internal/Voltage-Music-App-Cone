//! Decoding and streaming.
//!
//! `SymphSource` decodes with symphonia and feeds rodio. We use it instead of rodio's built-in
//! decoder because that one panics on fragmented MP4, which is what YouTube serves (and what
//! some local M4A files are).
//!
//! `StreamBuffer` lets playback start while a remote file is still downloading: the downloader
//! appends bytes, and `StreamReader` blocks a read only until the bytes it needs have arrived.

use std::io::{self, Read, Seek, SeekFrom};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use rodio::source::SeekError;
use rodio::Source;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{Decoder, DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;

// ---------------------------------------------------------------------------
// Decoder source
// ---------------------------------------------------------------------------

pub struct SymphSource {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn Decoder>,
    track_id: u32,
    rate: u32,
    channels: u16,
    samples: Vec<f32>,
    pos: usize,
    scratch: Option<SampleBuffer<f32>>,
    duration: Option<Duration>,
}

impl SymphSource {
    /// Probes `source` and prepares the first block of audio. `ext` is a format hint.
    pub fn new(source: Box<dyn MediaSource>, ext: Option<&str>) -> Result<Self, String> {
        let mss = MediaSourceStream::new(source, Default::default());
        let mut hint = Hint::new();
        if let Some(e) = ext {
            hint.with_extension(e);
        }
        let probed = symphonia::default::get_probe()
            .format(&hint, mss, &FormatOptions { enable_gapless: true, ..Default::default() }, &MetadataOptions::default())
            .map_err(|e| format!("Unsupported or unreadable audio: {e}"))?;
        let format = probed.format;

        let (track_id, params) = format
            .tracks()
            .iter()
            .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
            .map(|t| (t.id, t.codec_params.clone()))
            .ok_or("No audio track in file")?;
        let decoder = symphonia::default::get_codecs()
            .make(&params, &DecoderOptions::default())
            .map_err(|e| format!("Unsupported codec: {e}"))?;

        let duration = match (params.n_frames, params.time_base, params.sample_rate) {
            (Some(n), Some(tb), _) => {
                let t = tb.calc_time(n);
                Some(Duration::from_secs(t.seconds) + Duration::from_secs_f64(t.frac))
            }
            (Some(n), None, Some(sr)) if sr > 0 => Some(Duration::from_secs_f64(n as f64 / sr as f64)),
            _ => None,
        };

        let mut src = Self {
            format,
            decoder,
            track_id,
            rate: params.sample_rate.unwrap_or(44_100),
            channels: params.channels.map(|c| c.count() as u16).unwrap_or(2),
            samples: Vec::new(),
            pos: 0,
            scratch: None,
            duration,
        };
        // Decode one block now so the real sample rate and channel count are known before
        // rodio asks, and so an undecodable file fails here rather than mid-playback.
        if !src.refill() {
            return Err("File contains no playable audio".into());
        }
        Ok(src)
    }

    /// Decodes the next packet into `samples`. Returns false at the end of the stream.
    fn refill(&mut self) -> bool {
        loop {
            let packet = match self.format.next_packet() {
                Ok(p) => p,
                Err(_) => return false, // end of stream, or an unrecoverable read error
            };
            if packet.track_id() != self.track_id {
                continue;
            }
            match self.decoder.decode(&packet) {
                Ok(buf) => {
                    let spec = *buf.spec();
                    let frames = buf.capacity() as u64;
                    let needs_new = self
                        .scratch
                        .as_ref()
                        .map_or(true, |s| (s.capacity() as u64) < frames * spec.channels.count() as u64);
                    if needs_new {
                        self.scratch = Some(SampleBuffer::new(frames, spec));
                    }
                    let scratch = self.scratch.as_mut().expect("scratch buffer");
                    scratch.copy_interleaved_ref(buf);
                    self.samples.clear();
                    self.samples.extend_from_slice(scratch.samples());
                    self.pos = 0;
                    self.rate = spec.rate;
                    self.channels = spec.channels.count() as u16;
                    if !self.samples.is_empty() {
                        return true;
                    }
                }
                // A corrupt packet: skip it rather than stopping the song.
                Err(SymError::DecodeError(_)) => continue,
                Err(_) => return false,
            }
        }
    }
}

impl Iterator for SymphSource {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        if self.pos >= self.samples.len() && !self.refill() {
            return None;
        }
        let s = self.samples[self.pos];
        self.pos += 1;
        Some(s)
    }
}

impl Source for SymphSource {
    fn current_frame_len(&self) -> Option<usize> {
        let left = self.samples.len().saturating_sub(self.pos);
        (left > 0).then_some(left)
    }

    fn channels(&self) -> u16 {
        self.channels
    }

    fn sample_rate(&self) -> u32 {
        self.rate
    }

    fn total_duration(&self) -> Option<Duration> {
        self.duration
    }

    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        self.format
            .seek(
                SeekMode::Accurate,
                SeekTo::Time { time: Time::from(pos.as_secs_f64()), track_id: Some(self.track_id) },
            )
            .map_err(|e| SeekError::Other(Box::new(io::Error::other(e.to_string()))))?;
        self.decoder.reset();
        self.samples.clear();
        self.pos = 0;
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Progressive download buffer
// ---------------------------------------------------------------------------

#[derive(Default)]
struct BufState {
    data: Vec<u8>,
    total: Option<u64>,
    done: bool,
    cancelled: bool,
    error: Option<String>,
}

#[derive(Default)]
pub struct StreamBuffer {
    state: Mutex<BufState>,
    ready: Condvar,
}

impl StreamBuffer {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, BufState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn set_total(&self, total: u64) {
        let mut st = self.lock();
        st.total = Some(total);
        let have = st.data.len() as u64;
        st.data.reserve(total.saturating_sub(have) as usize);
    }

    /// Appends downloaded bytes. Returns false once the stream has been cancelled, which tells
    /// the downloader to stop.
    pub fn push(&self, bytes: &[u8]) -> bool {
        let mut st = self.lock();
        if st.cancelled {
            return false;
        }
        st.data.extend_from_slice(bytes);
        self.ready.notify_all();
        true
    }

    pub fn finish(&self, error: Option<String>) {
        let mut st = self.lock();
        st.done = true;
        st.error = error;
        self.ready.notify_all();
    }

    /// Waits up to `timeout` for the first bytes. False if none came: timed out, failed or cancelled.
    pub fn wait_started(&self, timeout: Duration) -> bool {
        let st = self.lock();
        let (st, _) = self
            .ready
            .wait_timeout_while(st, timeout, |s| s.data.is_empty() && !s.done && !s.cancelled)
            .unwrap_or_else(|e| e.into_inner());
        !st.data.is_empty()
    }

    /// The track was skipped: stop downloading and let any blocked reader return.
    pub fn cancel(&self) {
        let mut st = self.lock();
        st.cancelled = true;
        self.ready.notify_all();
    }
}

pub struct StreamReader {
    buf: Arc<StreamBuffer>,
    pos: u64,
}

impl StreamReader {
    pub fn new(buf: Arc<StreamBuffer>) -> Self {
        Self { buf, pos: 0 }
    }
}

/// How long a read waits for the network before giving up on the stream.
const READ_TIMEOUT: Duration = Duration::from_secs(20);

impl Read for StreamReader {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if out.is_empty() {
            return Ok(0);
        }
        let mut st = self.buf.lock();
        loop {
            let have = st.data.len() as u64;
            if self.pos < have {
                let start = self.pos as usize;
                let n = out.len().min(st.data.len() - start);
                out[..n].copy_from_slice(&st.data[start..start + n]);
                self.pos += n as u64;
                return Ok(n);
            }
            if st.cancelled {
                return Ok(0);
            }
            if st.done {
                return match &st.error {
                    // A download that failed before its first byte has no total yet: report it,
                    // or the decoder sees an empty file and calls the song unsupported.
                    Some(e) if st.total.is_none_or(|t| self.pos < t) => Err(io::Error::other(e.clone())),
                    _ => Ok(0),
                };
            }
            let (guard, timeout) = self
                .buf
                .ready
                .wait_timeout(st, READ_TIMEOUT)
                .unwrap_or_else(|e| e.into_inner());
            st = guard;
            if timeout.timed_out() && (st.data.len() as u64) <= self.pos && !st.done && !st.cancelled {
                return Err(io::Error::new(io::ErrorKind::TimedOut, "stream stalled"));
            }
        }
    }
}

impl Seek for StreamReader {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let new = match to {
            SeekFrom::Start(n) => n as i128,
            SeekFrom::Current(d) => self.pos as i128 + d as i128,
            SeekFrom::End(d) => {
                // Seeking from the end needs the length: known from Content-Length, or once done.
                let mut st = self.buf.lock();
                while st.total.is_none() && !st.done && !st.cancelled {
                    st = self.buf.ready.wait(st).unwrap_or_else(|e| e.into_inner());
                }
                let len = st.total.unwrap_or(st.data.len() as u64);
                len as i128 + d as i128
            }
        };
        if new < 0 {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "seek before start"));
        }
        self.pos = new as u64;
        Ok(self.pos)
    }
}

impl MediaSource for StreamReader {
    fn is_seekable(&self) -> bool {
        true
    }

    fn byte_len(&self) -> Option<u64> {
        self.buf.lock().total
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reader_waits_for_bytes_then_reads_them() {
        let buf = StreamBuffer::new();
        buf.set_total(6);
        let producer = Arc::clone(&buf);
        let t = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            producer.push(b"abc");
            std::thread::sleep(Duration::from_millis(50));
            producer.push(b"def");
            producer.finish(None);
        });
        let mut r = StreamReader::new(buf);
        let mut all = Vec::new();
        r.read_to_end(&mut all).unwrap();
        t.join().unwrap();
        assert_eq!(all, b"abcdef");
    }

    #[test]
    fn seek_from_end_uses_total() {
        let buf = StreamBuffer::new();
        buf.set_total(10);
        let mut r = StreamReader::new(buf);
        assert_eq!(r.seek(SeekFrom::End(-4)).unwrap(), 6);
    }

    /// Decodes and seeks a real file fed through a StreamBuffer, as streamed audio arrives.
    /// Run with VOLTAGE_TEST_AUDIO=<path> cargo test decodes_file -- --ignored.
    #[test]
    #[ignore = "needs an audio file in VOLTAGE_TEST_AUDIO"]
    fn decodes_file_through_stream_buffer() {
        let path = std::env::var("VOLTAGE_TEST_AUDIO").expect("set VOLTAGE_TEST_AUDIO");
        let bytes = std::fs::read(&path).unwrap();
        let buf = StreamBuffer::new();
        buf.set_total(bytes.len() as u64);
        let producer = Arc::clone(&buf);
        let feeder = std::thread::spawn(move || {
            for chunk in bytes.chunks(64 * 1024) {
                producer.push(chunk);
                std::thread::sleep(Duration::from_millis(2));
            }
            producer.finish(None);
        });
        let mut src = SymphSource::new(Box::new(StreamReader::new(buf)), Some("m4a")).unwrap();
        let dur = src.total_duration();
        let peak = (0..200_000).filter_map(|_| src.next()).fold(0f32, |m, s| m.max(s.abs()));
        assert!(peak > 0.01, "decoded audio is silent");
        src.try_seek(Duration::from_secs(60)).unwrap();
        assert!(src.next().is_some(), "nothing after seeking to 1:00");
        feeder.join().unwrap();
        println!("{} Hz, {} ch, duration {dur:?}, peak {peak:.2}", src.sample_rate(), src.channels());
    }

    #[test]
    fn wait_started_sees_first_bytes_or_failure() {
        let buf = StreamBuffer::new();
        let p = Arc::clone(&buf);
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(30)); p.push(b"x"); });
        assert!(buf.wait_started(Duration::from_secs(2)));

        let failed = StreamBuffer::new();
        failed.finish(Some("no stream".into()));
        assert!(!failed.wait_started(Duration::from_secs(2)));

        assert!(!StreamBuffer::new().wait_started(Duration::from_millis(20)));
    }

    #[test]
    fn cancel_unblocks_reader() {
        let buf = StreamBuffer::new();
        let canceller = Arc::clone(&buf);
        let t = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            canceller.cancel();
        });
        let mut r = StreamReader::new(buf);
        let mut b = [0u8; 4];
        assert_eq!(r.read(&mut b).unwrap(), 0);
        t.join().unwrap();
    }
}
