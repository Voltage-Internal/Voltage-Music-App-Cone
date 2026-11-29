'use strict';
// Voltage Player UI. Talks to the Rust core through Tauri commands.

const TAURI = window.__TAURI__;
const invoke = TAURI.core.invoke;
const appWindow = TAURI.window?.getCurrentWindow?.();
/** Cover art is served by the Rust side, addressed by album id (never by file path). */
const artUrl = (albumId) => TAURI.core.convertFileSrc(albumId, 'voltage');

// ---------------------------------------------------------------------------
// Icons (trusted, static markup)
// ---------------------------------------------------------------------------
const svg = (body, size = 20, fill = false) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fill ? 'currentColor' : 'none'}" stroke="${fill ? 'none' : 'currentColor'}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const I = {
  home: svg('<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  searchSm: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', 16),
  library: svg('<rect x="3" y="4" width="4" height="16" rx="1"/><rect x="9.5" y="4" width="4" height="16" rx="1"/><path d="m16.5 5.2 3.8-1 3 15-3.8 1z" transform="translate(-1.5 0)"/>'),
  settings: svg('<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>'),
  play: svg('<path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z"/>', 18, true),
  playBig: svg('<path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z"/>', 26, true),
  playSm: svg('<path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z"/>', 14, true),
  pause: svg('<rect x="6" y="4" width="4.5" height="16" rx="1.2"/><rect x="13.5" y="4" width="4.5" height="16" rx="1.2"/>', 18, true),
  pauseBig: svg('<rect x="6" y="4" width="4.5" height="16" rx="1.2"/><rect x="13.5" y="4" width="4.5" height="16" rx="1.2"/>', 26, true),
  prev: svg('<path d="M18 5v14a1 1 0 0 1-1.5.86L7 13.7V19a1 1 0 0 1-2 0V5a1 1 0 0 1 2 0v5.3l9.5-6.16A1 1 0 0 1 18 5z"/>', 20, true),
  next: svg('<path d="M6 5v14a1 1 0 0 0 1.5.86L17 13.7V19a1 1 0 0 0 2 0V5a1 1 0 0 0-2 0v5.3L7.5 4.14A1 1 0 0 0 6 5z"/>', 20, true),
  shuffle: svg('<path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>', 18),
  repeat: svg('<path d="m17 2 4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="m7 22-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/>', 18),
  repeatOne: svg('<path d="m17 2 4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="m7 22-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/><path d="M11 10h1v4" stroke-width="1.8"/>', 18),
  queue: svg('<path d="M3 6h13M3 12h13M3 18h8"/><path d="M16 15v6l5-3z" fill="currentColor"/>', 18),
  expand: svg('<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>', 17),
  heart: svg('<path d="M12 20.5s-7.5-4.6-9.6-9C.9 8 3 4 6.9 4c2.1 0 3.6 1.1 5.1 3 1.5-1.9 3-3 5.1-3C21 4 23.1 8 21.6 11.5c-2.1 4.4-9.6 9-9.6 9z"/>', 18),
  heartFill: svg('<path d="M12 20.5s-7.5-4.6-9.6-9C.9 8 3 4 6.9 4c2.1 0 3.6 1.1 5.1 3 1.5-1.9 3-3 5.1-3C21 4 23.1 8 21.6 11.5c-2.1 4.4-9.6 9-9.6 9z"/>', 18, true),
  heartBig: svg('<path d="M12 20.5s-7.5-4.6-9.6-9C.9 8 3 4 6.9 4c2.1 0 3.6 1.1 5.1 3 1.5-1.9 3-3 5.1-3C21 4 23.1 8 21.6 11.5c-2.1 4.4-9.6 9-9.6 9z"/>', 64, true),
  vol: svg('<path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>', 18),
  volLow: svg('<path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/>', 18),
  mute: svg('<path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/><path d="m16 9 6 6M22 9l-6 6"/>', 18),
  chevronDown: svg('<path d="m6 9 6 6 6-6"/>', 20),
  close: svg('<path d="M6 6l12 12M18 6 6 18"/>', 18),
  grid: svg('<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>', 17),
  list: svg('<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>', 17),
  plus: svg('<path d="M12 5v14M5 12h14"/>', 17),
  more: svg('<circle cx="12" cy="5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="19" r="1.6"/>', 18, true),
  note: svg('<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>', 48),
  album: svg('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/>', 16),
  user: svg('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>', 16),
  folder: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>', 16),
  wcMin: svg('<path d="M6 12h12"/>', 14),
  wcMax: svg('<rect x="6" y="6" width="12" height="12" rx="2"/>', 13),
  wcClose: svg('<path d="M7 7l10 10M17 7 7 17"/>', 14),
  musicSm: svg('<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>', 13),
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
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function hue(id = 'x') {
  let x = 7;
  for (const c of id) x = (x * 31 + c.charCodeAt(0)) >>> 0;
  return x % 360;
}
const placeholderBg = (id) =>
  `linear-gradient(135deg, hsl(${hue(id)} 55% 38%), hsl(${(hue(id) + 45) % 360} 60% 16%))`;

function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

let toastTimer;
function toast(msg, error = false) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.toggle('error', error);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, error ? 5000 : 2200);
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const S = {
  lib: { tracks: [], albums: [] },
  byPath: new Map(),
  albumById: new Map(),
  artistByKey: new Map(),
  artists: [],

  view: { name: 'home', arg: null },
  history: [],
  libFilter: load('libFilter', 'all'),
  libLayout: load('libLayout', 'grid'),
  libQuery: '',
  searchQuery: '',
  selected: null,

  queue: [],                // track ids, mirrors the engine's queue
  pb: { playing: false, index: null, current_path: null, position_ms: 0, duration_ms: null, volume: 0.8, repeat: 'off', error: null, queue_len: 0 },
  pbAt: performance.now(),
  current: null,
  lastError: null,
  seekDrag: false,

  liked: new Set(load('liked', [])),
  recent: load('recent', []),
  shuffle: load('shuffle', false),
  repeat: load('repeat', 'off'),
  volume: load('volume', 80),
  volumeBeforeMute: null,

  lyrics: null,
  activeLyric: -1,
  npOpen: false,
  queueOpen: false,
  queueKey: '',

  folder: load('folder', ''),
  scanning: false,
};

const track = (id) => S.lib.tracks[id];

function indexLibrary(lib) {
  S.lib = lib;
  S.byPath = new Map(lib.tracks.map((t) => [t.path, t]));
  S.albumById = new Map(lib.albums.map((a) => [a.id, a]));

  // Artists come from album artists (for their albums) and track artists (for songs they're
  // credited on), so a featured artist still gets a page with their songs.
  const artists = new Map();
  const get = (name) => {
    const key = name.toLowerCase();
    if (!artists.has(key)) artists.set(key, { key, name, albumIds: [], trackIds: [] });
    return artists.get(key);
  };
  for (const a of lib.albums) get(a.artist).albumIds.push(a.id);
  for (const t of lib.tracks) get(t.artist).trackIds.push(t.id);
  S.artistByKey = artists;
  S.artists = [...artists.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function artistTracks(ar) {
  if (ar.trackIds.length) return ar.trackIds;
  return ar.albumIds.flatMap((id) => S.albumById.get(id)?.track_ids ?? []);
}

// ---------------------------------------------------------------------------
// Covers
// ---------------------------------------------------------------------------
function coverEl(albumId, cls = '') {
  const album = albumId ? S.albumById.get(albumId) : null;
  const el = h('div', { class: `cover ${cls}` });
  const placeholder = () => {
    el.classList.add('placeholder');
    el.style.background = placeholderBg(albumId || 'none');
    el.innerHTML = I.note;
  };
  if (album?.has_art) {
    const img = h('img', { src: artUrl(albumId), alt: '', loading: 'lazy', draggable: 'false' });
    img.addEventListener('error', () => { img.remove(); placeholder(); });
    el.append(img);
  } else {
    placeholder();
  }
  return el;
}

const likedCover = (cls = '') => h('div', { class: `cover liked ${cls}`, html: I.heartBig });

function artistCover(ar, cls = '') {
  const ids = ar.albumIds.length ? ar.albumIds : [...new Set(ar.trackIds.map((t) => track(t).album_id))];
  const withArt = ids.filter((id) => S.albumById.get(id)?.has_art);
  if (withArt.length >= 4) {
    return h('div', { class: `cover cover-collage ${cls}` }, withArt.slice(0, 4).map((id) => coverEl(id)));
  }
  return coverEl(withArt[0] || ids[0], cls);
}

function setAmbient(albumId) {
  const el = $('ambient-img');
  const album = albumId ? S.albumById.get(albumId) : null;
  if (album?.has_art) el.style.backgroundImage = `url("${artUrl(albumId)}")`;
  else if (albumId) el.style.backgroundImage = placeholderBg(albumId);
  else el.style.backgroundImage = '';
}

function ambientForView() {
  const { name, arg } = S.view;
  if (name === 'album') return setAmbient(arg);
  if (name === 'artist') {
    const ar = S.artistByKey.get(arg);
    return setAmbient(ar?.albumIds[0] || (ar && track(ar.trackIds[0])?.album_id));
  }
  setAmbient(S.current?.album_id);
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------
function go(name, arg = null, { push = true } = {}) {
  if (push && (S.view.name !== name || S.view.arg !== arg)) S.history.push(S.view);
  if (S.history.length > 50) S.history.shift();
  S.view = { name, arg };
  closeMenu();
  render();
  $('view').scrollTop = 0;
}

function back() {
  const prev = S.history.pop();
  if (prev) go(prev.name, prev.arg, { push: false });
}

function render() {
  for (const b of document.querySelectorAll('.rail-btn')) {
    const v = S.view.name;
    const section = ['album', 'artist', 'liked'].includes(v) ? 'library' : v;
    b.classList.toggle('active', b.dataset.view === section);
  }
  const root = $('view');
  const views = { home: viewHome, search: viewSearch, library: viewLibrary, album: viewAlbum, artist: viewArtist, liked: viewLiked, settings: viewSettings };
  root.replaceChildren(...[].concat((views[S.view.name] || viewHome)()));
  ambientForView();
  highlightRows();
}

// ---------------------------------------------------------------------------
// Shared building blocks
// ---------------------------------------------------------------------------
function albumCard(a) {
  return h('div', { class: 'card', tabindex: '0', onclick: () => go('album', a.id), onkeydown: (e) => { if (e.key === 'Enter') go('album', a.id); } },
    h('div', { class: 'card-art' },
      coverEl(a.id),
      h('button', { class: 'card-play', html: I.play, 'aria-label': `Play ${a.title}`, onclick: (e) => { e.stopPropagation(); playIds(a.track_ids, 0); } })),
    h('div', { class: 'card-title', text: a.title }),
    h('div', { class: 'card-sub', text: a.year ? `${a.year} · ${a.artist}` : a.artist }));
}

function artistCard(ar) {
  const n = ar.albumIds.length;
  return h('div', { class: 'card artist', tabindex: '0', onclick: () => go('artist', ar.key), onkeydown: (e) => { if (e.key === 'Enter') go('artist', ar.key); } },
    h('div', { class: 'card-art' }, artistCover(ar)),
    h('div', { class: 'card-title', text: ar.name }),
    h('div', { class: 'card-sub', text: n ? plural(n, 'album') : plural(ar.trackIds.length, 'song') }));
}

function likedCard() {
  return h('div', { class: 'card', tabindex: '0', onclick: () => go('liked'), onkeydown: (e) => { if (e.key === 'Enter') go('liked'); } },
    h('div', { class: 'card-art' }, likedCover(),
      S.liked.size ? h('button', { class: 'card-play', html: I.play, 'aria-label': 'Play liked songs', onclick: (e) => { e.stopPropagation(); playIds(likedIds(), 0); } }) : null),
    h('div', { class: 'card-title', text: 'Liked Songs' }),
    h('div', { class: 'card-sub', text: plural(likedIds().length, 'song') }));
}

function albumListRow(a) {
  return h('div', { class: 'track', onclick: () => go('album', a.id) },
    h('div', { class: 'track-num' }, h('span', { class: 'n', html: I.album })),
    h('div', { class: 'track-main' }, coverEl(a.id),
      h('div', { class: 'track-text' }, h('div', { class: 'track-title', text: a.title }), h('div', { class: 'track-artist', text: a.artist }))),
    h('div'), h('div', { class: 'track-dur', text: plural(a.track_ids.length, 'track') }), h('div'));
}

/**
 * A track list. `ids` is the list in display order; double-clicking plays that list from the row.
 * opts: { cover, album, artist, numbering: 'index' | 'trackno' }
 */
function trackList(ids, opts = {}) {
  const { cover = true, album = false, artist = true, numbering = 'index' } = opts;
  const wrap = h('div', { class: `tracks${album ? ' with-album' : ''}` });
  ids.forEach((id, i) => {
    const t = track(id);
    if (!t) return;
    const liked = S.liked.has(t.path);
    const num = numbering === 'trackno' ? (t.track_no ?? i + 1) : i + 1;
    const row = h('div', {
      class: 'track', dataset: { path: t.path }, tabindex: '-1',
      ondblclick: () => playIds(ids, i),
      onclick: () => selectRow(row),
      oncontextmenu: (e) => { e.preventDefault(); trackMenu(t, e.clientX, e.clientY); },
    },
      h('div', { class: 'track-num' },
        h('span', { class: 'n', text: num }),
        h('button', { class: 'play-ico', html: I.playSm, 'aria-label': `Play ${t.title}`, onclick: (e) => { e.stopPropagation(); playIds(ids, i); } }),
        h('div', { class: 'eq' }, h('i'), h('i'), h('i'))),
      h('div', { class: 'track-main' },
        cover ? coverEl(t.album_id) : null,
        h('div', { class: 'track-text' },
          h('div', { class: 'track-title', text: t.title }),
          artist ? h('div', { class: 'track-artist' }, h('button', { class: 'link', text: t.artist, onclick: (e) => { e.stopPropagation(); go('artist', t.artist.toLowerCase()); } })) : null)),
      album ? h('div', { class: 'track-album' }, h('button', { class: 'link', text: t.album, onclick: (e) => { e.stopPropagation(); go('album', t.album_id); } })) : null,
      h('button', { class: `icon-btn like${liked ? ' on' : ''}`, html: liked ? I.heartFill : I.heart, 'aria-label': liked ? 'Unlike' : 'Like', onclick: (e) => { e.stopPropagation(); toggleLike(t); } }),
      h('div', { class: 'track-dur', text: fmt(t.duration_ms) }),
      h('button', { class: 'icon-btn more-btn', html: I.more, 'aria-label': 'More', onclick: (e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); trackMenu(t, r.left - 150, r.bottom + 4); } }));
    wrap.append(row);
  });
  return wrap;
}

function selectRow(row) {
  document.querySelectorAll('.track.selected').forEach((r) => r.classList.remove('selected'));
  row.classList.add('selected');
}

function highlightRows() {
  const path = S.current?.path;
  for (const row of document.querySelectorAll('.track[data-path]')) {
    row.classList.toggle('playing', row.dataset.path === path);
  }
}

function searchBox(placeholder, value, oninput) {
  const input = h('input', { type: 'search', placeholder, value, spellcheck: 'false', autocomplete: 'off', oninput });
  return h('div', { class: 'search-wrap' }, h('span', { html: I.searchSm }), input);
}

function detailHead({ cover, kicker, title, sub, pills, round = false }) {
  return h('div', { class: `detail-head${round ? ' round' : ''}` },
    cover,
    h('div', null,
      h('div', { class: 'detail-kicker', text: kicker }),
      h('div', { class: 'detail-title', text: title }),
      sub ? h('div', { class: 'detail-sub' }, sub) : null,
      pills?.length ? h('div', { class: 'pills' }, pills.map((p) => h('span', { class: 'pill', html: p.icon || '' }, p.text))) : null));
}

function playActions(ids, { addToQueue = true } = {}) {
  return h('div', { class: 'actions' },
    h('button', { class: 'btn primary', onclick: () => playIds(ids, 0) }, h('span', { html: I.playSm }), 'Play all'),
    h('button', { class: 'btn square', html: I.shuffle, 'aria-label': 'Shuffle play', onclick: () => playIds(ids, Math.floor(Math.random() * ids.length), { shuffle: true }) }),
    addToQueue ? h('button', { class: 'btn', onclick: () => enqueue(ids) }, h('span', { html: I.plus }), 'Add to queue') : null);
}

const likedIds = () => [...S.liked].reverse().map((p) => S.byPath.get(p)?.id).filter((id) => id != null);

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------
function welcome() {
  const input = h('input', { type: 'text', placeholder: 'C:\\Users\\you\\Music', value: S.folder, spellcheck: 'false' });
  return h('div', { class: 'empty' },
    h('img', { class: 'logo-big', src: 'logo.png', alt: '' }),
    h('h2', { text: S.scanning ? 'Scanning your music…' : 'Welcome to Voltage' }),
    h('div', { text: S.scanning ? 'This takes a moment for big libraries.' : 'Point Voltage at the folder where your music lives.' }),
    S.scanning ? null : h('form', { class: 'folder-form', onsubmit: (e) => { e.preventDefault(); scan(input.value); } },
      input, h('button', { class: 'btn accent', type: 'submit' }, 'Scan folder')));
}

function viewHome() {
  if (!S.lib.tracks.length) return welcome();
  const hr = new Date().getHours();
  const greet = hr < 5 ? 'Good night' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
  const recent = S.recent.map((id) => S.albumById.get(id)).filter(Boolean).slice(0, 10);
  const out = [h('div', { class: 'page-title', text: greet })];
  if (recent.length) {
    out.push(h('div', { class: 'section-title', text: 'Jump back in' }), h('div', { class: 'row-scroll' }, recent.map(albumCard)));
  }
  out.push(
    h('div', { class: 'section-title' }, 'Your albums', h('button', { class: 'more', text: 'Show all', onclick: () => { S.libFilter = 'albums'; save('libFilter', 'albums'); go('library'); } })),
    h('div', { class: 'grid' }, [likedCard(), ...S.lib.albums.slice(0, 11).map(albumCard)]));
  if (S.artists.length > 1) {
    out.push(
      h('div', { class: 'section-title' }, 'Artists', h('button', { class: 'more', text: 'Show all', onclick: () => { S.libFilter = 'artists'; save('libFilter', 'artists'); go('library'); } })),
      h('div', { class: 'row-scroll' }, S.artists.filter((a) => a.albumIds.length).slice(0, 12).map(artistCard)));
  }
  return out;
}

function matches(q, ...fields) {
  return fields.join(' ').toLowerCase().includes(q);
}

function viewLibrary() {
  if (!S.lib.tracks.length) return welcome();
  const q = S.libQuery.trim().toLowerCase();
  const body = h('div');
  const fill = () => {
    const f = S.libFilter;
    let content;
    if (f === 'songs') {
      const ids = S.lib.tracks.filter((t) => !q || matches(q, t.title, t.artist, t.album)).map((t) => t.id);
      content = ids.length ? trackList(ids, { album: true }) : h('div', { class: 'empty', text: 'No songs match.' });
    } else if (f === 'artists') {
      const list = S.artists.filter((a) => a.albumIds.length && (!q || matches(q, a.name)));
      content = list.length ? h('div', { class: 'grid' }, list.map(artistCard)) : h('div', { class: 'empty', text: 'No artists match.' });
    } else {
      const albums = S.lib.albums.filter((a) => !q || matches(q, a.title, a.artist));
      const showLiked = f === 'all' && (!q || matches(q, 'liked songs'));
      if (S.libLayout === 'list') {
        content = h('div', { class: 'tracks' }, albums.map(albumListRow));
        if (showLiked) content.prepend(h('div', { class: 'track', onclick: () => go('liked') },
          h('div', { class: 'track-num' }), h('div', { class: 'track-main' }, likedCover(), h('div', { class: 'track-text' }, h('div', { class: 'track-title', text: 'Liked Songs' }), h('div', { class: 'track-artist', text: 'Playlist' }))),
          h('div'), h('div', { class: 'track-dur', text: plural(likedIds().length, 'song') }), h('div')));
      } else {
        content = h('div', { class: 'grid' }, [showLiked ? likedCard() : null, ...albums.map(albumCard)]);
      }
      if (!albums.length && !showLiked) content = h('div', { class: 'empty', text: 'Nothing matches.' });
    }
    body.replaceChildren(content);
    highlightRows();
  };

  const chip = (key, label) => h('button', {
    class: `chip${S.libFilter === key ? ' active' : ''}`, text: label,
    onclick: () => { S.libFilter = key; save('libFilter', key); render(); },
  });
  const layoutBtn = (key, icon, label) => h('button', {
    class: `icon-btn${S.libLayout === key ? ' active' : ''}`, html: icon, 'aria-label': label,
    onclick: () => { S.libLayout = key; save('libLayout', key); render(); },
  });

  const toolbar = h('div', { class: 'toolbar' },
    chip('all', 'All'), chip('albums', 'Albums'), chip('artists', 'Artists'), chip('songs', 'Songs'),
    h('div', { class: 'spacer' }),
    searchBox('Search library', S.libQuery, (e) => { S.libQuery = e.target.value; fill(); }),
    ['all', 'albums'].includes(S.libFilter) ? h('div', { class: 'seg' }, layoutBtn('grid', I.grid, 'Grid view'), layoutBtn('list', I.list, 'List view')) : null);

  fill();
  return [h('div', { class: 'page-title', text: 'Library' }), toolbar, body];
}

function viewAlbum() {
  const a = S.albumById.get(S.view.arg);
  if (!a) return h('div', { class: 'empty', text: 'Album not found. Try rescanning your library.' });
  const multipleArtists = a.track_ids.some((id) => track(id).artist !== a.artist);
  const artistKey = a.artist.toLowerCase();
  let filterQ = '';
  const listWrap = h('div');
  const fill = () => {
    const ids = a.track_ids.filter((id) => !filterQ || matches(filterQ, track(id).title, track(id).artist));
    listWrap.replaceChildren(trackList(ids, { cover: false, artist: multipleArtists, numbering: filterQ ? 'index' : 'trackno' }));
    highlightRows();
  };
  fill();

  const actions = playActions(a.track_ids);
  actions.append(h('div', { style: 'flex:1' }), searchBox('Search in album', '', (e) => { filterQ = e.target.value.trim().toLowerCase(); fill(); }));

  return [
    detailHead({
      cover: coverEl(a.id),
      kicker: 'Album',
      title: a.title,
      sub: S.artistByKey.has(artistKey) ? h('button', { class: 'link', text: a.artist, onclick: () => go('artist', artistKey) }) : a.artist,
      pills: [a.year ? { text: String(a.year) } : null, { icon: I.musicSm, text: `${plural(a.track_ids.length, 'track')} · ${fmtLong(a.duration_ms)}` }].filter(Boolean),
    }),
    actions,
    listWrap,
  ];
}

function viewArtist() {
  const ar = S.artistByKey.get(S.view.arg);
  if (!ar) return h('div', { class: 'empty', text: 'Artist not found.' });
  const ids = artistTracks(ar);
  const albums = ar.albumIds.map((id) => S.albumById.get(id)).filter(Boolean);
  const pills = [albums.length ? { text: plural(albums.length, 'album') } : null, { text: plural(ids.length, 'song') }].filter(Boolean);
  return [
    detailHead({ cover: artistCover(ar), kicker: 'Artist', title: ar.name, pills, round: true }),
    playActions(ids),
    albums.length ? h('div', { class: 'section-title', text: 'Albums' }) : null,
    albums.length ? h('div', { class: 'grid' }, albums.map(albumCard)) : null,
    h('div', { class: 'section-title', text: 'Songs' }),
    trackList(ids, { album: true, artist: false }),
  ];
}

function viewLiked() {
  const ids = likedIds();
  return [
    detailHead({ cover: likedCover(), kicker: 'Playlist', title: 'Liked Songs', pills: [{ text: plural(ids.length, 'song') }] }),
    ids.length ? playActions(ids) : null,
    ids.length ? trackList(ids, { album: true })
      : h('div', { class: 'empty' }, h('h2', { text: 'No liked songs yet' }), h('div', { text: 'Tap the heart on any track to save it here.' })),
  ];
}

function viewSearch() {
  const results = h('div');
  const fill = () => {
    const q = S.searchQuery.trim().toLowerCase();
    if (!q) { results.replaceChildren(h('div', { class: 'empty', text: 'Search for songs, albums and artists in your library.' })); return; }
    const songs = S.lib.tracks.filter((t) => matches(q, t.title, t.artist, t.album)).slice(0, 12).map((t) => t.id);
    const albums = S.lib.albums.filter((a) => matches(q, a.title, a.artist)).slice(0, 12);
    const artists = S.artists.filter((a) => matches(q, a.name)).slice(0, 12);
    const out = [];
    if (songs.length) out.push(h('div', { class: 'section-title', text: 'Songs' }), trackList(songs, { album: true }));
    if (artists.length) out.push(h('div', { class: 'section-title', text: 'Artists' }), h('div', { class: 'row-scroll' }, artists.map(artistCard)));
    if (albums.length) out.push(h('div', { class: 'section-title', text: 'Albums' }), h('div', { class: 'grid' }, albums.map(albumCard)));
    results.replaceChildren(...(out.length ? out : [h('div', { class: 'empty', text: `Nothing found for “${S.searchQuery.trim()}”.` })]));
    highlightRows();
  };
  const box = searchBox('Search artists, songs or albums', S.searchQuery, (e) => { S.searchQuery = e.target.value; fill(); });
  fill();
  setTimeout(() => box.querySelector('input')?.focus(), 0);
  return [h('div', { class: 'page-title', text: 'Search' }), h('div', { class: 'search-hero' }, box), results];
}

function viewSettings() {
  const input = h('input', { type: 'text', value: S.folder, spellcheck: 'false', placeholder: 'C:\\Users\\you\\Music' });
  const totalMs = S.lib.tracks.reduce((n, t) => n + t.duration_ms, 0);
  return [
    h('div', { class: 'page-title', text: 'Settings' }),
    h('div', { class: 'settings-card' },
      h('h3', { text: 'Music folder' }),
      h('p', { text: 'Voltage scans this folder and everything inside it.' }),
      h('form', { class: 'folder-form', onsubmit: (e) => { e.preventDefault(); scan(input.value); } },
        input, h('button', { class: 'btn accent', type: 'submit', disabled: S.scanning }, S.scanning ? 'Scanning…' : 'Rescan'))),
    h('div', { class: 'settings-card' },
      h('h3', { text: 'Library' }),
      h('div', { class: 'stats' },
        h('div', null, h('b', { text: S.lib.tracks.length }), 'songs'),
        h('div', null, h('b', { text: S.lib.albums.length }), 'albums'),
        h('div', null, h('b', { text: S.artists.filter((a) => a.albumIds.length).length }), 'artists'),
        h('div', null, h('b', { text: fmtLong(totalMs) }), 'of music'))),
    h('div', { class: 'settings-card' },
      h('h3', { text: 'Lyrics' }),
      h('p', { text: 'Put a .lrc file with the same name next to a song for synced lyrics. Lyrics embedded in the file\'s tags are shown too.' })),
    h('div', { class: 'settings-card' },
      h('h3', { text: 'Voltage Player' }),
      h('p', { text: 'Version 0.1.0 · Accounts, listening rooms and profiles are on the way.' })),
  ];
}

// ---------------------------------------------------------------------------
// Library scanning
// ---------------------------------------------------------------------------
async function scan(folder) {
  folder = (folder || '').trim();
  S.scanning = true;
  render();
  try {
    const lib = await invoke('scan_library', { dir: folder || null });
    indexLibrary(lib);
    if (folder) { S.folder = folder; save('folder', folder); }
    toast(lib.tracks.length ? `Found ${plural(lib.tracks.length, 'song')} in ${plural(lib.albums.length, 'album')}` : 'No music found in that folder');
  } catch (e) {
    toast(String(e), true);
  } finally {
    S.scanning = false;
    S.current = S.pb.current_path ? S.byPath.get(S.pb.current_path) || S.current : S.current;
    render();
    updateNowPlaying();
  }
}

// ---------------------------------------------------------------------------
// Playback
// ---------------------------------------------------------------------------
function playIds(ids, start = 0, { shuffle = S.shuffle } = {}) {
  ids = ids.filter((id) => track(id));
  if (!ids.length) return;
  let order = ids.slice();
  let startIdx = Math.min(start, order.length - 1);
  if (shuffle) {
    const first = order.splice(startIdx, 1)[0];
    shuffleInPlace(order);
    order.unshift(first);
    startIdx = 0;
  }
  S.queue = order;
  S.queueKey = '';
  invoke('play_queue', { paths: order.map((id) => track(id).path), start: startIdx });
  noteRecent(track(order[startIdx]).album_id);
}

function enqueue(ids) {
  ids = ids.filter((id) => track(id));
  if (!ids.length) return;
  S.queue.push(...ids);
  S.queueKey = '';
  invoke('enqueue', { paths: ids.map((id) => track(id).path) });
  toast(`Added ${plural(ids.length, 'song')} to the queue`);
  if (S.queueOpen) renderQueue();
}

function noteRecent(albumId) {
  if (!albumId) return;
  S.recent = [albumId, ...S.recent.filter((id) => id !== albumId)].slice(0, 20);
  save('recent', S.recent);
}

function toggleLike(t) {
  if (S.liked.has(t.path)) S.liked.delete(t.path);
  else S.liked.add(t.path);
  save('liked', [...S.liked]);
  const on = S.liked.has(t.path);
  for (const row of document.querySelectorAll(`.track[data-path]`)) {
    if (row.dataset.path !== t.path) continue;
    const btn = row.querySelector('.like');
    btn.classList.toggle('on', on);
    btn.innerHTML = on ? I.heartFill : I.heart;
  }
  updateLikeButtons();
  if (S.view.name === 'liked') render();
}

function updateLikeButtons() {
  const on = S.current && S.liked.has(S.current.path);
  for (const id of ['bar-like', 'np-like']) {
    const b = $(id);
    b.hidden = !S.current;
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
async function poll() {
  let pb;
  try { pb = await invoke('playback_state'); } catch { return; }
  S.pb = pb;
  S.pbAt = performance.now();

  const cur = pb.current_path
    ? S.byPath.get(pb.current_path) || pseudoTrack(pb.current_path)
    : null;
  if ((cur?.path ?? null) !== (S.current?.path ?? null)) {
    S.current = cur;
    onTrackChange();
  }

  const playIcon = pb.playing ? I.pause : I.play;
  if ($('bar-play').dataset.state !== String(pb.playing)) {
    $('bar-play').innerHTML = playIcon;
    $('bar-play').dataset.state = String(pb.playing);
    $('np-play').innerHTML = pb.playing ? I.pauseBig : I.playBig;
    $('bar-play').setAttribute('aria-label', pb.playing ? 'Pause' : 'Play');
    document.body.classList.toggle('paused', !pb.playing);
  }

  if (pb.error && pb.error !== S.lastError) toast(pb.error, true);
  S.lastError = pb.error;

  const key = `${pb.index}|${S.queue.length}|${cur?.path}`;
  if (S.queueOpen && key !== S.queueKey) renderQueue();
}

function pseudoTrack(path) {
  const name = path.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  return { id: null, path, title: name, artist: 'Unknown artist', album: '', album_id: null, duration_ms: 0 };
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
      $('bar-time').textContent = S.current ? `${fmt(pos)} / ${fmt(dur)}` : '0:00 / 0:00';
      $('np-pos').textContent = fmt(pos);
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
  $('bar-time').textContent = `${fmt(ms)} / ${fmt(dur)}`;
  $('np-pos').textContent = fmt(ms);
  $('bar-fill').style.width = `${e.target.value / 10}%`;
}
function onSeekCommit(e) {
  const { dur } = currentPosition();
  if (dur && S.current) {
    const ms = Math.round((e.target.value / 1000) * dur);
    invoke('seek', { ms });
    S.pb.position_ms = ms;
    S.pbAt = performance.now();
  }
  S.seekDrag = false;
  lastSecond = -1;
}

function seekBy(deltaMs) {
  if (!S.current) return;
  const { pos, dur } = currentPosition();
  const ms = Math.max(0, Math.min(dur || Infinity, pos + deltaMs));
  invoke('seek', { ms: Math.round(ms) });
  S.pb.position_ms = ms;
  S.pbAt = performance.now();
}

// --- Track change: bar, now playing, lyrics -------------------------------
function onTrackChange() {
  updateNowPlaying();
  highlightRows();
  if (!['album', 'artist'].includes(S.view.name)) setAmbient(S.current?.album_id);
  loadLyrics(S.current);
  if (S.queueOpen) renderQueue();
  lastSecond = -1;
}

function updateNowPlaying() {
  const t = S.current;
  $('bar-title').textContent = t ? t.title : 'Nothing playing';
  $('bar-artist').textContent = t ? t.artist : '';
  $('bar-cover').replaceChildren(t ? coverEl(t.album_id) : h('div', { class: 'cover placeholder', html: I.note, style: 'background:rgba(255,255,255,0.06)' }));
  $('np-title').textContent = t ? t.title : 'Nothing playing';
  $('np-artist').textContent = t ? t.artist : '';
  $('np-cover').replaceChildren(t ? coverEl(t.album_id) : h('div', { class: 'cover placeholder', html: I.note }));
  const album = t?.album_id ? S.albumById.get(t.album_id) : null;
  $('np-bg').style.backgroundImage = album?.has_art ? `url("${artUrl(album.id)}")` : (t?.album_id ? placeholderBg(t.album_id) : '');
  document.title = t ? `${t.title} · ${t.artist} — Voltage` : 'Voltage Player';
  updateLikeButtons();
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
  const path = t.path;
  let res = null;
  try { res = await invoke('lyrics', { path }); } catch {}
  if (S.current?.path !== path) return; // track changed while loading
  if (!res) S.lyrics = { none: true };
  else if (res.synced) S.lyrics = { synced: true, lines: parseLrc(res.text) };
  else S.lyrics = { synced: false, lines: res.text.split(/\r?\n/).map((text) => ({ t: null, text })) };
  renderLyrics();
}

/** Parses LRC: `[mm:ss.xx]text`, several stamps per line allowed, optional `[offset:ms]`. */
function parseLrc(text) {
  let offset = 0;
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const off = raw.match(/^\s*\[offset:\s*([+-]?\d+)\s*\]/i);
    if (off) { offset = Number(off[1]); continue; }
    const stamps = [...raw.matchAll(/\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g)];
    if (!stamps.length) continue;
    const words = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const m of stamps) {
      const frac = m[3] ? Number(m[3].padEnd(3, '0')) : 0;
      out.push({ t: (Number(m[1]) * 60 + Number(m[2])) * 1000 + frac - offset, text: words });
    }
  }
  return out.sort((a, b) => a.t - b.t);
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
      'Drop a .lrc file with the same name next to this song and Voltage will show synced lyrics.'));
    return;
  }
  box.classList.add(L.synced ? 'synced' : 'plain');
  box.replaceChildren(...L.lines.map((line, i) => L.synced
    ? h('button', { class: 'lyric', dataset: { i }, text: line.text || '♪', onclick: () => { invoke('seek', { ms: Math.max(0, Math.round(line.t)) }); S.pb.position_ms = line.t; S.pbAt = performance.now(); } })
    : h('div', { class: 'lyric', text: line.text || '\u00a0' })));
  box.scrollTop = 0;
}

function updateLyric(pos) {
  const lines = S.lyrics.lines;
  // Last line whose time has passed (binary search).
  let lo = 0, hi = lines.length - 1, idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].t <= pos + 150) { idx = mid; lo = mid + 1; } else hi = mid - 1;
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
  S.queueKey = `${idx}|${S.queue.length}|${S.current?.path}`;
  const item = (id, pos, cls) => {
    const t = track(id);
    if (!t) return null;
    return h('button', { class: `queue-item ${cls}`, onclick: () => invoke('play_queue', { paths: S.queue.map((q) => track(q).path), start: pos }) },
      coverEl(t.album_id),
      h('div', { class: 'track-text' }, h('div', { class: 'track-title', text: t.title }), h('div', { class: 'track-artist', text: t.artist })));
  };
  const out = [];
  if (S.current) {
    out.push(h('div', { class: 'queue-label', text: 'Now playing' }));
    out.push(idx != null && S.queue[idx] != null && track(S.queue[idx])?.path === S.current.path
      ? item(S.queue[idx], idx, 'current')
      : h('div', { class: 'queue-item current' }, coverEl(S.current.album_id), h('div', { class: 'track-text' }, h('div', { class: 'track-title', text: S.current.title }), h('div', { class: 'track-artist', text: S.current.artist }))));
  }
  const upcoming = idx != null ? S.queue.slice(idx + 1) : [];
  if (upcoming.length) {
    out.push(h('div', { class: 'queue-label', text: `Next up · ${upcoming.length}` }));
    upcoming.slice(0, 200).forEach((id, i) => out.push(item(id, idx + 1 + i, '')));
  }
  if (!out.length) out.push(h('div', { class: 'empty', text: 'The queue is empty.' }));
  list.replaceChildren(...out.filter(Boolean));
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
  const liked = S.liked.has(t.path);
  openMenu(x, y, [
    { label: 'Add to queue', icon: I.queue, run: () => enqueue([t.id]) },
    { label: liked ? 'Remove from Liked Songs' : 'Add to Liked Songs', icon: liked ? I.heartFill : I.heart, run: () => toggleLike(t) },
    { label: 'Go to album', icon: I.album, run: () => go('album', t.album_id) },
    { label: 'Go to artist', icon: I.user, run: () => go('artist', t.artist.toLowerCase()) },
  ]);
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------
function wire() {
  // Static icons
  const icon = (id, svgStr) => { $(id).innerHTML = svgStr; };
  for (const b of document.querySelectorAll('.rail-btn')) {
    b.innerHTML = { home: I.home, search: I.search, library: I.library, settings: I.settings }[b.dataset.view];
    b.addEventListener('click', () => go(b.dataset.view));
  }
  icon('wc-min', I.wcMin); icon('wc-max', I.wcMax); icon('wc-close', I.wcClose);
  icon('bar-prev', I.prev); icon('bar-next', I.next); icon('bar-play', I.play);
  icon('bar-shuffle', I.shuffle); icon('bar-repeat', I.repeat); icon('bar-queue', I.queue); icon('bar-np', I.expand);
  icon('np-close', I.chevronDown); icon('np-prev', I.prev); icon('np-next', I.next); icon('np-play', I.playBig);
  icon('np-shuffle', I.shuffle); icon('np-repeat', I.repeat); icon('queue-close', I.close);
  $('bar-cover').append(h('div', { class: 'cover placeholder', html: I.note, style: 'background:rgba(255,255,255,0.06)' }));

  // Window controls (frameless window)
  $('wc-min').addEventListener('click', () => appWindow?.minimize());
  $('wc-max').addEventListener('click', () => appWindow?.toggleMaximize());
  $('wc-close').addEventListener('click', () => appWindow?.close());

  // Transport
  for (const p of ['bar', 'np']) {
    $(`${p}-play`).addEventListener('click', () => invoke('toggle'));
    $(`${p}-next`).addEventListener('click', () => invoke('next'));
    $(`${p}-prev`).addEventListener('click', () => invoke('prev'));
    $(`${p}-shuffle`).addEventListener('click', toggleShuffle);
    $(`${p}-repeat`).addEventListener('click', cycleRepeat);
    $(`${p}-mute`).addEventListener('click', toggleMute);
    $(`${p}-volume`).addEventListener('input', (e) => setVolume(e.target.value));
    $(`${p}-seek`).addEventListener('input', onSeekInput);
    $(`${p}-seek`).addEventListener('change', onSeekCommit);
    $(`${p}-like`).addEventListener('click', () => S.current?.id != null && toggleLike(S.current));
    $(`${p}-artist`).addEventListener('click', () => {
      if (!S.current) return;
      openNowPlaying(false);
      go('artist', S.current.artist.toLowerCase());
    });
  }
  $('bar-queue').addEventListener('click', () => toggleQueue());
  $('queue-close').addEventListener('click', () => toggleQueue(false));
  $('bar-np').addEventListener('click', () => openNowPlaying());
  $('bar-cover').addEventListener('click', () => openNowPlaying(true));
  $('np-close').addEventListener('click', () => openNowPlaying(false));

  // Global keys
  document.addEventListener('keydown', (e) => {
    const typing = ['INPUT', 'TEXTAREA'].includes(e.target.tagName) && e.target.type !== 'range';
    if (e.key === 'Escape') {
      if (!$('menu').hidden) return closeMenu();
      if (S.npOpen) return openNowPlaying(false);
      if (S.queueOpen) return toggleQueue(false);
    }
    if (typing) return;
    if (e.code === 'Space') { e.preventDefault(); invoke('toggle'); }
    else if (e.key === 'ArrowRight' && !e.altKey) { e.preventDefault(); seekBy(5000); }
    else if (e.key === 'ArrowLeft' && !e.altKey) { e.preventDefault(); seekBy(-5000); }
    else if (e.key === 'ArrowLeft' && e.altKey) back();
    else if ((e.ctrlKey && e.key.toLowerCase() === 'f') || e.key === '/') { e.preventDefault(); openNowPlaying(false); go('search'); }
  });
  // Mouse "back" button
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

  if (!S.folder) S.folder = (await invoke('default_music_dir')) || '';
  if (S.folder) scan(S.folder);

  setInterval(poll, 250);
  poll();
  requestAnimationFrame(tick);
})();
