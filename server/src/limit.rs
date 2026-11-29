//! In-memory rate limiting for sign-in and sign-up.
//!
//! The server sits behind a public Cloudflare Tunnel address, so without this anyone could try
//! passwords as fast as the network allows.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct Limiter {
    hits: Mutex<HashMap<String, VecDeque<Instant>>>,
}

impl Limiter {
    fn prune(q: &mut VecDeque<Instant>, window: Duration, now: Instant) {
        while q.front().is_some_and(|t| now.duration_since(*t) >= window) {
            q.pop_front();
        }
    }

    /// Records a hit and returns false if `key` already had `max` hits within `window`.
    pub fn allow(&self, key: &str, max: usize, window: Duration) -> bool {
        let now = Instant::now();
        let mut map = self.hits.lock().unwrap_or_else(|e| e.into_inner());
        if map.len() > 10_000 {
            map.retain(|_, q| {
                Self::prune(q, Duration::from_secs(3600), now);
                !q.is_empty()
            });
        }
        let q = map.entry(key.to_string()).or_default();
        Self::prune(q, window, now);
        if q.len() >= max {
            return false;
        }
        q.push_back(now);
        true
    }

    /// Hits for `key` within `window`, without recording one.
    pub fn count(&self, key: &str, window: Duration) -> usize {
        let now = Instant::now();
        let mut map = self.hits.lock().unwrap_or_else(|e| e.into_inner());
        map.get_mut(key).map_or(0, |q| {
            Self::prune(q, window, now);
            q.len()
        })
    }

    pub fn record(&self, key: &str) {
        let mut map = self.hits.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(key.to_string()).or_default().push_back(Instant::now());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_after_max() {
        let l = Limiter::default();
        let w = Duration::from_secs(60);
        assert!(l.allow("k", 2, w));
        assert!(l.allow("k", 2, w));
        assert!(!l.allow("k", 2, w));
        assert!(l.allow("other", 2, w));
    }
}
