'use strict';
// Surge (called wave in the code): an endless mix of songs you already play and new songs that sound like them. Familiar
// songs come from your likes, recent plays and playlists; new ones from YouTube Music's radio
// for a few of those songs. The queue tops itself up while the wave plays.

const WAVE_BATCH = 15;
const WAVE_REFILL_AT = 2; // songs left in the queue when the next batch is fetched
const WAVE_DISCOVERY = {
  familiar: { label: 'Familiar', hint: 'Mostly songs you know', fresh: 0.15 },
  balanced: { label: 'Balanced', hint: 'A mix of both', fresh: 0.4 },
  fresh: { label: 'Fresh', hint: 'Mostly new to you', fresh: 0.75 },
};

// discovery is read on first use: app.js, which defines load(), runs after this file.
const wave = { on: false, busy: false, played: new Set(), discovery: null };
const waveDiscovery = () => (wave.discovery ||= load('waveDiscovery', 'balanced'));

/** Songs you know, each with a weight: likes count most, then recent plays, then playlists. */
function waveFamiliar() {
  const pool = new Map();
  const add = (t, w) => { if (t && !t.video) pool.set(t.key, { t, w: (pool.get(t.key)?.w || 0) + w }); };
  likedTracks().forEach((t) => add(t, 3));
  S.recent.filter((r) => r.song).forEach((r, i) => add(S.tracks.get(r.song.key) || register({ ...r.song }), 2.5 - i * 0.1));
  playlists().forEach((p) => playlistTracks(p).forEach((t) => add(t, 1)));
  return [...pool.values()];
}

/** Takes up to `n` items, picking heavier ones more often, without repeats. */
function weightedTake(items, n) {
  const left = items.slice();
  const out = [];
  while (out.length < n && left.length) {
    let r = Math.random() * left.reduce((s, x) => s + Math.max(x.w, 0.1), 0);
    let i = 0;
    while (i < left.length - 1 && (r -= Math.max(left[i].w, 0.1)) > 0) i++;
    out.push(left.splice(i, 1)[0].t);
  }
  return out;
}

/** New songs: YouTube Music's radio for a few familiar online songs, minus anything you know. */
async function waveDiscover(familiar, want) {
  const known = new Set(familiar.map((x) => x.t.key));
  let seeds = weightedTake(familiar.filter((x) => x.t.kind === 'yt'), 3);
  if (!seeds.length) seeds = shuffleInPlace((S.home?.top_tracks || []).map(trackFromYt)).slice(0, 2);
  const lists = await Promise.all(seeds.map((s) => invoke('yt_radio', { id: s.id }).catch(() => [])));
  const fresh = new Map();
  for (const t of lists.flat().map(trackFromYt)) {
    if (!t.video && !known.has(t.key) && !wave.played.has(t.key)) fresh.set(t.key, t);
  }
  return shuffleInPlace([...fresh.values()]).slice(0, want);
}

/** The next batch: each slot is new with the chance the discovery level sets. */
async function waveBatch() {
  const familiar = waveFamiliar().filter((x) => !wave.played.has(x.t.key));
  const share = WAVE_DISCOVERY[waveDiscovery()]?.fresh ?? 0.4;
  const known = weightedTake(familiar, WAVE_BATCH);
  const fresh = S.ytOk === false ? [] : await waveDiscover(familiar, WAVE_BATCH);
  const out = [];
  while (out.length < WAVE_BATCH && (known.length || fresh.length)) {
    const pickNew = fresh.length && (!known.length || Math.random() < share);
    out.push(pickNew ? fresh.shift() : known.shift());
  }
  out.forEach((t) => wave.played.add(t.key));
  return out;
}

async function startWave() {
  if (wave.busy) return;
  wave.busy = true;
  renderWaveState();
  try {
    wave.played = new Set();
    const batch = await waveBatch();
    if (!batch.length) { toast('Like or play a few songs first, then Surge can start.', true); return; }
    playTracks(batch, 0, { shuffle: false, wave: true });
  } catch (e) {
    toast(String(e.message || e), true);
  } finally {
    wave.busy = false;
    renderWaveState();
  }
}

/** Called on every playback poll: tops the queue up when the wave is near its end. */
async function waveTick(pb) {
  if (!wave.on || wave.busy || pb.index == null || S.queue.length - pb.index - 1 > WAVE_REFILL_AT) return;
  wave.busy = true;
  try {
    const batch = await waveBatch();
    if (wave.on && batch.length) enqueue(batch, { quiet: true });
  } catch {
    // Try again on a later poll.
  } finally {
    wave.busy = false;
  }
}

function waveToggle() {
  if (wave.on) invoke('toggle');
  else startWave();
}

function openWaveSettings() {
  let pick = waveDiscovery();
  const opts = Object.entries(WAVE_DISCOVERY).map(([id, d]) => {
    const b = h('button', { type: 'button', class: 'wave-opt', 'aria-pressed': String(id === pick) },
      h('b', { text: d.label }), h('span', { text: d.hint }));
    b.addEventListener('click', () => {
      pick = id;
      opts.forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
    });
    return b;
  });
  const form = h('form', {
    class: 'form',
    onsubmit: (e) => {
      e.preventDefault();
      wave.discovery = pick;
      save('waveDiscovery', pick);
      closeModal();
      startWave();
    },
  },
    h('div', { class: 'field' }, h('div', { class: 'field-label', text: 'Discovery' }),
      h('div', { class: 'wave-opts', role: 'group', 'aria-label': 'Discovery' }, opts),
      h('div', { class: 'field-hint', text: 'How much of Surge is songs you haven\'t played yet.' })),
    h('button', { class: 'btn accent block', type: 'submit', text: 'Play Surge' }));
  openModal('Surge', form);
}

// ---------------------------------------------------------------------------
// Hero
// ---------------------------------------------------------------------------

function waveHero() {
  const play = h('button', { class: 'btn primary wave-play', id: 'wave-play', onclick: waveToggle });
  const glyph = h('button', { class: 'wave-glyph', 'aria-label': 'Surge settings', onclick: openWaveSettings }, h('canvas', { 'aria-hidden': 'true' }));
  const el = h('div', { class: 'hero wave-hero' },
    h('div', { class: 'hero-kicker', id: 'home-greeting', text: greeting() }),
    h('h1', { class: 'hero-title' }, h('span', { text: 'Voltage ' }), h('span', { class: 'hl', text: 'Surge' })),
    h('div', { class: 'hero-actions' }, play,
      h('button', { class: 'btn square', html: I.settings, 'aria-label': 'Surge settings', onclick: openWaveSettings })),
    glyph);
  requestAnimationFrame(() => { renderWaveState(); waveGlyph(glyph.firstChild); });
  return el;
}

function renderWaveState() {
  const b = $('wave-play');
  if (!b) return;
  const playing = wave.on && S.pb.playing;
  const state = wave.busy && !wave.on ? 'busy' : playing ? 'pause' : 'play';
  if (b.dataset.state === state) return;
  b.dataset.state = state;
  b.disabled = state === 'busy';
  b.replaceChildren(h('span', { html: state === 'busy' ? I.spin : playing ? I.pause : I.playSm }), state === 'pause' ? 'Pause' : 'Play');
}

/** A dot-matrix sound wave beside the title. Moves slowly, faster while the wave plays; still for reduced motion. */
function waveGlyph(canvas) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const still = motionReduced();
  const STEP = 6;
  let visible = true, t = 0, last = 0, speed = 1;
  const colour = () => getComputedStyle(document.documentElement).getPropertyValue('--color-primary-pale').trim() || '#ffe98a';

  const draw = () => {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = canvas.clientWidth, hgt = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(hgt * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, hgt);
    ctx.fillStyle = colour();
    // A sound wave in dots: each column is a bar whose height is a few travelling sine waves,
    // tapered at both ends; dots shrink towards the bar's tips.
    const cols = Math.floor(w / STEP), mid = hgt / 2;
    for (let c = 0; c < cols; c++) {
      const x = c * STEP + STEP / 2, u = c / (cols - 1);
      const taper = Math.sin(Math.PI * u) ** 1.5;
      const amp = 0.5 + 0.3 * Math.sin(u * 7 - t * 1.6) + 0.2 * Math.sin(u * 17 + t * 2.3);
      const half = taper * amp * mid * 0.92;
      for (let y = STEP / 2; y < hgt; y += STEP) {
        const k = 1 - Math.abs(y - mid) / Math.max(half, 0.001);
        if (k <= 0) continue;
        const r = 0.5 + 1.4 * k;
        ctx.globalAlpha = 0.3 + 0.7 * k * taper;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  };

  const frame = (now) => {
    if (!canvas.isConnected) return;
    const target = wave.on && S.pb.playing ? 3 : canvas.matches(':hover') ? 1.8 : 1;
    speed += (target - speed) * 0.05;
    const fps = speed > 1.2 ? 30 : 15;
    if (visible && !document.hidden && now - last >= 1000 / fps) {
      t += Math.min((now - (last || now)) / 1000, 0.1) * speed; // no jump after a pause
      last = now;
      draw();
    }
    requestAnimationFrame(frame);
  };

  draw();
  if (still) return;
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(canvas);
  requestAnimationFrame(frame);
}
