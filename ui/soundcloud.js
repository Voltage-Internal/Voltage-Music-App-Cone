'use strict';
// SoundCloud links play through SoundCloud's official embed player, in a hidden iframe. While one
// plays, the player controls (toggle, next, seek, volume, playback state) go to the iframe instead
// of the Rust audio engine, so the player bar and Now Playing work unchanged.
// Messages follow the Widget API's postMessage protocol; SoundCloud's own api.js is not loaded,
// so none of its code runs in this window.

const SC_ORIGIN = 'https://w.soundcloud.com';
const SC_EVENTS = ['ready', 'play', 'pause', 'finish', 'playProgress', 'error'];
const sc = { on: false, frame: null, hello: 0, playing: false, loading: false, pos: 0, dur: 0, key: null, error: null, volume: 80 };

/** The widget's level (0-100) for a slider position, on the same curve as gain() in audio.rs. */
const scLevel = (v) => (v > 0 ? Math.max(1, Math.round(50 * (v / 100) ** 3)) : 0);

const isSoundCloudLink = (text) => /^\s*https?:\/\/(www\.|m\.|on\.)?soundcloud\.com\/\S+/i.test(text);

function scPost(method, value) {
  sc.frame?.contentWindow?.postMessage(JSON.stringify(value === undefined ? { method } : { method, value }), SC_ORIGIN);
}

/** Registers the playing sound as a track, so the player bar, lyrics lookup and recents can show it. */
function scTrack(s) {
  return register({
    key: `sc:${s.permalink_url || s.url}`, kind: 'sc', id: s.permalink_url || s.url,
    title: s.title, artist: s.user?.username ?? s.artist ?? '', cover: (s.artwork_url || s.cover || '').replace('-large.', '-t500x500.') || null,
    seed: s.permalink_url || s.url, duration_ms: s.duration || 0,
  });
}

window.addEventListener('message', (e) => {
  if (e.origin !== SC_ORIGIN || !sc.frame || e.source !== sc.frame.contentWindow) return;
  let m;
  try { m = JSON.parse(e.data); } catch { return; }
  switch (m.method) {
    case 'ready':
      clearInterval(sc.hello);
      SC_EVENTS.slice(1).forEach((ev) => scPost('addEventListener', ev));
      scPost('setVolume', scLevel(sc.volume));
      scPost('play');
      break;
    case 'play':
      sc.playing = true;
      sc.loading = false;
      scPost('getCurrentSound');
      break;
    case 'pause':
    case 'finish':
      sc.playing = false;
      break;
    case 'playProgress':
      sc.pos = m.value?.currentPosition || 0;
      if (m.value?.relativePosition > 0) sc.dur = Math.round(sc.pos / m.value.relativePosition);
      break;
    case 'getCurrentSound':
      if (m.value) {
        const t = scTrack(m.value);
        sc.key = t.key;
        sc.dur = m.value.duration || sc.dur;
        S.queue = [t];
        // The bar shows what the link lookup knew; refresh it with the sound's own details and art.
        if (S.current?.key === t.key) { S.current = t; onTrackChange(); }
      }
      break;
    case 'error':
      sc.error = 'SoundCloud couldn\'t play this. It may be private or blocked where you are.';
      sc.loading = false;
      break;
  }
});

/** Plays a SoundCloud track or set link. */
async function playSoundCloud(link) {
  TAURI.core.invoke('stop').catch(() => {});
  stopListeningAlong(true);
  scStop();
  sc.on = true;
  sc.loading = true;
  sc.error = null;
  sc.pos = sc.dur = 0;
  sc.volume = load('volume', 80);
  const t = scTrack({ url: link.url, title: link.title, artist: link.artist, cover: link.cover });
  sc.key = t.key;
  S.queue = [t];
  S.queueKey = '';
  wave.on = false;
  const f = document.createElement('iframe');
  f.className = 'sc-frame';
  f.title = 'SoundCloud player';
  f.allow = 'autoplay';
  f.setAttribute('aria-hidden', 'true');
  f.tabIndex = -1;
  f.src = `${SC_ORIGIN}/player/?url=${encodeURIComponent(link.url)}&auto_play=true&visual=false&show_artwork=false&sharing=false&buying=false&download=false`;
  // The player reports events, 'ready' included, only once asked, and its scripts start listening
  // a moment after the frame loads, so keep asking for 'ready' until it answers.
  f.addEventListener('load', () => {
    let tries = 0;
    sc.hello = setInterval(() => {
      if (++tries > 40) { clearInterval(sc.hello); sc.error = "SoundCloud's player didn't start."; sc.loading = false; return; }
      scPost('addEventListener', 'ready');
    }, 300);
  });
  document.body.append(f);
  sc.frame = f;
}

function scStop() {
  clearInterval(sc.hello);
  sc.frame?.remove();
  sc.frame = null;
  sc.on = false;
  sc.playing = false;
}

/** Answers the player commands app.js sends while SoundCloud plays. Returns undefined for commands it doesn't handle. */
function scInvoke(cmd, args) {
  switch (cmd) {
    case 'toggle': scPost('toggle'); return Promise.resolve();
    case 'next': scPost('next'); return Promise.resolve();
    case 'prev': sc.pos > 3000 ? scPost('seekTo', 0) : scPost('prev'); return Promise.resolve();
    case 'seek': scPost('seekTo', args.ms); sc.pos = args.ms; return Promise.resolve();
    case 'set_volume':
      sc.volume = Math.round(args.volume * 100);
      scPost('setVolume', scLevel(sc.volume));
      return TAURI.core.invoke(cmd, args);
    case 'stop': scStop(); return TAURI.core.invoke(cmd, args);
    case 'set_repeat': return Promise.resolve();
    case 'playback_state':
      return Promise.resolve({
        playing: sc.playing, loading: sc.loading, index: 0, current_key: sc.key, queue_len: 1,
        position_ms: sc.pos, duration_ms: sc.dur || null, volume: sc.volume / 100, repeat: 'off', error: sc.error,
      });
    case 'play_queue':
    case 'enqueue':
      // Anything from YouTube or your files ends the SoundCloud session first.
      scStop();
      return TAURI.core.invoke(cmd, args);
    default:
      return undefined;
  }
}

/** The search result for a pasted SoundCloud link. */
function soundCloudResult(link) {
  const t = scTrack({ url: link.url, title: link.title, artist: link.artist, cover: link.cover });
  return section(link.set ? 'SoundCloud playlist' : 'SoundCloud', h('div', { class: 'row-scroll' }, cardWrap({
    onopen: () => playSoundCloud(link),
    art: coverEl(t.cover, t.seed),
    title: link.title,
    sub: link.artist,
    onplay: () => playSoundCloud(link),
  })));
}
