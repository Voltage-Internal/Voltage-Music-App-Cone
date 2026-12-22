'use strict';
// Design preview harness. When the UI is opened in a plain browser (no Tauri bridge), this
// stands in for the Rust core: a fake YouTube Music catalogue, a small fake local library and
// simulated playback, so the interface can be checked visually. Inside the real app
// `window.__TAURI__` exists and this file does nothing.
(() => {
  if (window.__TAURI__) return;

  const palette = [
    ['#ff4d6d', '#3a0ca3'], ['#06d6a0', '#073b4c'], ['#ffd166', '#ef476f'], ['#4cc9f0', '#3a0ca3'],
    ['#f72585', '#7209b7'], ['#80ffdb', '#5390d9'], ['#fb8500', '#023047'], ['#e9c46a', '#264653'],
    ['#c77dff', '#10002b'], ['#90e0ef', '#03045e'], ['#ff8fab', '#590d22'], ['#b5e48c', '#184e77'],
  ];
  const art = (i, label, round = false) => {
    const [a, b] = palette[i % palette.length];
    const shape = round ? `<circle cx="200" cy="170" r="70" fill="#fff" fill-opacity=".85"/><path d="M80 400c10-90 60-140 120-140s110 50 120 140z" fill="#fff" fill-opacity=".85"/>` :
      `<circle cx="${110 + i * 23 % 180}" cy="${130 + i * 37 % 150}" r="${70 + i * 11 % 60}" fill="#fff" fill-opacity=".18"/><rect x="${200 - i * 13 % 90}" y="${210 + i * 7 % 60}" width="160" height="160" rx="30" fill="#000" fill-opacity=".18" transform="rotate(${i * 17} 280 290)"/>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="400" height="400" fill="url(#g)"/>${shape}${label ? `<text x="28" y="372" font-family="Segoe UI,Arial" font-size="30" font-weight="800" fill="#fff" fill-opacity=".9">${label}</text>` : ''}</svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  };
  const banner = (i) => {
    const [a, b] = palette[i % palette.length];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 520"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="1280" height="520" fill="url(#g)"/><circle cx="900" cy="230" r="160" fill="#fff" fill-opacity=".2"/><circle cx="300" cy="380" r="240" fill="#000" fill-opacity=".15"/></svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  };
  const vid = (n) => ('v' + n.toString(36).padStart(10, '0')).slice(0, 11);

  // --- fake online catalogue ---------------------------------------------
  const spec = [
    ['Family Matters', 'Skye Newman', 2025, 'single', ['Family Matters']],
    ['After Hours', 'The Weeknd', 2020, 'album', ['Alone Again', 'Too Late', 'Hardest to Love', 'Scared to Live', 'Heartless', 'Blinding Lights', 'In Your Eyes', 'Save Your Tears', 'After Hours']],
    ['UTOPIA', 'Travis Scott', 2023, 'album', ['HYAENA', 'THANK GOD', 'MODERN JAM', 'MY EYES', "GOD'S COUNTRY", 'SIRENS', 'MELTDOWN', 'FE!N']],
    ['Who Really Cares', 'TV Girl', 2016, 'album', ["Taking What's Not Yours", 'Song About Me', 'Cigarettes Out the Window', 'Not Allowed', 'Loving Machine']],
    ['Gemini Rights', 'Steve Lacy', 2022, 'album', ['Static', 'Helmet', 'Mercury', 'Buttons', 'Bad Habit', 'Amber']],
    ['AM', 'Arctic Monkeys', 2013, 'album', ['Do I Wanna Know?', 'R U Mine?', 'One for the Road', 'Arabella', 'I Want It All', '505']],
    ['Die Lit', 'Playboi Carti', 2018, 'album', ['Long Time', 'R.I.P.', 'Lean 4 Real', 'Old Money', 'Shoota']],
    ['GNX', 'Kendrick Lamar', 2024, 'album', ['wacced out murals', 'squabble up', 'luther', 'man at the garden', 'tv off']],
    ['Short n\' Sweet', 'Sabrina Carpenter', 2024, 'album', ['Taste', 'Please Please Please', 'Good Graces', 'Espresso', 'Juno']],
    ['HIT ME HARD AND SOFT', 'Billie Eilish', 2024, 'album', ['SKINNY', 'LUNCH', 'CHIHIRO', 'BIRDS OF A FEATHER', 'WILDFLOWER']],
  ];
  const yt = { tracks: [], albums: [], artists: new Map() };
  let n = 1;
  spec.forEach(([title, artist, year, kind, songs], ai) => {
    const albumId = 'MPREb_' + String(ai).padStart(6, '0');
    const artistId = 'UC' + artist.replace(/\W/g, '').slice(0, 10).padEnd(10, 'x');
    if (!yt.artists.has(artistId)) yt.artists.set(artistId, { id: artistId, name: artist, avatar: art(ai + 3, '', true), subscribers: 1_200_000 + ai * 3_400_000, _i: ai });
    const cover = art(ai, title.slice(0, 14));
    const album = { id: albumId, title, artist, artist_id: artistId, year, cover, kind };
    yt.albums.push(album);
    album._tracks = songs.map((s, si) => {
      const t = { id: vid(n++), title: s, artists: [{ id: artistId, name: artist }], artist, artist_id: artistId, album: title, album_id: albumId, duration_ms: (140 + ((ai * 7 + si * 13) % 120)) * 1000, cover, video: false };
      yt.tracks.push(t);
      return t;
    });
  });
  const mvid = { id: vid(n++), title: 'Family Matters in the Live Lounge', artists: [{ id: null, name: 'BBCRadio1VEVO' }], artist: 'BBCRadio1VEVO', artist_id: null, album: null, album_id: null, duration_ms: 210000, cover: art(10, ''), video: true };
  yt.tracks.push(mvid);
  const strip = ({ _tracks, _i, ...rest }) => rest;

  // Made-up lines: the preview needs lyrics to render, and real ones aren't ours to ship.
  const lrcText = `Streetlights hum a quiet tune
Paper cups and borrowed rooms
We kept the radio on all night
Singing every word half right

Turn the dial and let it play
Nothing here we need to say`;

  // --- fake local library --------------------------------------------------
  const local = { tracks: [], albums: [] };
  [['Demos & Bits', 'Unknown artist', null, ['idea 03', 'voice memo', 'loop final final']]].forEach(([title, artist, year, songs], ai) => {
    const id = 'l' + String(ai).padStart(15, '0');
    const ids = songs.map((s, si) => {
      const tid = local.tracks.length;
      local.tracks.push({ id: tid, path: `C:/Music/${artist}/${title}/${si + 1} ${s}.mp3`, title: s, artist, album: title, album_id: id, track_no: si + 1, disc_no: 1, year, duration_ms: 95000 + si * 31000 });
      return tid;
    });
    local.albums.push({ id, title, artist, year, track_ids: ids, duration_ms: ids.reduce((s, t) => s + local.tracks[t].duration_ms, 0), has_art: false });
  });

  // --- simulated engine ------------------------------------------------------
  const durOf = (key) => {
    if (key.startsWith('yt:')) return yt.tracks.find((t) => 'yt:' + t.id === key)?.duration_ms ?? 180000;
    return local.tracks.find((t) => t.path === key)?.duration_ms ?? 120000;
  };
  const st = { queue: [], index: null, posAtStart: 0, startedAt: 0, playing: false, loadingUntil: 0, volume: 0.8, repeat: 'off' };
  const key = (it) => (it.kind === 'yt' ? 'yt:' + it.id : it.id);
  const loading = () => Date.now() < st.loadingUntil;
  const pos = () => (st.index == null || loading() ? 0 : st.playing ? st.posAtStart + (Date.now() - Math.max(st.startedAt, st.loadingUntil)) : st.posAtStart);
  const loadIdx = (i) => {
    st.index = i; st.posAtStart = 0; st.startedAt = Date.now(); st.playing = true;
    st.loadingUntil = st.queue[i]?.kind === 'yt' ? Date.now() + 900 : 0; // online songs take a moment
  };
  const step = (d) => {
    if (st.index == null) return;
    const nx = st.index + d;
    if (nx >= 0 && nx < st.queue.length) loadIdx(nx);
    else if (d > 0 && st.repeat === 'all') loadIdx(0);
    else if (d > 0) { st.index = null; st.playing = false; }
    else loadIdx(0);
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // --- fake accounts ---------------------------------------------------------
  const nowSecs = () => Math.floor(Date.now() / 1000);
  const fam = yt.tracks.find((t) => t.title === 'Family Matters');
  const bl = yt.tracks.find((t) => t.title === 'Blinding Lights');
  const person = (username, display_name, accent, extra = {}) => ({
    username, display_name, accent, bio: '', avatar: null, banner: null, created_at: nowSecs() - 86400 * 40,
    friends: 3, now_playing: null, relation: 'friend', ...extra,
  });
  const np = (t, ago) => ({ kind: 'yt', id: t.id, title: t.title, artist: t.artist, cover: t.cover, since: nowSecs() - ago });
  const lib = () => acct.libraries[acct.me?.username] || { version: 0, data: null };
  const acct = {
    libraries: {},
    server: 'https://voltage.example.com',
    me: null,
    people: {
      skye_fan: person('skye_fan', 'Skye Fan', '#ff4d6d', { now_playing: np(fam, 120), bio: 'Family Matters on repeat.' }),
      dj_volt: person('dj_volt', 'DJ Volt', '#4cc9f0', { now_playing: np(bl, 600) }),
      nova: person('nova', 'Nova', '#c77dff'),
      beatsbyrae: person('beatsbyrae', 'Rae', '#06d6a0', { relation: 'incoming' }),
      'lofi.lu': person('lofi.lu', 'Lu', '#ffd166', { relation: 'outgoing' }),
    },
  };
  const lists = () => {
    const all = Object.values(acct.people);
    return {
      friends: all.filter((p) => p.relation === 'friend').sort((a, b) => (!!b.now_playing) - (!!a.now_playing)),
      incoming: all.filter((p) => p.relation === 'incoming'),
      outgoing: all.filter((p) => p.relation === 'outgoing'),
    };
  };
  const signIn = (username, display) => {
    acct.me = person(username, display || username, '#ffd400', { relation: 'me', friends: lists().friends.length, bio: 'Building Voltage.' });
    return acct.me;
  };

  const commands = {
    default_music_dir: () => 'C:\\Users\\you\\Music',
    scan_library: async () => { await wait(300); return local; },
    lyrics: () => null,
    // Two lines timed by word, the rest by line, as real songs come in both kinds.
    synced_lyrics: ({ title }) => (title !== 'Family Matters' ? null : lrcText.split('\n').filter(Boolean).map((l, i) => {
      const at = (s) => `00:${s.toFixed(2).padStart(5, '0')}`;
      const t = 1 + i * 3;
      return `[${at(t)}]${i < 2 ? `${l.split(' ').map((w, j) => `<${at(t + j * 0.5)}>${w} `).join('')}<${at(t + 2.6)}>` : l}`;
    }).join('\n')),
    yt_status: () => null,
    yt_prefetch: () => null,
    app_version: () => 'preview',
    update_check: async () => null,
    update_install: async () => {},
    account_server: () => [acct.server, !!acct.me],
    account_set_server: ({ url }) => { acct.server = url.trim() || null; },
    account_me: async () => { await wait(150); return acct.me; },
    account_login: async ({ username, password }) => { await wait(400); if (password.length < 8) throw new Error('Wrong username or password.'); return signIn(username); },
    account_register: async ({ username, displayName }) => { await wait(400); if (acct.people[username]) throw new Error('That username is taken.'); return signIn(username, displayName); },
    account_logout: () => { acct.me = null; },
    account_update: async ({ update }) => { await wait(200); Object.assign(acct.me, update); return acct.me; },
    account_change_password: async ({ current }) => { await wait(300); if (current.length < 8) throw new Error("That isn't your current password."); },
    account_upload: async () => { await wait(300); return acct.me; },
    account_profile: async ({ username }) => {
      await wait(250);
      if (acct.me?.username === username) return acct.me;
      const p = acct.people[username];
      if (!p) throw new Error('No one has that username.');
      return { ...p, now_playing: p.relation === 'friend' ? p.now_playing : null };
    },
    account_friends: async () => { await wait(200); return lists(); },
    account_friend: async ({ username, add }) => {
      await wait(200);
      let p = acct.people[username];
      if (!p) { if (!add) throw new Error('No one has that username.'); p = acct.people[username] = person(username, username, '#90e0ef', { relation: 'none' }); }
      p.relation = add ? (p.relation === 'incoming' || p.relation === 'friend' ? 'friend' : 'outgoing') : 'none';
      if (!add && p.relation === 'none' && !['skye_fan', 'dj_volt', 'nova', 'beatsbyrae', 'lofi.lu'].includes(username)) delete acct.people[username];
      return p;
    },
    account_now_playing: () => null,
    app_quit: () => { window.__closed = 'quit'; },
    hide_to_tray: () => { window.__closed = 'tray'; },
    // One library per account, versioned like the real server (409 when saving from an old version).
    account_library: async () => { await wait(150); return { ...lib() }; },
    account_save_library: async ({ baseVersion, data }) => {
      await wait(150);
      const cur = lib();
      if (baseVersion !== cur.version) return { result: 'conflict', current: { ...cur } };
      acct.libraries[acct.me.username] = { version: baseVersion + 1, data: JSON.parse(JSON.stringify(data)) };
      return { result: 'saved', version: baseVersion + 1 };
    },
    yt_home: async () => {
      await wait(500);
      const all = yt.tracks.filter((t) => !t.video);
      return {
        top_tracks: [...all].sort((a, b) => a.title.localeCompare(b.title)).slice(0, 14),
        trending: all.filter((_, i) => i % 3 === 0).slice(0, 12),
        artists: [...yt.artists.values()].map(strip),
        new_albums: yt.albums.slice().reverse().map(strip),
      };
    },
    yt_search: async ({ query }) => {
      await wait(350);
      const q = query.toLowerCase();
      const hit = (s) => s.toLowerCase().includes(q);
      return {
        tracks: yt.tracks.filter((t) => hit(t.title) || hit(t.artist) || hit(t.album || '')).slice(0, 20),
        albums: yt.albums.filter((a) => hit(a.title) || hit(a.artist)).map(strip),
        artists: [...yt.artists.values()].filter((a) => hit(a.name)).map(strip),
      };
    },
    yt_playlist: async ({ id }) => {
      await wait(500);
      return { id, name: 'Preview mix', cover: null, tracks: yt.tracks.filter((t) => !t.video).slice(0, 12) };
    },
    open_legal: ({ doc }) => { window.open(`https://github.com/Voltage-Internal/Voltage-Music-App-Cone/blob/main/docs/${doc === 'terms' ? 'TERMS' : 'PRIVACY'}.md`); },
    sc_lookup: async ({ url }) => {
      await wait(300);
      if (!/soundcloud\.com\/./.test(url)) throw new Error("That isn't a SoundCloud link.");
      return { url, title: 'Flickermood', artist: 'Forss', cover: null, set: url.includes('/sets/') };
    },
    yt_artist_established: async () => true,
    yt_radio: async ({ id }) => {
      await wait(400);
      const all = yt.tracks.filter((t) => !t.video);
      const at = Math.max(0, all.findIndex((t) => t.id === id));
      return [...all.slice(at), ...all.slice(0, at)].slice(0, 25);
    },
    yt_album: async ({ id }) => {
      await wait(400);
      const a = yt.albums.find((x) => x.id === id);
      if (!a) throw new Error('YouTube Music: album not found');
      return { album: strip(a), tracks: a._tracks, duration_ms: a._tracks.reduce((s, t) => s + t.duration_ms, 0) };
    },
    yt_artist: async ({ id }) => {
      await wait(400);
      const ar = yt.artists.get(id);
      if (!ar) throw new Error('YouTube Music: artist not found');
      const albums = yt.albums.filter((a) => a.artist_id === id);
      return {
        artist: strip(ar), banner: banner(ar._i), description: `${ar.name} is one of the artists in the design preview catalogue.\n\nIn the real app this is the artist bio from YouTube Music.`,
        tracks: albums.flatMap((a) => a._tracks).slice(0, 10),
        albums: albums.map(strip),
        similar: [...yt.artists.values()].filter((x) => x.id !== id).slice(0, 8).map(strip),
      };
    },
    yt_lyrics: async ({ id }) => { await wait(200); return yt.tracks.find((t) => t.id === id)?.title === 'Family Matters' ? lrcText : null; },
    play_queue: ({ items, start }) => { st.queue = items; loadIdx(start); },
    enqueue: ({ items }) => { st.queue.push(...items); },
    toggle: () => { if (st.index == null || loading()) return; if (st.playing) { st.posAtStart = pos(); st.playing = false; } else { st.startedAt = Date.now(); st.playing = true; } },
    next: () => step(1),
    prev: () => (pos() < 3000 ? step(-1) : loadIdx(st.index)),
    seek: ({ ms }) => { st.posAtStart = ms; st.startedAt = Date.now(); },
    set_volume: ({ volume }) => { st.volume = volume; },
    set_repeat: ({ repeat }) => { st.repeat = repeat; },
    stop: () => { st.index = null; st.playing = false; },
    playback_state: () => {
      const cur = st.index == null ? null : st.queue[st.index];
      if (cur && !loading() && pos() >= durOf(key(cur))) { st.repeat === 'one' ? loadIdx(st.index) : step(1); }
      const c = st.index == null ? null : st.queue[st.index];
      return {
        playing: st.playing && !!c && !loading(), loading: !!c && loading(), index: st.index,
        current_key: c ? key(c) : null, queue_len: st.queue.length, position_ms: Math.round(pos()),
        duration_ms: c && !loading() ? durOf(key(c)) : null, volume: st.volume, repeat: st.repeat, error: null,
      };
    },
  };

  window.__TAURI__ = {
    core: {
      invoke: async (cmd, args = {}) => {
        if (!commands[cmd]) throw new Error(`mock: unknown command ${cmd}`);
        return commands[cmd](args);
      },
      convertFileSrc: () => '',
    },
    window: { getCurrentWindow: () => ({ minimize() {}, toggleMaximize() {}, close() {} }) },
  };
  console.info('[voltage] design preview mode: fake catalogue, simulated playback');
})();
