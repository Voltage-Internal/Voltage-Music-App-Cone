//! Request throttling, so a busy session never looks like a bot to YouTube.
//!
//! YouTube rate-limits and eventually blocks IPs that send bursts of requests. Every call that
//! reaches YouTube reserves a slot here first. Two limits apply at once: a minimum gap between
//! requests, and a ceiling per rolling minute. Over the ceiling, callers wait instead of failing.

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub struct Throttle {
    min_gap: Duration,
    per_minute: usize,
    /// Give up rather than wait longer than this; the caller reports "too many requests".
    max_wait: Duration,
    state: Mutex<State>,
}

struct State {
    /// When the most recently reserved slot starts (may be in the future).
    last: Option<Instant>,
    /// Start times of slots in the last minute, oldest first.
    recent: VecDeque<Instant>,
}

#[derive(Debug)]
pub struct TooBusy;

impl std::fmt::Display for TooBusy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Too many requests to YouTube right now. Try again in a minute.")
    }
}

impl std::error::Error for TooBusy {}

impl Throttle {
    pub const fn new(min_gap: Duration, per_minute: usize, max_wait: Duration) -> Self {
        Self {
            min_gap,
            per_minute,
            max_wait,
            state: Mutex::new(State { last: None, recent: VecDeque::new() }),
        }
    }

    /// Books the next free slot and returns how long to wait before using it.
    ///
    /// Slots are booked under the lock but waited for outside it, so concurrent callers queue
    /// up in order without holding the lock while sleeping.
    pub fn reserve(&self) -> Result<Duration, TooBusy> {
        let now = Instant::now();
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());

        while st.recent.front().is_some_and(|t| now.duration_since(*t) >= Duration::from_secs(60)) {
            st.recent.pop_front();
        }

        let mut start = st.last.map_or(now, |last| (last + self.min_gap).max(now));
        if st.recent.len() >= self.per_minute {
            // Wait until the oldest slot in the window falls out of it.
            let oldest = st.recent[st.recent.len() - self.per_minute];
            start = start.max(oldest + Duration::from_secs(60));
        }

        let wait = start.saturating_duration_since(now);
        if wait > self.max_wait {
            return Err(TooBusy);
        }
        st.last = Some(start);
        st.recent.push_back(start);
        Ok(wait)
    }

    /// Books a slot only if one is free right now. For opportunistic work like prefetching,
    /// which must never queue ahead of, and so delay, something the user actually clicked.
    pub fn try_now(&self) -> bool {
        let now = Instant::now();
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        while st.recent.front().is_some_and(|t| now.duration_since(*t) >= Duration::from_secs(60)) {
            st.recent.pop_front();
        }
        let gap_ok = st.last.map_or(true, |last| now >= last + self.min_gap);
        // Keep a little headroom in the per-minute budget for real requests.
        let budget_ok = st.recent.len() + 3 < self.per_minute;
        if gap_ok && budget_ok {
            st.last = Some(now);
            st.recent.push_back(now);
            true
        } else {
            false
        }
    }

    /// Blocking wait, for plain threads.
    pub fn wait_blocking(&self) -> Result<(), TooBusy> {
        let d = self.reserve()?;
        if !d.is_zero() {
            std::thread::sleep(d);
        }
        Ok(())
    }

    /// Async wait, for Tauri commands.
    pub async fn wait(&self) -> Result<(), TooBusy> {
        let d = self.reserve()?;
        if !d.is_zero() {
            tokio::time::sleep(d).await;
        }
        Ok(())
    }
}

/// Catalogue requests: search, albums, artists, charts, lyrics. Searches are debounced in the
/// UI, so normal browsing stays far below this.
pub static CATALOGUE: Throttle = Throttle::new(Duration::from_millis(350), 50, Duration::from_secs(30));

/// Stream lookups via yt-dlp. One per song played, plus a prefetch of the next song.
pub static STREAMS: Throttle = Throttle::new(Duration::from_millis(1200), 20, Duration::from_secs(45));

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spaces_requests_by_min_gap() {
        let t = Throttle::new(Duration::from_millis(100), 100, Duration::from_secs(5));
        assert_eq!(t.reserve().unwrap(), Duration::ZERO);
        let second = t.reserve().unwrap();
        assert!(second > Duration::from_millis(80) && second <= Duration::from_millis(100));
        let third = t.reserve().unwrap();
        assert!(third > Duration::from_millis(180));
    }

    #[test]
    fn try_now_never_queues() {
        let t = Throttle::new(Duration::from_millis(500), 100, Duration::from_secs(5));
        assert!(t.try_now());
        // Inside the gap: refuse instead of booking a future slot.
        assert!(!t.try_now());
        // A real request still gets the next slot, not one pushed back by prefetches.
        let wait = t.reserve().unwrap();
        assert!(wait <= Duration::from_millis(500));
    }

    #[test]
    fn refuses_when_wait_too_long() {
        let t = Throttle::new(Duration::from_millis(0), 2, Duration::from_secs(1));
        t.reserve().unwrap();
        t.reserve().unwrap();
        // The third request would have to wait ~60s for the window to clear.
        assert!(t.reserve().is_err());
    }
}
