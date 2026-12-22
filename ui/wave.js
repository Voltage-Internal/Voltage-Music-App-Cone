'use strict';
// Surge (called wave in the code): an endless mix of songs you already play and new songs that sound like them. Familiar
// songs come from your likes, recent plays and playlists; new ones from YouTube Music's radio
// for a few of those songs. The queue tops itself up while the wave plays.

const WAVE_BATCH = 15;
const WAVE_REFILL_AT = 5; // songs left in the queue when the next batch is fetched
const WAVE_DISCOVERY = {
  familiar: { label: 'Familiar', hint: 'Mostly songs you know', fresh: 0.15 },
  balanced: { label: 'Balanced', hint: 'Half you know, half new', fresh: 0.5 },
  fresh: { label: 'Fresh', hint: 'Mostly new to you', fresh: 0.75 },
};

// discovery is read on first use: app.js, which defines load(), runs after this file.
// played: every song this session, oldest first. live: the player has picked up the current queue.
// retryAt: no refill before this time. skipped: songs in a row that never played, last at lastIndex.
const wave = { on: false, busy: false, played: new Set(), discovery: null, live: false, retryAt: 0, skipped: 0, lastIndex: null };
const WAVE_RETRY_MS = 15_000;
const WAVE_MAX_SKIPPED = 8;
const WAVE_REST = 100; // a new song can come back after this many others
const waveDiscovery = () => (wave.discovery ||= load('waveDiscovery', 'balanced'));

// Whether each artist Surge has met looks real (see artist_established in yt.rs), checked again after a month.
const ARTIST_CHECK_MS = 30 * 86_400_000;
const surgeArtists = () => (wave.artists ||= Object.fromEntries(Object.entries(load('surgeArtists', {})).filter(([, a]) => Date.now() - a.at < ARTIST_CHECK_MS)));
const artistId = (t) => (t.artistRef?.startsWith('yt:') ? t.artistRef.slice(3) : null);

const savedArtists = () => new Set([...likedTracks(), ...playlists().flatMap((p) => p.tracks)].map(artistId).filter(Boolean));

/** Artists you banned from Surge, as [{ id, name }]. A ban beats likes and playlists. */
const surgeBans = () => (wave.bans ||= load('surgeBans', []));
function isBanned(t) {
  const id = artistId(t), names = (t.artist || '').toLowerCase().split(', ');
  return surgeBans().some((b) => (id && b.id === id) || names.includes(b.name.toLowerCase()));
}
function saveBans(bans) {
  wave.bans = bans;
  save('surgeBans', bans);
}

/** Bans the song's main artist. If they're playing or coming up in Surge, builds a new mix without them. */
function banFromSurge(t) {
  const name = (t.artist || '').split(', ')[0];
  if (!name || isBanned(t)) return;
  saveBans([...surgeBans(), { id: artistId(t), name }]);
  toast(`Surge won't play ${name} again`);
  const rebuild = () => (wave.busy ? setTimeout(rebuild, 300) : startWave()); // after a refill in progress
  if (wave.on && S.queue.slice(S.pb.index ?? 0).some(isBanned)) rebuild();
}

/** The first `want` songs by artists who look real, one per artist. Artists of songs you saved are trusted. */
async function withoutAiSongs(tracks, want) {
  const saved = savedArtists();
  const seen = surgeArtists();
  const checks = new Map(); // one lookup per artist, however many songs they have
  const ok = (t) => {
    const id = artistId(t);
    if (!id) return false;
    if (saved.has(id)) return true;
    if (seen[id]) return seen[id].ok;
    if (!checks.has(id)) checks.set(id, invoke('yt_artist_established', { id }).then((r) => { seen[id] = { ok: r, at: Date.now() }; return r; }, () => false));
    return checks.get(id);
  };
  const met = new Set();
  tracks = tracks.filter((t) => !isBanned(t) && !met.has(artistId(t)) && met.add(artistId(t)));
  const out = [];
  // A few at a time, stopping once there are enough or after 24 lookups, to spare the request budget.
  for (let i = 0; i < tracks.length && out.length < want && checks.size < 24; i += 4) {
    const group = tracks.slice(i, i + 4);
    const verdicts = await Promise.all(group.map(ok));
    out.push(...group.filter((_, j) => verdicts[j]));
  }
  if (checks.size) save('surgeArtists', seen);
  return out.slice(0, want);
}

/** Songs you know, each with a weight: likes count most, then recent plays, then playlists. */
function waveFamiliar() {
  const pool = new Map();
  const add = (t, w) => { if (t && !t.video && !isBanned(t)) pool.set(t.key, { t, w: (pool.get(t.key)?.w || 0) + w }); };
  likedTracks().forEach((t) => add(t, 3));
  // Only recent artists known to be real: Surge used to list its own picks here, AI songs included.
  const saved = savedArtists();
  const real = (t) => t.kind !== 'yt' || saved.has(artistId(t)) || surgeArtists()[artistId(t)]?.ok;
  S.recent.filter((r) => r.song && real(r.song)).forEach((r, i) => add(S.tracks.get(r.song.key) || register({ ...r.song }), 2.5 - i * 0.1));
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
  const known = new Set([...familiar.map((x) => x.t.key), ...S.recent.map((r) => r.ref)]);
  const online = familiar.filter((x) => x.t.kind === 'yt');
  let seeds = weightedTake(online, 3);
  // Later in a session, one mix starts from the newest find instead, so it doesn't run out of new songs.
  const found = [...wave.played].reverse().map((k) => S.tracks.get(k)).find((t) => t?.kind === 'yt' && !known.has(t.key));
  if (found) seeds = [...seeds.slice(0, 2), found];
  if (!seeds.length) seeds = shuffleInPlace((S.home?.top_tracks || []).map(trackFromYt)).slice(0, 2);
  const lists = await Promise.all(seeds.map((s) => invoke('yt_radio', { id: s.id }).catch(() => [])));
  const recent = new Set([...wave.played].slice(-WAVE_REST));
  const fresh = new Map();
  for (const t of lists.flat().map(trackFromYt)) {
    if (!t.video && !known.has(t.key) && !recent.has(t.key)) fresh.set(t.key, t);
  }
  return withoutAiSongs(shuffleInPlace([...fresh.values()]), want);
}

/** The next batch: known and new songs in turn, in the proportion the discovery level sets. */
async function waveBatch() {
  const all = waveFamiliar();
  // Songs you know come round again once half of the others have had a turn.
  const resting = Math.min(WAVE_REST, Math.floor(all.length / 2));
  const rested = new Set(resting ? [...wave.played].filter((k) => all.some((x) => x.t.key === k)).slice(-resting) : []);
  const familiar = all.filter((x) => !rested.has(x.t.key));
  const share = WAVE_DISCOVERY[waveDiscovery()]?.fresh ?? 0.5;
  const known = weightedTake(familiar, WAVE_BATCH);
  const want = Math.max(Math.round(WAVE_BATCH * share), WAVE_BATCH - known.length);
  let fresh = [];
  // A mix full of AI songs leaves few new ones: try another set of starting songs before settling.
  for (let round = 0; round < 2 && fresh.length < want && S.ytOk !== false; round++) {
    const have = new Set(fresh.map(artistId));
    fresh = [...fresh, ...(await waveDiscover(all, want)).filter((t) => !have.has(artistId(t)))].slice(0, want);
  }
  const out = [];
  let due = 0;
  while (out.length < WAVE_BATCH && (known.length || fresh.length)) {
    due += share;
    const pickNew = fresh.length && (!known.length || due >= 0.999);
    if (pickNew) due -= 1;
    out.push(pickNew ? fresh.shift() : known.shift());
  }
  for (const t of out) { wave.played.delete(t.key); wave.played.add(t.key); } // moves it to the end
  return out;
}

function playWave(batch) {
  wave.live = false;
  playTracks(batch, 0, { shuffle: false, wave: true });
}

async function startWave() {
  if (wave.busy) return;
  wave.busy = true;
  renderWaveState();
  try {
    wave.played = new Set();
    wave.skipped = wave.retryAt = 0;
    const batch = await waveBatch();
    if (!batch.length) { toast('Like or play a few songs first, then Surge can start.', true); return; }
    playWave(batch);
  } catch (e) {
    toast(String(e.message || e), true);
  } finally {
    wave.busy = false;
    renderWaveState();
  }
}

/** The player bar's ban button, there only while Surge plays. */
function updateBanButton() {
  $('bar-ban').hidden = !(wave.on && S.current?.artist);
}

/** The Surge section in Settings: artists you banned, each with a way back. */
function surgeSettingsCard() {
  const bans = surgeBans();
  return h('div', { class: 'settings-card' },
    h('h3', { text: 'Surge' }),
    h('p', { text: bans.length ? 'Artists Surge won\'t play. Click one to allow it again.' : 'To stop hearing an artist, click the ban button in the player while Surge plays.' }),
    bans.length ? h('div', { class: 'bg-options' }, bans.map((b) => h('button', {
      class: 'bg-option plain', title: `Allow ${b.name} again`, onclick: () => { saveBans(bans.filter((x) => x !== b)); render(); },
    }, b.name, h('span', { html: I.close })))) : null);
}

/** The queue ran out under Surge: nothing is loaded, so there's nothing for "toggle" to resume. */
const waveEnded = () => wave.on && wave.live && S.pb.index == null && !S.pb.loading;

/** Called on every playback poll: tops the queue up near its end, and starts it again if it ran out. */
async function waveTick(pb) {
  if (!wave.on) return;
  if (pb.index != null) wave.live = true;
  if (pb.playing) wave.skipped = 0;
  else if (pb.index !== wave.lastIndex) wave.skipped++;
  wave.lastIndex = pb.index;
  if (wave.skipped > WAVE_MAX_SKIPPED) {
    wave.on = false;
    invoke('stop');
    renderWaveState();
    toast('Surge stopped because songs won\'t play. Check your connection.', true);
    return;
  }
  const ended = waveEnded();
  if (wave.busy || (!ended && (pb.index == null || S.queue.length - pb.index - 1 > WAVE_REFILL_AT)) || Date.now() < wave.retryAt) return;
  wave.busy = true;
  renderWaveState();
  try {
    const batch = await waveBatch();
    if (!batch.length) wave.retryAt = Date.now() + WAVE_RETRY_MS;
    else if (!wave.on) return;
    else if (waveEnded()) playWave(batch); // also when it ran out while the batch was loading
    else enqueue(batch, { quiet: true });
  } catch {
    wave.retryAt = Date.now() + WAVE_RETRY_MS;
  } finally {
    wave.busy = false;
    renderWaveState();
  }
}

function waveToggle() {
  if (wave.on && !waveEnded()) invoke('toggle');
  else startWave();
}

// ---------------------------------------------------------------------------
// Hero
// ---------------------------------------------------------------------------

function waveHero() {
  const play = h('button', { class: 'btn primary wave-play', id: 'wave-play', onclick: waveToggle });
  const canvas = h('canvas', { class: 'wave-glyph', 'aria-hidden': 'true' });
  const hint = h('span', { class: 'surge-hint', role: 'status' });
  const opts = Object.entries(WAVE_DISCOVERY).map(([id, d]) => h('button', { dataset: { id }, text: d.label, onclick: () => pick(id) }));
  const show = () => {
    opts.forEach((o) => o.setAttribute('aria-pressed', String(o.dataset.id === waveDiscovery())));
    hint.textContent = WAVE_DISCOVERY[waveDiscovery()]?.hint ?? '';
  };
  const pick = (id) => {
    if (id === waveDiscovery()) return;
    wave.discovery = id;
    save('waveDiscovery', id);
    show();
    if (wave.on) startWave(); // rebuild the mix that's playing
  };
  show();
  requestAnimationFrame(() => { renderWaveState(); waveGlyph(canvas); });
  return h('section', { class: 'surge', 'aria-label': 'Surge' },
    canvas,
    h('h2', { text: 'Surge' }),
    h('p', { text: 'An endless mix of songs you play and new ones that sound like them' }),
    h('div', { class: 'surge-row' }, play, h('div', { class: 'segmented', role: 'group', 'aria-label': 'How much new music' }, opts), hint));
}

function renderWaveState() {
  updateBanButton();
  const b = $('wave-play');
  if (!b) return;
  const playing = wave.on && S.pb.playing;
  const state = wave.busy && (!wave.on || waveEnded()) ? 'busy' : playing ? 'pause' : 'play';
  if (b.dataset.state === state) return;
  b.dataset.state = state;
  b.disabled = state === 'busy';
  b.replaceChildren(h('span', { html: state === 'busy' ? I.spin : playing ? I.pause : I.playSm }), state === 'pause' ? 'Pause' : 'Play');
}

/** A dot-matrix sound wave on Surge's panel. Moves slowly, faster while the wave plays; still for reduced motion. */
function waveGlyph(canvas) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const still = motionReduced();
  const STEP = 6;
  let visible = true, t = 0, last = 0, speed = 1;
  const colour = () => getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim() || '#ffd400';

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
