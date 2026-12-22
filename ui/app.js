'use strict';
// Voltage Player UI. Talks to the Rust core through Tauri commands.
//
// Music comes from two places: YouTube Music (the online catalogue) and the user's own files.
// Both are turned into one track shape so every list, queue and player view treats them alike:
//   { key, kind: 'yt' | 'local' | 'sc', id, title, artist, artistRef, album, albumRef, cover, seed, duration_ms }
// Albums and artists are addressed by refs like 'yt:<browse id>' or 'local:<album id>'.

const TAURI = window.__TAURI__;
// While a SoundCloud link plays, soundcloud.js answers the player commands instead of the Rust engine.
const invoke = (cmd, args) => (sc.on && scInvoke(cmd, args)) || TAURI.core.invoke(cmd, args);
const appWindow = TAURI.window?.getCurrentWindow?.();
/** Local cover art is served by the Rust side, addressed by album id (never by file path). */
const artUrl = (albumId) => TAURI.core.convertFileSrc(albumId, 'voltage');

// ---------------------------------------------------------------------------
// Icons (trusted, static markup)
// ---------------------------------------------------------------------------
const svg = (body, size = 20, fill = false) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fill ? 'currentColor' : 'none'}" stroke="${fill ? 'none' : 'currentColor'}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const playPath = '<path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z"/>';
const pausePath = '<rect x="6" y="4" width="4.5" height="16" rx="1.2"/><rect x="13.5" y="4" width="4.5" height="16" rx="1.2"/>';
const heartPath = '<path d="M12 20.5s-7.5-4.6-9.6-9C.9 8 3 4 6.9 4c2.1 0 3.6 1.1 5.1 3 1.5-1.9 3-3 5.1-3C21 4 23.1 8 21.6 11.5c-2.1 4.4-9.6 9-9.6 9z"/>';

const I = {
  home: svg('<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  searchSm: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', 16),
  library: svg('<rect x="3" y="4" width="4" height="16" rx="1"/><rect x="9.5" y="4" width="4" height="16" rx="1"/><path d="m15 5.2 3.8-1 3 15-3.8 1z"/>'),
  settings: svg('<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>'),
  play: svg(playPath, 18, true),
  playBig: svg(playPath, 26, true),
  playSm: svg(playPath, 16, true),
  pause: svg(pausePath, 18, true),
  pauseBig: svg(pausePath, 26, true),
  spin: '<span class="spinner" aria-hidden="true"></span>',
  spinBig: '<span class="spinner big" aria-hidden="true"></span>',
  prev: svg('<path d="M18 5v14a1 1 0 0 1-1.5.86L7 13.7V19a1 1 0 0 1-2 0V5a1 1 0 0 1 2 0v5.3l9.5-6.16A1 1 0 0 1 18 5z"/>', 20, true),
  next: svg('<path d="M6 5v14a1 1 0 0 0 1.5.86L17 13.7V19a1 1 0 0 0 2 0V5a1 1 0 0 0-2 0v5.3L7.5 4.14A1 1 0 0 0 6 5z"/>', 20, true),
  shuffle: svg('<path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>', 18),
  repeat: svg('<path d="m17 2 4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="m7 22-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/>', 18),
  repeatOne: svg('<path d="m17 2 4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="m7 22-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/><path d="M11 10h1v4" stroke-width="1.8"/>', 18),
  queue: svg('<path d="M3 6h13M3 12h13M3 18h8"/><path d="M16 15v6l5-3z" fill="currentColor"/>', 18),
  expand: svg('<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>', 18),
  heart: svg(heartPath, 18),
  heartFill: svg(heartPath, 18, true),
  heartBig: svg(heartPath, 64, true),
  vol: svg('<path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>', 18),
  volLow: svg('<path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/>', 18),
  mute: svg('<path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/><path d="m16 9 6 6M22 9l-6 6"/>', 18),
  chevronDown: svg('<path d="m6 9 6 6 6-6"/>', 20),
  ban: svg('<circle cx="12" cy="12" r="9"/><path d="m5.7 5.7 12.6 12.6"/>', 18),
  close: svg('<path d="M6 6l12 12M18 6 6 18"/>', 18),
  grid: svg('<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>', 17),
  list: svg('<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>', 17),
  plus: svg('<path d="M12 5v14M5 12h14"/>', 18),
  more: svg('<circle cx="12" cy="5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="19" r="1.6"/>', 18, true),
  note: svg('<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>', 48),
  album: svg('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/>', 16),
  user: svg('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>', 16),
  users: svg('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.2a6.5 6.5 0 0 1 3.5 5.8"/>'),
  musicSm: svg('<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>', 16),
  warn: svg('<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01"/>', 18),
  wcMin: svg('<path d="M6 12h12"/>', 14),
  wcMax: svg('<rect x="6" y="6" width="12" height="12" rx="2"/>', 14),
  wcClose: svg('<path d="M7 7l10 10M17 7 7 17"/>', 14),
};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);

/** Element builder. Strings become text nodes; only the `html` prop takes markup (icons). */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

function load(key, fallback) {
  try { const v = localStorage.getItem('vp.' + key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
}
function save(key, value) {
  try { localStorage.setItem('vp.' + key, JSON.stringify(value)); } catch {}
}

function fmt(ms) {
  if (!ms || ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`;
}
function fmtLong(ms) {
  const m = Math.round(ms / 60000);
  if (m >= 60) return `${Math.floor(m / 60)} hr ${m % 60} min`;
  const s = Math.floor((ms % 60000) / 1000);
  return m ? `${Math.floor(ms / 60000)} min ${s} sec` : `${s} sec`;
}
function fmtCount(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1).replace(/\.0$/, '')}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1).replace(/\.0$/, '')}K`;
  return String(n);
}
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function hue(id = 'x') {
  let x = 7;
  for (const c of String(id)) x = (x * 31 + c.charCodeAt(0)) >>> 0;
  return x % 360;
}
const placeholderBg = (seed) =>
  `linear-gradient(135deg, hsl(${hue(seed)} 55% 38%), hsl(${(hue(seed) + 45) % 360} 60% 16%))`;

function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

function splitRef(ref) {
  const i = ref.indexOf(':');
  return { kind: ref.slice(0, i), id: ref.slice(i + 1) };
}

let toastTimer;
function toast(msg, error = false) {
  const el = $('toast');
  // One sentence reads as a label, so it drops its full stop; two or more keep them.
  el.textContent = msg.replace(/^([^.]*)\.$/, '$1');
  el.classList.toggle('error', error);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, error ? 5000 : 2200);
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const S = {
  // Local library
  lib: { tracks: [], albums: [] },
  localAlbums: new Map(),
  localArtists: new Map(),
  localArtistList: [],
  folder: load('folder', ''),
  scanning: false,

  // Every track seen in this session, by key, so the engine's current key can be resolved.
  tracks: new Map(),

  view: { name: 'home', arg: null },
  history: [],
  libFilter: load('libFilter', 'all'),
  libLayout: load('libLayout', 'grid'),
  libQuery: '',
  search: { q: '', seq: 0, loading: false, data: null, error: null },

  queue: [],
  pb: { playing: false, loading: false, index: null, current_key: null, position_ms: 0, duration_ms: null, volume: 0.8, repeat: 'off', error: null, queue_len: 0 },
  pbAt: performance.now(),
  current: null,
  lastError: null,
  seekDrag: false,

  liked: new Map(load('likedTracks', []).map((t) => [t.key, t])),
  // 'recentAlbums' held albums only, so a song showed as its album; it's left behind on purpose.
  recent: load('recentPlays', []),
  shuffle: load('shuffle', false),
  repeat: load('repeat', 'off'),
  volume: load('volume', 80),
  volumeBeforeMute: null,

  lyrics: null,
  activeLyric: -1,
  npOpen: false,
  queueOpen: false,
  queueKey: '',

  // Online
  ytOk: null,
  ytMsg: '',
  home: null,
  homeErr: null,
  cache: new Map(),
};

// ---------------------------------------------------------------------------
// Data model: turning local and online records into one shape
// ---------------------------------------------------------------------------
function register(t) {
  S.tracks.set(t.key, t);
  return t;
}

function trackFromLocal(lt) {
  const a = S.localAlbums.get(lt.album_id);
  return register({
    key: lt.path, kind: 'local', id: lt.path,
    title: lt.title, artist: lt.artist, artistRef: `local:${lt.artist.toLowerCase()}`,
    album: lt.album, albumRef: `local:${lt.album_id}`,
    cover: a?.has_art ? artUrl(lt.album_id) : null, seed: lt.album_id,
    duration_ms: lt.duration_ms, track_no: lt.track_no,
  });
}

function trackFromYt(t) {
  return register({
    key: `yt:${t.id}`, kind: 'yt', id: t.id,
    title: t.title, artist: t.artist, artistRef: t.artist_id ? `yt:${t.artist_id}` : null,
    album: t.album, albumRef: t.album_id ? `yt:${t.album_id}` : null,
    cover: t.cover, seed: t.album_id || t.id, duration_ms: t.duration_ms, video: t.video,
  });
}

function albumFromYt(a) {
  return {
    ref: `yt:${a.id}`, title: a.title, artist: a.artist, artistRef: a.artist_id ? `yt:${a.artist_id}` : null,
    year: a.year, cover: a.cover, kind: a.kind, seed: a.id,
  };
}

function albumFromLocal(a) {
  return {
    ref: `local:${a.id}`, title: a.title, artist: a.artist, artistRef: `local:${a.artist.toLowerCase()}`,
    year: a.year, cover: a.has_art ? artUrl(a.id) : null, kind: 'album', seed: a.id,
  };
}

function artistFromYt(a) {
  return { ref: `yt:${a.id}`, name: a.name, cover: a.avatar, seed: a.id, sub: a.subscribers ? `${fmtCount(a.subscribers)} subscribers` : 'Artist' };
}

function artistFromLocal(ar) {
  const withArt = ar.albumIds.find((id) => S.localAlbums.get(id)?.has_art);
  return { ref: `local:${ar.key}`, name: ar.name, cover: withArt ? artUrl(withArt) : null, seed: ar.key, sub: ar.albumIds.length ? plural(ar.albumIds.length, 'album') : plural(ar.trackIds.length, 'song') };
}

function indexLibrary(lib) {
  S.lib = lib;
  S.localAlbums = new Map(lib.albums.map((a) => [a.id, a]));
  const artists = new Map();
  const get = (name) => {
    const key = name.toLowerCase();
    if (!artists.has(key)) artists.set(key, { key, name, albumIds: [], trackIds: [] });
    return artists.get(key);
  };
  for (const a of lib.albums) get(a.artist).albumIds.push(a.id);
  for (const t of lib.tracks) get(t.artist).trackIds.push(t.id);
  S.localArtists = artists;
  S.localArtistList = [...artists.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const t of lib.tracks) trackFromLocal(t);

  // One-time migration from the old liked list, which stored file paths only.
  const old = load('liked', null);
  if (Array.isArray(old)) {
    for (const p of old) {
      const t = S.tracks.get(p);
      if (t && !S.liked.has(p)) S.liked.set(p, t);
    }
    save('likedTracks', [...S.liked.values()]);
    try { localStorage.removeItem('vp.liked'); } catch {}
  }
}

const localTrack = (id) => S.tracks.get(S.lib.tracks[id]?.path);
const localTracksOf = (ids) => ids.map(localTrack).filter(Boolean);

// ---------------------------------------------------------------------------
// Covers and ambient background
// ---------------------------------------------------------------------------
function coverEl(url, seed, cls = '') {
  const el = h('div', { class: `cover ${cls}` });
  const placeholder = () => {
    el.classList.add('placeholder');
    el.style.background = placeholderBg(seed || 'none');
    el.innerHTML = I.note;
  };
  if (url) {
    const img = h('img', { src: url, alt: '', loading: 'lazy', draggable: 'false', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => { img.remove(); placeholder(); });
    // Fade in once decoded, instead of popping in line by line.
    if (img.complete && img.naturalWidth) img.classList.add('loaded');
    else img.addEventListener('load', () => img.classList.add('loaded'), { once: true });
    el.append(img);
  } else {
    placeholder();
  }
  return el;
}

const likedCover = (cls = '') => h('div', { class: `cover liked ${cls}`, html: I.heartBig });

function setAmbient(url, seed) {
  const el = $('ambient-img');
  if (url) el.style.backgroundImage = `url("${url.replace(/"/g, '%22')}")`;
  else if (seed) el.style.backgroundImage = placeholderBg(seed);
  else el.style.backgroundImage = '';
}

function ambientForView() {
  const { name, arg } = S.view;
  if ((name === 'album' || name === 'artist') && arg) {
    const d = S.cache.get(`${name}:${arg}`);
    if (d?.ambient) return setAmbient(d.ambient, arg);
    if (arg.startsWith('local:')) {
      const id = splitRef(arg).id;
      if (name === 'album') { const a = S.localAlbums.get(id); return setAmbient(a?.has_art ? artUrl(id) : null, id); }
      const ar = S.localArtists.get(id);
      const withArt = ar?.albumIds.find((x) => S.localAlbums.get(x)?.has_art);
      return setAmbient(withArt ? artUrl(withArt) : null, id);
    }
    return; // online detail sets its own ambient once loaded
  }
  setAmbient(S.current?.cover, S.current?.seed);
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------
function go(name, arg = null, { push = true } = {}) {
  if (!name) return;
  if (push && (S.view.name !== name || S.view.arg !== arg)) S.history.push(S.view);
  if (S.history.length > 50) S.history.shift();
  S.view = { name, arg };
  closeMenu();
  render();
  $('view').scrollTop = 0;
  const v = $('view');
  v.classList.remove('view-enter');
  void v.offsetWidth; // restart the animation
  v.classList.add('view-enter');
}

function back() {
  const prev = S.history.pop();
  if (prev) go(prev.name, prev.arg, { push: false });
}

function render() {
  const v = S.view.name;
  const section = ['album', 'artist'].includes(v) ? (S.view.arg?.startsWith('local:') ? 'library' : 'search') : v === 'liked' ? 'library' : v;
  for (const b of document.querySelectorAll('.rail-btn')) b.classList.toggle('active', b.dataset.view === section);
  renderSidebar();
  $('rail-account')?.classList.toggle('active', v === 'profile' && S.view.arg === S.account?.me?.username);
  const views = { home: viewHome, search: viewSearch, library: viewLibrary, album: viewAlbum, artist: viewArtist, liked: viewLiked, playlist: viewPlaylist, settings: viewSettings, friends: viewFriends, profile: viewProfile };
  $('view').replaceChildren(...[].concat((views[v] || viewHome)()).filter(Boolean));
  ambientForView();
  highlightRows();
}

/** Renders a placeholder now, then the real view when `loader` resolves (if still on that view). */
function asyncView(cacheKey, loader, build) {
  const cached = S.cache.get(cacheKey);
  if (cached) return build(cached);
  const viewAtStart = S.view;
  loader()
    .then((data) => {
      S.cache.set(cacheKey, data);
      if (S.view !== viewAtStart) return;
      $('view').replaceChildren(...[].concat(build(data)).filter(Boolean));
      ambientForView();
      highlightRows();
    })
    .catch((e) => {
      if (S.view !== viewAtStart) return;
      $('view').replaceChildren(errorBlock(String(e), () => render()));
    });
  return loadingBlock();
}

const loadingBlock = (text = 'Loading…') => h('div', { class: 'loading-block' }, h('span', { html: I.spinBig }), h('div', { text }));
const errorBlock = (msg, retry) => h('div', { class: 'empty' },
  h('h2', { text: 'Couldn\'t load this' }), h('div', { text: msg }),
  retry ? h('button', { class: 'btn accent', style: 'margin-top:16px', onclick: retry }, 'Try again') : null);

// ---------------------------------------------------------------------------
// Shared building blocks
// ---------------------------------------------------------------------------
function cardWrap({ onopen, art, title, sub, onplay, cls = '' }) {
  return h('div', { class: `card ${cls}`, tabindex: '0', onclick: onopen, onkeydown: (e) => { if (e.key === 'Enter') onopen(); } },
    h('div', { class: 'card-art' }, art,
      onplay ? h('button', { class: 'card-play', html: I.play, 'aria-label': `Play ${title}`, onclick: (e) => { e.stopPropagation(); onplay(); } }) : null),
    h('div', { class: 'card-title', text: title }),
    h('div', { class: 'card-sub', text: sub }));
}

function albumCard(a) {
  const sub = [a.year, a.kind && a.kind !== 'album' ? cap(a.kind) : null, a.artist].filter(Boolean).join(' · ');
  return cardWrap({ onopen: () => go('album', a.ref), art: coverEl(a.cover, a.seed), title: a.title, sub, onplay: () => playAlbumRef(a.ref) });
}

function artistCard(ar) {
  return cardWrap({ cls: 'artist', onopen: () => go('artist', ar.ref), art: coverEl(ar.cover, ar.seed), title: ar.name, sub: ar.sub });
}

function songCard(t, list, i) {
  return cardWrap({ onopen: () => playTracks(list, i), art: coverEl(t.cover, t.seed), title: t.title, sub: t.artist, onplay: () => playTracks(list, i) });
}

function likedCard() {
  const n = S.liked.size;
  return cardWrap({ onopen: () => go('liked'), art: likedCover(), title: 'Liked Songs', sub: plural(n, 'song'), onplay: n ? () => playTracks(likedTracks(), 0) : null });
}

function goArtistOf(t) {
  if (t.artistRef) go('artist', t.artistRef);
  else { S.search = { ...S.search, q: t.artist, data: null, error: null }; go('search'); runSearch(t.artist); }
}

/**
 * A track list. `tracks` is the list in display order; double-clicking plays it from that row.
 * opts: { cover, album, artist, numbering: 'index' | 'trackno' }
 */
function trackList(tracks, opts = {}) {
  const { cover = true, album = false, artist = true, numbering = 'index', cols = false } = opts;
  const wrap = h('div', { class: `tracks${album ? ' with-album' : ''}${cols ? ' cols' : ''}` });
  if (!cols && tracks.length) {
    wrap.append(h('div', { class: 'track-head', 'aria-hidden': 'true' },
      h('span', { text: '#' }), h('span', { text: 'Title' }), album ? h('span', { text: 'Album' }) : null, h('span'), h('span', { text: 'Time' }), h('span')));
  }
  tracks.forEach((t, i) => {
    const liked = S.liked.has(t.key);
    const num = numbering === 'trackno' ? (t.track_no ?? i + 1) : i + 1;
    const row = h('div', {
      class: 'track', dataset: { key: t.key }, tabindex: '-1',
      ondblclick: () => playTracks(tracks, i),
      onclick: () => selectRow(row),
      oncontextmenu: (e) => { e.preventDefault(); trackMenu(t, e.clientX, e.clientY); },
      onmouseenter: () => hoverPrefetch(t),
      onmouseleave: () => clearTimeout(hoverTimer),
    },
      h('div', { class: 'track-num' },
        h('span', { class: 'n', text: num }),
        h('button', { class: 'play-ico', html: I.playSm, 'aria-label': `Play ${t.title}`, onclick: (e) => { e.stopPropagation(); playTracks(tracks, i); } }),
        h('div', { class: 'eq' }, h('i'), h('i'), h('i'))),
      h('div', { class: 'track-main' },
        cover ? coverEl(t.cover, t.seed) : null,
        h('div', { class: 'track-text' },
          h('div', { class: 'track-title', text: t.title }),
          artist ? h('div', { class: 'track-artist' }, h('button', { class: 'link', text: t.artist, onclick: (e) => { e.stopPropagation(); goArtistOf(t); } })) : null)),
      album ? h('div', { class: 'track-album' }, t.album && t.albumRef
        ? h('button', { class: 'link', text: t.album, onclick: (e) => { e.stopPropagation(); go('album', t.albumRef); } })
        : (t.album || '')) : null,
      h('button', { class: `icon-btn like${liked ? ' on' : ''}`, html: liked ? I.heartFill : I.heart, 'aria-label': liked ? 'Unlike' : 'Like', onclick: (e) => { e.stopPropagation(); toggleLike(t); } }),
      h('div', { class: 'track-dur', text: t.duration_ms ? fmt(t.duration_ms) : '' }),
      h('button', { class: 'icon-btn more-btn', html: I.more, 'aria-label': 'More', onclick: (e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); trackMenu(t, r.left - 150, r.bottom + 4); } }));
    wrap.append(row);
  });
  return wrap;
}

/**
 * Resting the pointer on an online song for a moment starts its stream lookup, so a click a
 * second later plays almost at once. The Rust side only does this when the request budget has
 * room, so sweeping across a list can't use up the rate limit.
 */
let hoverTimer;
const hoverPrefetched = new Set();
function hoverPrefetch(t) {
  clearTimeout(hoverTimer);
  if (t.kind !== 'yt' || hoverPrefetched.has(t.id) || S.ytOk === false) return;
  hoverTimer = setTimeout(() => {
    hoverPrefetched.add(t.id);
    invoke('yt_prefetch', { id: t.id }).catch(() => {});
  }, 450);
}

function selectRow(row) {
  document.querySelectorAll('.track.selected').forEach((r) => r.classList.remove('selected'));
  row.classList.add('selected');
}

function highlightRows() {
  const key = S.current?.key;
  for (const row of document.querySelectorAll('.track[data-key]')) row.classList.toggle('playing', row.dataset.key === key);
}

function searchBox(placeholder, value, oninput, { autofocus = false } = {}) {
  const input = h('input', { type: 'search', placeholder, value, spellcheck: 'false', autocomplete: 'off', oninput });
  if (autofocus) setTimeout(() => input.focus(), 0);
  return h('div', { class: 'search-wrap' }, h('span', { html: I.searchSm }), input);
}

function detailHead({ cover, kicker, title, sub, pills, round = false }) {
  return h('div', { class: `detail-head${round ? ' round' : ''}` },
    cover,
    h('div', { class: 'detail-text' },
      h('div', { class: 'detail-kicker', text: kicker }),
      h('div', { class: 'detail-title', text: title }),
      sub ? h('div', { class: 'detail-sub' }, sub) : null,
      pills?.length ? h('div', { class: 'pills' }, pills.map((p) => h('span', { class: 'pill', html: p.icon || '' }, p.text))) : null));
}

function playActions(tracks, { addToQueue = true } = {}) {
  return h('div', { class: 'actions' },
    h('button', { class: 'btn primary', onclick: () => playTracks(tracks, 0) }, h('span', { html: I.playSm }), 'Play'),
    h('button', { class: 'btn square', html: I.shuffle, 'aria-label': 'Shuffle play', onclick: () => playTracks(tracks, Math.floor(Math.random() * tracks.length), { shuffle: true }) }),
    addToQueue ? h('button', { class: 'btn', onclick: () => enqueue(tracks) }, h('span', { html: I.plus }), 'Add to queue') : null);
}

function section(title, content, more) {
  return [h('div', { class: 'section-title' }, h('h2', { text: title }), more ? h('button', { class: 'more', text: more.label, onclick: more.run }) : null), content];
}

function banner(msg) {
  return h('div', { class: 'banner' }, h('span', { html: I.warn }), h('div', { text: msg }));
}

const likedTracks = () => [...S.liked.values()].reverse().map((t) => S.tracks.get(t.key) || register(t));

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------
// From the PC's own clock, so it follows the user's timezone.
function greeting() {
  const hr = new Date().getHours();
  return hr < 5 ? 'Good night' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
}
// Keeps the greeting right when the app stays open across an hour boundary.
setInterval(() => { const el = $('home-greeting'); if (el) el.textContent = greeting(); }, 60_000);

function viewHome() {
  const top = S.home ? S.home.top_tracks.map(trackFromYt) : [];
  const out = [h('h1', { class: 'page-title', id: 'home-greeting', text: greeting() }), waveHero()];
  if (S.ytOk === false) out.push(banner(S.ytMsg));

  const recent = S.recent.slice(0, 8);
  if (recent.length) out.push(...section('Jump back in', h('div', { class: 'tiles' }, recent.map(recentCard))));

  if (S.home) {
    const trending = S.home.trending.map(trackFromYt);
    if (top.length) out.push(...section('Top songs', trackList(top.slice(0, 12), { cols: true }), top.length > 12 ? { label: 'Play all', run: () => playTracks(top, 0) } : null));
    if (S.home.new_albums.length) out.push(...section('New releases', h('div', { class: 'row-scroll' }, S.home.new_albums.map((a) => albumCard(albumFromYt(a))))));
    if (trending.length) out.push(...section('Trending', h('div', { class: 'row-scroll' }, trending.map((t, i) => songCard(t, trending, i)))));
    if (S.home.artists.length) out.push(...section('Popular artists', h('div', { class: 'row-scroll' }, S.home.artists.map((a) => artistCard(artistFromYt(a))))));
  } else if (S.homeErr) {
    out.push(errorBlock(S.homeErr, () => { S.homeErr = null; loadHome(); render(); }));
  } else {
    out.push(loadingBlock('Loading YouTube Music…'));
  }

  if (S.lib.albums.length) {
    out.push(...section('Your files', h('div', { class: 'grid' }, S.lib.albums.slice(0, 11).map((a) => albumCard(albumFromLocal(a)))),
      { label: 'Show all', run: () => { S.libFilter = 'albums'; save('libFilter', 'albums'); go('library'); } }));
  }
  return out;
}

const runSearch = debounce(async (q) => {
  const seq = ++S.search.seq;
  if (!q.trim()) { S.search = { ...S.search, loading: false, data: null, error: null }; fillSearch(); return; }
  S.search.loading = true;
  fillSearch();
  try {
    const data = isSoundCloudLink(q)
      ? { sc: await invoke('sc_lookup', { url: q.trim() }), tracks: [], artists: [], albums: [] }
      : await invoke('yt_search', { query: q });
    if (seq !== S.search.seq) return; // a newer search has started
    S.search = { ...S.search, loading: false, data, error: null };
  } catch (e) {
    if (seq !== S.search.seq) return;
    S.search = { ...S.search, loading: false, data: null, error: String(e) };
  }
  fillSearch();
}, 400);

function fillSearch() {
  const box = $('search-results');
  if (!box || S.view.name !== 'search') return;
  const q = S.search.q.trim();
  if (!q) { box.replaceChildren(h('div', { class: 'empty', text: 'Search the whole YouTube Music catalogue, or paste a SoundCloud link to play it' })); return; }

  const out = [];
  const ql = q.toLowerCase();
  const localSongs = S.lib.tracks.filter((t) => `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(ql)).slice(0, 6).map((t) => localTrack(t.id)).filter(Boolean);

  const d = S.search.data;
  if (d) {
    if (d.sc) out.push(...soundCloudResult(d.sc));
    const songs = d.tracks.map(trackFromYt);
    if (songs.length) out.push(...section('Songs', trackList(songs.slice(0, 10), { album: true })));
    if (d.artists.length) out.push(...section('Artists', h('div', { class: 'row-scroll' }, d.artists.map((a) => artistCard(artistFromYt(a))))));
    if (d.albums.length) out.push(...section('Albums', h('div', { class: 'row-scroll' }, d.albums.map((a) => albumCard(albumFromYt(a))))));
    if (songs.length > 10) out.push(...section('More songs', trackList(songs.slice(10), { album: true })));
  } else if (S.search.loading) {
    out.push(loadingBlock('Searching…'));
  } else if (S.search.error) {
    out.push(errorBlock(S.search.error, () => runSearch(S.search.q)));
  }
  if (localSongs.length) out.push(...section('In your files', trackList(localSongs, { album: true })));
  if (!out.length) out.push(h('div', { class: 'empty', text: `Nothing found for “${q}”` }));
  box.replaceChildren(...out);
  highlightRows();
}

function viewSearch() {
  const box = searchBox('Search, or paste a SoundCloud link', S.search.q, (e) => { S.search.q = e.target.value; runSearch(S.search.q); }, { autofocus: true });
  const results = h('div', { id: 'search-results' });
  setTimeout(fillSearch, 0);
  return [h('div', { class: 'page-title', text: 'Search' }), h('div', { class: 'search-hero' }, box), results];
}

function viewLibrary() {
  const q = S.libQuery.trim().toLowerCase();
  const body = h('div');
  const matches = (...f) => f.join(' ').toLowerCase().includes(q);
  const hasFiles = S.lib.tracks.length > 0;

  const fill = () => {
    const f = S.libFilter;
    let content;
    if (f === 'songs') {
      const list = S.lib.tracks.filter((t) => !q || matches(t.title, t.artist, t.album)).map((t) => localTrack(t.id)).filter(Boolean);
      content = list.length ? trackList(list, { album: true }) : h('div', { class: 'empty', text: hasFiles ? 'No songs match' : 'No music files yet' });
    } else if (f === 'artists') {
      const list = S.localArtistList.filter((a) => a.albumIds.length && (!q || matches(a.name)));
      content = list.length ? h('div', { class: 'grid' }, list.map((a) => artistCard(artistFromLocal(a)))) : h('div', { class: 'empty', text: hasFiles ? 'No artists match' : 'No music files yet' });
    } else {
      const albums = S.lib.albums.filter((a) => !q || matches(a.title, a.artist)).map(albumFromLocal);
      const showLiked = (f === 'all' || f === 'playlists') && (!q || 'liked songs'.includes(q));
      const lists = f === 'albums' ? [] : playlists().filter((p) => !q || matches(p.name));
      const shownAlbums = f === 'playlists' ? [] : albums;
      content = h('div', { class: 'grid' }, [showLiked ? likedCard() : null, ...lists.map(playlistCard), ...shownAlbums.map(albumCard)]);
      if (!shownAlbums.length && !lists.length && !showLiked) content = h('div', { class: 'empty', text: 'Nothing matches' });
    }
    body.replaceChildren(content);
    if (!hasFiles && f !== 'songs') {
      body.append(h('div', { class: 'hint' }, 'Want your own music files here too? ', h('button', { class: 'link accent-link', text: 'Add a music folder', onclick: () => go('settings') })));
    }
    highlightRows();
  };

  const chip = (key, label) => h('button', { class: `chip${S.libFilter === key ? ' active' : ''}`, text: label, onclick: () => { S.libFilter = key; save('libFilter', key); render(); } });
  const toolbar = h('div', { class: 'toolbar' },
    chip('all', 'All'), chip('playlists', 'Playlists'), chip('albums', 'Albums'), chip('artists', 'Artists'), chip('songs', 'Songs'),
    h('div', { class: 'spacer' }),
    h('button', { class: 'btn', onclick: openNewPlaylist }, h('span', { html: I.plus }), 'New playlist'),
    h('button', { class: 'btn', onclick: openImport }, 'Import playlist'),
    searchBox('Search your library', S.libQuery, (e) => { S.libQuery = e.target.value; fill(); }));

  fill();
  return [h('div', { class: 'page-title', text: 'Library' }), toolbar, body];
}

function viewAlbum() {
  const ref = S.view.arg;
  const { kind, id } = splitRef(ref);
  if (kind === 'local') {
    const a = S.localAlbums.get(id);
    if (!a) return h('div', { class: 'empty', text: 'Album not found. Try rescanning your library.' });
    return albumPage(albumFromLocal(a), localTracksOf(a.track_ids), a.duration_ms, { trackno: true });
  }
  return asyncView(`album:${ref}`, async () => {
    const d = await invoke('yt_album', { id });
    return { ...d, ambient: d.album.cover };
  }, (d) => albumPage(albumFromYt(d.album), d.tracks.map(trackFromYt), d.duration_ms, { trackno: false }));
}

function albumPage(a, tracks, durationMs, { trackno }) {
  setAmbient(a.cover, a.seed);
  const multipleArtists = tracks.some((t) => t.artist !== a.artist);
  let filterQ = '';
  const listWrap = h('div');
  const fill = () => {
    const shown = filterQ ? tracks.filter((t) => `${t.title} ${t.artist}`.toLowerCase().includes(filterQ)) : tracks;
    listWrap.replaceChildren(trackList(shown, { cover: false, artist: multipleArtists, numbering: trackno && !filterQ ? 'trackno' : 'index' }));
    highlightRows();
  };
  fill();
  const actions = playActions(tracks);
  if (tracks.length > 8) actions.append(h('div', { style: 'flex:1' }), searchBox('Search in album', '', (e) => { filterQ = e.target.value.trim().toLowerCase(); fill(); }));
  return [
    detailHead({
      cover: coverEl(a.cover, a.seed), kicker: cap(a.kind || 'album'), title: a.title,
      sub: a.artistRef ? h('button', { class: 'link', text: a.artist, onclick: () => go('artist', a.artistRef) }) : a.artist,
      pills: [a.year ? { text: String(a.year) } : null, { icon: I.musicSm, text: `${plural(tracks.length, 'track')}${durationMs ? ` · ${fmtLong(durationMs)}` : ''}` }].filter(Boolean),
    }),
    actions,
    listWrap,
  ];
}

function viewArtist() {
  const ref = S.view.arg;
  const { kind, id } = splitRef(ref);
  if (kind === 'local') {
    const ar = S.localArtists.get(id);
    if (!ar) return h('div', { class: 'empty', text: 'Artist not found' });
    const tracks = localTracksOf(ar.trackIds.length ? ar.trackIds : ar.albumIds.flatMap((x) => S.localAlbums.get(x)?.track_ids ?? []));
    const albums = ar.albumIds.map((x) => S.localAlbums.get(x)).filter(Boolean).map(albumFromLocal);
    const a = artistFromLocal(ar);
    return [
      detailHead({ cover: coverEl(a.cover, a.seed), kicker: 'Artist · your files', title: ar.name, pills: [albums.length ? { text: plural(albums.length, 'album') } : null, { text: plural(tracks.length, 'song') }].filter(Boolean), round: true }),
      playActions(tracks),
      albums.length ? section('Albums', h('div', { class: 'grid' }, albums.map(albumCard))) : null,
      ...section('Songs', trackList(tracks, { album: true, artist: false })),
    ].flat();
  }
  return asyncView(`artist:${ref}`, async () => {
    const d = await invoke('yt_artist', { id });
    return { ...d, ambient: d.banner || d.artist.avatar };
  }, (d) => {
    const a = artistFromYt(d.artist);
    const top = d.tracks.map(trackFromYt);
    const albums = d.albums.map(albumFromYt);
    setAmbient(d.banner || a.cover, a.seed);
    return [
      d.banner
        ? h('div', { class: 'artist-hero', style: `background-image:url("${d.banner.replace(/"/g, '%22')}")` },
            h('div', { class: 'artist-hero-text' },
              h('div', { class: 'detail-kicker', text: 'Artist' }),
              h('div', { class: 'detail-title', text: a.name }),
              d.artist.subscribers ? h('div', { class: 'detail-sub', text: `${fmtCount(d.artist.subscribers)} subscribers` }) : null))
        : detailHead({ cover: coverEl(a.cover, a.seed), kicker: 'Artist', title: a.name, pills: d.artist.subscribers ? [{ text: `${fmtCount(d.artist.subscribers)} subscribers` }] : [], round: true }),
      top.length ? playActions(top) : null,
      top.length ? section('Popular', trackList(top.slice(0, 10), { album: true, artist: false })) : null,
      albums.length ? section('Albums and singles', h('div', { class: 'grid' }, albums.map(albumCard))) : null,
      d.similar.length ? section('Fans also like', h('div', { class: 'row-scroll' }, d.similar.map((s) => artistCard(artistFromYt(s))))) : null,
      d.description ? section('About', h('div', { class: 'about', text: d.description })) : null,
    ].flat().filter(Boolean);
  });
}

function viewLiked() {
  const list = likedTracks();
  return [
    detailHead({ cover: likedCover(), kicker: 'Playlist', title: 'Liked Songs', pills: [{ text: plural(list.length, 'song') }] }),
    list.length ? playActions(list) : null,
    list.length ? trackList(list, { album: true })
      : h('div', { class: 'empty' }, h('h2', { text: 'No liked songs yet' }), h('div', { text: 'Click the heart on any song to save it here' })),
  ];
}

function updateRow() {
  const u = S.update;
  const status = h('span', { class: 'field-hint', text: u ? `Version ${u.version} is out` : 'Up to date' });
  const btn = h('button', { class: `btn${u ? ' accent' : ''}`, text: u ? (u.installs_itself ? 'Update now' : 'Download update') : 'Check for updates' });
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      if (!S.update) {
        status.textContent = 'Checking…';
        S.update = await invoke('update_check');
        render();
        if (!S.update) toast('You have the newest version');
        return;
      }
      status.textContent = S.update.installs_itself ? 'Downloading…' : 'Opening the download page…';
      await invoke('update_install');
    } catch (e) {
      status.textContent = String(e);
    }
    btn.disabled = false;
  });
  return h('div', { class: 'form-row', style: 'margin:8px 0 12px;justify-content:flex-start' }, btn, status);
}

// ---------------------------------------------------------------------------
// Closing: hide to the tray (the music keeps playing) or quit. Asks unless told to remember.
// ---------------------------------------------------------------------------
const closeAs = (action) => invoke(action === 'tray' ? 'hide_to_tray' : 'app_quit');

function onCloseRequested() {
  const pref = load('closeAction', 'ask');
  if (pref !== 'ask') return closeAs(pref);
  const remember = h('input', { type: 'checkbox' });
  const pick = (action) => {
    if (remember.checked) save('closeAction', action);
    closeModal();
    closeAs(action);
  };
  openModal('Close Voltage?', h('div', { class: 'form' },
    h('p', { class: 'muted', text: 'Minimise to the tray to keep the music playing, or quit Voltage.' }),
    h('div', { class: 'form-row' },
      h('button', { class: 'btn', type: 'button', text: 'Quit', onclick: () => pick('quit') }),
      h('button', { class: 'btn accent', type: 'button', text: 'Minimise to tray', onclick: () => pick('tray') })),
    h('label', { class: 'field inline' }, remember, h('span', { class: 'muted', text: "Don't ask again (you can change this in Settings)" }))));
}

function closeSettingsCard() {
  const current = load('closeAction', 'ask');
  const option = (value, label) => h('button', {
    class: 'bg-option plain', 'aria-pressed': String(current === value),
    onclick: () => { save('closeAction', value); render(); },
  }, label);
  return h('div', { class: 'settings-card' },
    h('h3', { text: 'When you close Voltage' }),
    h('p', { text: 'Keep the music playing from the tray, or quit' }),
    h('div', { class: 'bg-options' }, option('ask', 'Ask each time'), option('tray', 'Minimise to tray'), option('quit', 'Quit')));
}

function viewSettings() {
  const input = h('input', { type: 'text', value: S.folder, spellcheck: 'false', placeholder: 'C:\\Users\\you\\Music' });
  const totalMs = S.lib.tracks.reduce((n, t) => n + t.duration_ms, 0);
  return [
    h('div', { class: 'page-title', text: 'Settings' }),
    appearanceCard(),
    closeSettingsCard(),
    surgeSettingsCard(),
    h('div', { class: 'settings-card' },
      h('h3', { text: 'Streaming' }),
      S.ytOk === false
        ? h('p', { class: 'bad', text: S.ytMsg })
        : h('p', { text: S.ytOk ? 'Connected to YouTube Music. Voltage streams each song to this PC and spaces out its requests so YouTube doesn\'t rate-limit you.' : 'Checking…' })),
    h('div', { class: 'settings-card' },
      h('h3', { text: 'Your music files' }),
      h('p', { text: 'Optional. Voltage can also play music files from a folder on this PC.' }),
      h('form', { class: 'folder-form', onsubmit: (e) => { e.preventDefault(); scan(input.value); } },
        input, h('button', { class: 'btn accent', type: 'submit', disabled: S.scanning }, S.scanning ? 'Scanning…' : 'Scan')),
      S.lib.tracks.length ? h('div', { class: 'stats', style: 'margin-top:16px' },
        h('div', null, h('b', { text: S.lib.tracks.length }), 'songs'),
        h('div', null, h('b', { text: S.lib.albums.length }), 'albums'),
        h('div', null, h('b', { text: fmtLong(totalMs) }), 'of music')) : null),
    h('div', { class: 'settings-card' },
      h('h3', { text: 'Lyrics' }),
      h('p', { text: 'Voltage looks for synced lyrics on LRCLIB, then plain lyrics on YouTube Music. For your own files, you can also put an .lrc file with the same name next to the song.' })),
    S.account ? accountSettingsCard() : null,
    h('div', { class: 'settings-card' },
      h('h3', { text: `Voltage Player ${S.version || ''}`.trim() }),
      updateRow(),
      h('p', { text: 'Free software under the GNU GPL v3. Listening rooms come next.' }),
      h('p', null, legalLink('terms', 'Terms of Service'), ' · ', legalLink('privacy', 'Privacy Policy'))),
  ];
}

// ---------------------------------------------------------------------------
// Loading data
// ---------------------------------------------------------------------------
async function loadHome() {
  try {
    S.home = await invoke('yt_home');
    S.homeErr = null;
  } catch (e) {
    S.homeErr = String(e);
  }
  if (S.view.name === 'home') render();
}

async function scan(folder) {
  folder = (folder || '').trim();
  S.scanning = true;
  if (S.view.name === 'settings') render();
  try {
    const lib = await invoke('scan_library', { dir: folder || null });
    indexLibrary(lib);
    if (folder) { S.folder = folder; save('folder', folder); }
    if (folder || lib.tracks.length) toast(lib.tracks.length ? `Found ${plural(lib.tracks.length, 'song')} in your files` : 'No music files found in that folder');
  } catch (e) {
    if (folder) toast(String(e), true);
  } finally {
    S.scanning = false;
    if (['settings', 'library', 'home'].includes(S.view.name)) render();
  }
}

// ---------------------------------------------------------------------------
// Playback
// ---------------------------------------------------------------------------
function playTracks(list, start = 0, { shuffle = S.shuffle, fromAlbum = false, along = false, wave: fromWave = false } = {}) {
  list = list.filter(Boolean);
  if (!list.length) return;
  // Picking something yourself ends listening along.
  if (!along) stopListeningAlong(true);
  let order = list.slice();
  let i = Math.max(0, Math.min(start, order.length - 1));
  if (shuffle) {
    const first = order.splice(i, 1)[0];
    shuffleInPlace(order);
    order.unshift(first);
    i = 0;
  }
  if (order[i].kind === 'yt' && S.ytOk === false) { toast(S.ytMsg, true); return; }
  S.queue = order;
  S.queueKey = '';
  // Playing anything else ends the wave.
  wave.on = fromWave;
  renderWaveState();
  invoke('play_queue', { items: order.map((t) => ({ kind: t.kind, id: t.id })), start: i }).catch((e) => toast(String(e), true));
  if (!fromWave) noteRecent(order[i], { fromAlbum }); // Surge's picks aren't yours
}

async function playAlbumRef(ref) {
  const { kind, id } = splitRef(ref);
  if (kind === 'local') return playTracks(localTracksOf(S.localAlbums.get(id)?.track_ids ?? []), 0, { fromAlbum: true });
  try {
    let d = S.cache.get(`album:${ref}`);
    if (!d) { d = await invoke('yt_album', { id }); d = { ...d, ambient: d.album.cover }; S.cache.set(`album:${ref}`, d); }
    playTracks(d.tracks.map(trackFromYt), 0, { fromAlbum: true });
  } catch (e) {
    toast(String(e), true);
  }
}

function enqueue(list, { quiet = false } = {}) {
  list = list.filter(Boolean);
  if (!list.length) return;
  S.queue.push(...list);
  S.queueKey = '';
  invoke('enqueue', { items: list.map((t) => ({ kind: t.kind, id: t.id })) }).catch((e) => toast(String(e), true));
  if (!quiet) toast(`Added ${plural(list.length, 'song')} to the queue`);
  if (S.queueOpen) renderQueue();
}

// "Jump back in" lists what you played: the album when you played from an album (its page or its
// play button), otherwise the song itself, so a single picked from search or charts comes back
// as that song rather than whichever album YouTube files it under.
function noteRecent(t, { fromAlbum = false } = {}) {
  if (!t) return;
  fromAlbum ||= S.view.name === 'album' && !!t.albumRef && S.view.arg === t.albumRef;
  let entry = null;
  if (fromAlbum && t.albumRef) {
    const { kind, id } = splitRef(t.albumRef);
    if (kind === 'local') { const a = S.localAlbums.get(id); if (a) entry = albumFromLocal(a); }
    else {
      const d = S.cache.get(`album:${t.albumRef}`);
      entry = d ? albumFromYt(d.album) : { ref: t.albumRef, title: t.album || t.title, artist: t.artist, artistRef: t.artistRef, cover: t.cover, seed: t.seed, kind: 'album' };
    }
  } else {
    const { key, kind, id, title, artist, artistRef, album, albumRef, cover, seed, duration_ms, video } = t;
    entry = { ref: key, song: { key, kind, id, title, artist, artistRef, album, albumRef, cover, seed, duration_ms, video } };
  }
  if (!entry) return;
  entry.at = Date.now();
  S.recent = [entry, ...S.recent.filter((a) => a.ref !== entry.ref)].slice(0, 20);
  save('recentPlays', S.recent);
  libraryChanged();
}

function recentCard(r) {
  if (!r.song) return albumCard(r);
  const t = register({ ...r.song });
  return cardWrap({ onopen: () => playTracks([t], 0), art: coverEl(t.cover, t.seed), title: t.title, sub: `Song · ${t.artist}`, onplay: () => playTracks([t], 0) });
}

function toggleLike(t) {
  if (S.liked.has(t.key)) S.liked.delete(t.key);
  else {
    const { key, kind, id, title, artist, artistRef, album, albumRef, cover, seed, duration_ms, video } = t;
    S.liked.set(t.key, { key, kind, id, title, artist, artistRef, album, albumRef, cover, seed, duration_ms, video });
  }
  save('likedTracks', [...S.liked.values()]);
  const on = S.liked.has(t.key);
  noteLiked(t.key, on);
  renderSidebar(); // its Liked Songs count
  libraryChanged();
  for (const row of document.querySelectorAll('.track[data-key]')) {
    if (row.dataset.key !== t.key) continue;
    const btn = row.querySelector('.like');
    btn.classList.toggle('on', on);
    btn.innerHTML = on ? I.heartFill : I.heart;
  }
  updateLikeButtons();
  if (S.view.name === 'liked') render();
}

function updateLikeButtons() {
  const on = S.current && S.liked.has(S.current.key);
  for (const id of ['bar-like', 'np-like']) {
    const b = $(id);
    // SoundCloud songs play only from their link, so they can't go in Liked Songs.
    b.hidden = !S.current || S.current.kind === 'sc';
    b.classList.toggle('on', !!on);
    b.innerHTML = on ? I.heartFill : I.heart;
    b.setAttribute('aria-label', on ? 'Unlike' : 'Like');
  }
}

function cycleRepeat() {
  S.repeat = { off: 'all', all: 'one', one: 'off' }[S.repeat] || 'off';
  save('repeat', S.repeat);
  invoke('set_repeat', { repeat: S.repeat });
  updateModeButtons();
  toast({ off: 'Repeat off', all: 'Repeating the queue', one: 'Repeating this song' }[S.repeat]);
}

function toggleShuffle() {
  S.shuffle = !S.shuffle;
  save('shuffle', S.shuffle);
  updateModeButtons();
  toast(S.shuffle ? 'Shuffle on' : 'Shuffle off');
}

function updateModeButtons() {
  for (const id of ['bar-shuffle', 'np-shuffle']) $(id).classList.toggle('on', S.shuffle);
  for (const id of ['bar-repeat', 'np-repeat']) {
    $(id).classList.toggle('on', S.repeat !== 'off');
    $(id).innerHTML = S.repeat === 'one' ? I.repeatOne : I.repeat;
  }
  $('bar-queue').classList.toggle('on', S.queueOpen);
  $('bar-np').classList.toggle('on', S.npOpen);
}

function setVolume(v, { persist = true } = {}) {
  v = Math.max(0, Math.min(100, Math.round(v)));
  S.volume = v;
  invoke('set_volume', { volume: v / 100 });
  for (const id of ['bar-volume', 'np-volume']) { $(id).value = v; $(id).style.setProperty('--p', v); }
  const icon = v === 0 ? I.mute : v < 50 ? I.volLow : I.vol;
  for (const id of ['bar-mute', 'np-mute']) $(id).innerHTML = icon;
  if (persist) save('volume', v);
}

function toggleMute() {
  if (S.volume > 0) { S.volumeBeforeMute = S.volume; setVolume(0); }
  else setVolume(S.volumeBeforeMute || 70);
}

// --- Polling the engine + smooth progress ---------------------------------
/** The playing position now, between polls. */
function currentPositionMs() {
  const pb = S.pb || {};
  return (pb.position_ms || 0) + (pb.playing ? performance.now() - (S.pbAt || performance.now()) : 0);
}

async function poll() {
  let pb;
  try { pb = await invoke('playback_state'); } catch { return; }
  const was = S.pb;
  S.pb = pb;
  S.pbAt = performance.now();
  applyPendingSeek(pb);
  // Friends listening along follow pauses, resumes and seeks.
  if (was && pb.current_key === was.current_key && !pb.loading) {
    const jumped = Math.abs(pb.position_ms - was.position_ms) > 4000;
    if (pb.playing !== was.playing || jumped) sendPresence(true);
  }

  const cur = pb.current_key ? S.tracks.get(pb.current_key) || pseudoTrack(pb.current_key) : null;
  if ((cur?.key ?? null) !== (S.current?.key ?? null)) {
    S.current = cur;
    onTrackChange();
  }

  const state = pb.loading ? 'loading' : String(pb.playing);
  if ($('bar-play').dataset.state !== state) {
    $('bar-play').dataset.state = state;
    $('bar-play').innerHTML = pb.loading ? I.spin : pb.playing ? I.pause : I.play;
    $('np-play').innerHTML = pb.loading ? I.spinBig : pb.playing ? I.pauseBig : I.playBig;
    $('bar-play').setAttribute('aria-label', pb.loading ? 'Loading' : pb.playing ? 'Pause' : 'Play');
    document.body.classList.toggle('paused', !pb.playing);
    lastSecond = -1;
  }

  renderWaveState();
  waveTick(pb);

  if (pb.error && pb.error !== S.lastError) toast(pb.error, true);
  S.lastError = pb.error;

  const key = `${pb.index}|${S.queue.length}|${cur?.key}`;
  if (S.queueOpen && key !== S.queueKey) renderQueue();
}

/** Play or pause. After the queue has ended nothing is loaded to resume, so it starts again. */
function togglePlay() {
  if (sc.on || S.pb.index != null || S.pb.loading || !S.queue.length) invoke('toggle');
  else if (wave.on) waveToggle();
  else playTracks(S.queue, 0, { shuffle: false });
}

function pseudoTrack(key) {
  const name = key.startsWith('yt:') ? 'Online song' : key.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  return { key, kind: key.startsWith('yt:') ? 'yt' : 'local', id: key.replace(/^yt:/, ''), title: name, artist: '', cover: null, seed: key, duration_ms: 0 };
}

function currentPosition() {
  let pos = S.pb.position_ms;
  if (S.pb.playing) pos += performance.now() - S.pbAt;
  const dur = S.pb.duration_ms ?? S.current?.duration_ms ?? 0;
  return { pos: dur ? Math.min(pos, dur) : pos, dur };
}

let lastSecond = -1;
function tick() {
  const { pos, dur } = currentPosition();
  if (!S.seekDrag) {
    const pct = dur ? (pos / dur) * 100 : 0;
    $('bar-fill').style.width = `${pct}%`;
    $('bar-seek').value = pct * 10;
    if (S.npOpen) { $('np-seek').value = pct * 10; $('np-seek').style.setProperty('--p', pct); }
    const sec = Math.floor(pos / 1000);
    if (sec !== lastSecond) {
      lastSecond = sec;
      $('bar-pos').textContent = !S.current || S.pb.loading ? '0:00' : fmt(pos);
      $('bar-time').textContent = !S.current ? '0:00' : S.pb.loading ? 'Loading…' : fmt(dur);
      $('np-pos').textContent = S.pb.loading ? '–:––' : fmt(pos);
      $('np-dur').textContent = fmt(dur);
    }
  }
  if (S.npOpen && S.lyrics?.synced) updateLyric(pos);
  requestAnimationFrame(tick);
}

function onSeekInput(e) {
  S.seekDrag = true;
  const { dur } = currentPosition();
  const ms = (e.target.value / 1000) * dur;
  e.target.style.setProperty('--p', e.target.value / 10);
  $('bar-pos').textContent = fmt(ms);
  $('bar-time').textContent = fmt(dur);
  $('np-pos').textContent = fmt(ms);
  $('bar-fill').style.width = `${e.target.value / 10}%`;
}
function onSeekCommit(e) {
  const { dur } = currentPosition();
  if (dur && S.current && !S.pb.loading) {
    const ms = Math.round((e.target.value / 1000) * dur);
    invoke('seek', { ms });
    S.pb.position_ms = ms;
    S.pbAt = performance.now();
  }
  S.seekDrag = false;
  lastSecond = -1;
}

function seekBy(deltaMs) {
  if (!S.current || S.pb.loading) return;
  const { pos, dur } = currentPosition();
  const ms = Math.max(0, Math.min(dur || Infinity, pos + deltaMs));
  invoke('seek', { ms: Math.round(ms) });
  S.pb.position_ms = ms;
  S.pbAt = performance.now();
}

// --- Track change: bar, now playing, lyrics -------------------------------
function onTrackChange() {
  updateNowPlaying();
  sendPresence();
  highlightRows();
  if (!['album', 'artist'].includes(S.view.name)) setAmbient(S.current?.cover, S.current?.seed);
  loadLyrics(S.current);
  if (S.queueOpen) renderQueue();
  lastSecond = -1;
}

function updateNowPlaying() {
  const t = S.current;
  $('bar-title').textContent = t ? t.title : 'Nothing playing';
  $('bar-artist').textContent = t ? t.artist : '';
  $('bar-cover').replaceChildren(t ? coverEl(t.cover, t.seed) : h('div', { class: 'cover placeholder', html: I.note, style: 'background:rgba(255,255,255,0.06)' }));
  $('np-title').textContent = t ? t.title : 'Nothing playing';
  $('np-artist').textContent = t ? t.artist : '';
  $('np-cover').replaceChildren(t ? coverEl(t.cover, t.seed) : h('div', { class: 'cover placeholder', html: I.note }));
  $('np-bg').style.backgroundImage = t?.cover ? `url("${t.cover.replace(/"/g, '%22')}")` : (t ? placeholderBg(t.seed) : '');
  document.title = t ? `${t.title} · ${t.artist} · Voltage` : 'Voltage Player';
  updateLikeButtons();
  updateBanButton();
}

function openNowPlaying(open = !S.npOpen) {
  S.npOpen = open;
  $('np').hidden = !open;
  updateModeButtons();
  if (open) { updateNowPlaying(); renderLyrics(); lastSecond = -1; }
}

// --- Lyrics ---------------------------------------------------------------
async function loadLyrics(t) {
  S.lyrics = null;
  S.activeLyric = -1;
  if (!t) { renderLyrics(); return; }
  const key = t.key;
  let res = null;
  try {
    if (t.kind === 'local') {
      res = await invoke('lyrics', { path: t.id });
      if (!res?.synced) {
        const lrc = await invoke('synced_lyrics', { title: t.title, artist: t.artist || '', durationMs: t.duration_ms || 0 }).catch(() => null);
        if (lrc) res = { synced: true, text: lrc };
      }
    }
    else {
      // Time-stamped lyrics first, so lines follow the music; YouTube's plain text otherwise.
      const lrc = await invoke('synced_lyrics', { title: t.title, artist: t.artist || '', durationMs: t.duration_ms || 0 }).catch(() => null);
      if (lrc) res = { synced: true, text: lrc };
      else {
        const text = await invoke('yt_lyrics', { id: t.id });
        res = text ? { synced: false, text } : null;
      }
    }
  } catch {}
  if (S.current?.key !== key) return; // track changed while loading
  if (!res) S.lyrics = { none: true };
  else if (res.synced) S.lyrics = { synced: true, lines: parseLrc(res.text) };
  else S.lyrics = { synced: false, lines: res.text.split(/\r?\n/).map((text) => ({ t: null, text })) };
  renderLyrics();
}

function renderLyrics() {
  const box = $('np-lyrics');
  box.className = 'np-lyrics';
  S.activeLyric = -1;
  const L = S.lyrics;
  if (!S.current) { box.replaceChildren(); return; }
  if (!L) { box.replaceChildren(h('div', { class: 'lyrics-empty', text: 'Loading lyrics…' })); return; }
  if (L.none || !L.lines.length) {
    box.replaceChildren(h('div', { class: 'lyrics-empty' },
      h('strong', { text: 'No lyrics' }),
      S.current.kind === 'local'
        ? 'Put an .lrc file with the same name next to this song to add lyrics'
        : 'LRCLIB and YouTube Music don\'t have lyrics for this song'));
    return;
  }
  box.classList.add(L.synced ? 'synced' : 'plain');
  box.replaceChildren(...L.lines.map((line) => L.synced
    ? h('button', { class: `lyric${/[\u0590-\u08ff]/.test(line.text) ? ' rtl' : ''}`, dir: 'auto', 'aria-label': line.text || 'Instrumental', onclick: () => { invoke('seek', { ms: Math.max(0, Math.round(line.t)) }); S.pb.position_ms = line.t; S.pbAt = performance.now(); } },
      ...(line.syllables.length ? line.syllables.map((s) => h('span', { class: 'syl', text: s.text, style: `--dur:${Math.round(s.end - s.t)}ms` })) : ['♪']))
    : h('div', { class: 'lyric', text: line.text || '\u00a0' })));
  box.scrollTop = 0;
}

function updateLyric(pos) {
  const lines = S.lyrics.lines;
  let lo = 0, hi = lines.length - 1, idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].t <= pos + 150) { idx = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (idx >= 0) {
    const spans = $('np-lyrics').children[idx].children;
    lines[idx].syllables.forEach((s, i) => spans[i].classList.toggle('sung', s.t <= pos));
  }
  if (idx === S.activeLyric) return;
  S.activeLyric = idx;
  const box = $('np-lyrics');
  const els = box.children;
  for (let i = 0; i < els.length; i++) {
    els[i].classList.toggle('active', i === idx);
    els[i].classList.toggle('past', i < idx);
  }
  const el = els[idx];
  if (el) box.scrollTo({ top: el.offsetTop - box.clientHeight * 0.38, behavior: 'smooth' });
}

// --- Queue panel ----------------------------------------------------------
function renderQueue() {
  const list = $('queue-list');
  const idx = S.pb.index;
  S.queueKey = `${idx}|${S.queue.length}|${S.current?.key}`;
  const items = S.queue.map((t) => ({ kind: t.kind, id: t.id }));
  const row = (t, pos, cls) => h('button', { class: `queue-item ${cls}`, onclick: () => invoke('play_queue', { items, start: pos }) },
    coverEl(t.cover, t.seed),
    h('div', { class: 'track-text' }, h('div', { class: 'track-title', text: t.title }), h('div', { class: 'track-artist', text: t.artist })));
  const out = [];
  if (S.current) {
    out.push(h('div', { class: 'queue-label', text: 'Now playing' }));
    out.push(row(S.current, idx ?? 0, 'current'));
  }
  const upcoming = idx != null ? S.queue.slice(idx + 1) : [];
  if (upcoming.length) {
    out.push(h('div', { class: 'queue-label', text: `Next up · ${upcoming.length}` }));
    upcoming.slice(0, 200).forEach((t, i) => out.push(row(t, idx + 1 + i, '')));
  }
  if (!out.length) out.push(h('div', { class: 'empty', text: 'The queue is empty' }));
  list.replaceChildren(...out);
}

function toggleQueue(open = !S.queueOpen) {
  S.queueOpen = open;
  $('queue-panel').hidden = !open;
  document.body.classList.toggle('queue-open', open);
  if (open) renderQueue();
  updateModeButtons();
}

// --- Context menu ---------------------------------------------------------
function openMenu(x, y, items) {
  const menu = $('menu');
  menu.replaceChildren(...items.map((it) => h('button', { role: 'menuitem', onclick: () => { closeMenu(); it.run(); } }, h('span', { html: it.icon || '' }), it.label)));
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - r.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - r.height - 8))}px`;
}
function closeMenu() { $('menu').hidden = true; }

function trackMenu(t, x, y) {
  const liked = S.liked.has(t.key);
  openMenu(x, y, [
    { label: 'Add to queue', icon: I.queue, run: () => enqueue([t]) },
    { label: liked ? 'Remove from Liked Songs' : 'Add to Liked Songs', icon: liked ? I.heartFill : I.heart, run: () => toggleLike(t) },
    t.albumRef ? { label: 'Go to album', icon: I.album, run: () => go('album', t.albumRef) } : null,
    { label: 'Go to artist', icon: I.user, run: () => goArtistOf(t) },
    t.artist && !isBanned(t) ? { label: 'Never play this artist in Surge', icon: I.ban, run: () => banFromSurge(t) } : null,
    ...playlists().map((p) => ({ label: `Add to ${p.name}`, icon: I.plus, run: () => addToPlaylist(p, t) })),
    S.view.name === 'playlist' && playlists().some((p) => p.id === S.view.arg)
      ? { label: 'Remove from this playlist', icon: I.close, run: () => removeFromPlaylist(playlists().find((p) => p.id === S.view.arg), t) } : null,
  ].filter(Boolean));
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------
function wire() {
  const icon = (id, s) => { $(id).innerHTML = s; };
  for (const b of document.querySelectorAll('.rail-btn')) {
    if (!b.dataset.view) continue;
    b.insertAdjacentHTML('afterbegin', { home: I.home, search: I.search, library: I.library, friends: I.users, settings: I.settings }[b.dataset.view]);
    b.addEventListener('click', () => go(b.dataset.view));
  }
  wireAccount();
  $('side-import').innerHTML = I.plus;
  $('side-import').addEventListener('click', openNewPlaylist);
  icon('wc-min', I.wcMin); icon('wc-max', I.wcMax); icon('wc-close', I.wcClose);
  icon('bar-ban', I.ban);
  $('bar-ban').addEventListener('click', () => S.current && banFromSurge(S.current));
  icon('bar-prev', I.prev); icon('bar-next', I.next); icon('bar-play', I.play);
  icon('bar-shuffle', I.shuffle); icon('bar-repeat', I.repeat); icon('bar-queue', I.queue); icon('bar-np', I.expand);
  icon('np-close', I.chevronDown); icon('np-prev', I.prev); icon('np-next', I.next); icon('np-play', I.playBig);
  icon('np-shuffle', I.shuffle); icon('np-repeat', I.repeat); icon('queue-close', I.close);
  $('bar-cover').append(h('div', { class: 'cover placeholder', html: I.note, style: 'background:rgba(255,255,255,0.06)' }));

  $('wc-min').addEventListener('click', () => appWindow?.minimize());
  $('wc-max').addEventListener('click', () => appWindow?.toggleMaximize());
  $('wc-close').addEventListener('click', () => appWindow?.close());
  TAURI.event?.listen('close-requested', onCloseRequested);

  for (const p of ['bar', 'np']) {
    $(`${p}-play`).addEventListener('click', togglePlay);
    $(`${p}-next`).addEventListener('click', () => invoke('next'));
    $(`${p}-prev`).addEventListener('click', () => invoke('prev'));
    $(`${p}-shuffle`).addEventListener('click', toggleShuffle);
    $(`${p}-repeat`).addEventListener('click', cycleRepeat);
    $(`${p}-mute`).addEventListener('click', toggleMute);
    $(`${p}-volume`).addEventListener('input', (e) => setVolume(e.target.value));
    $(`${p}-seek`).addEventListener('input', onSeekInput);
    $(`${p}-seek`).addEventListener('change', onSeekCommit);
    $(`${p}-like`).addEventListener('click', () => S.current && toggleLike(S.current));
    $(`${p}-artist`).addEventListener('click', () => {
      if (!S.current) return;
      openNowPlaying(false);
      goArtistOf(S.current);
    });
  }
  $('bar-queue').addEventListener('click', () => toggleQueue());
  $('queue-close').addEventListener('click', () => toggleQueue(false));
  $('bar-np').addEventListener('click', () => openNowPlaying());
  $('bar-cover').addEventListener('click', () => openNowPlaying(true));
  $('np-close').addEventListener('click', () => openNowPlaying(false));

  document.addEventListener('keydown', (e) => {
    const typing = ['INPUT', 'TEXTAREA'].includes(e.target.tagName) && e.target.type !== 'range';
    if (e.key === 'Escape') {
      if (!$('menu').hidden) return closeMenu();
      if (S.npOpen) return openNowPlaying(false);
      if (S.queueOpen) return toggleQueue(false);
    }
    if (typing) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'ArrowRight' && !e.altKey) { e.preventDefault(); seekBy(5000); }
    else if (e.key === 'ArrowLeft' && !e.altKey) { e.preventDefault(); seekBy(-5000); }
    else if (e.key === 'ArrowLeft' && e.altKey) back();
    else if ((e.ctrlKey && e.key.toLowerCase() === 'f') || e.key === '/') { e.preventDefault(); openNowPlaying(false); go('search'); }
  });
  document.addEventListener('mouseup', (e) => { if (e.button === 3) { e.preventDefault(); back(); } });
  document.addEventListener('click', (e) => { if (!$('menu').contains(e.target)) closeMenu(); }, true);
  $('view').addEventListener('scroll', closeMenu, { passive: true });
}

(async function start() {
  wire();
  setVolume(S.volume, { persist: false });
  invoke('set_repeat', { repeat: S.repeat });
  updateModeButtons();
  updateNowPlaying();
  render();

  invoke('yt_status')
    .then(() => { S.ytOk = true; })
    .catch((e) => { S.ytOk = false; S.ytMsg = String(e); })
    .finally(() => { if (['home', 'settings'].includes(S.view.name)) render(); });
  loadHome();
  invoke('app_version').then((v) => { S.version = v; }).catch(() => {});
  // Look for a newer release once, a few seconds after start.
  setTimeout(() => invoke('update_check').then((u) => {
    S.update = u;
    if (u) { toast(`Voltage ${u.version} is out. Update it in Settings.`); if (S.view.name === 'settings') render(); }
  }).catch(() => {}), 4000);
  accountStart();

  // The local library is optional; scan the saved folder, or the Music folder if it exists.
  if (!S.folder) S.folder = (await invoke('default_music_dir')) || '';
  if (S.folder) scan(S.folder);

  setInterval(poll, 250);
  poll();
  requestAnimationFrame(tick);
})();
