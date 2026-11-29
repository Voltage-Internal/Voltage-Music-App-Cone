'use strict';
// Design preview harness. When the UI is opened in a plain browser (no Tauri bridge), this
// stands in for the Rust core with a fake library and simulated playback, so the interface
// can be checked visually. Inside the real app `window.__TAURI__` exists and this does nothing.
(() => {
  if (window.__TAURI__) return;

  const palette = [
    ['#ff4d6d', '#3a0ca3'], ['#06d6a0', '#073b4c'], ['#ffd166', '#ef476f'], ['#4cc9f0', '#3a0ca3'],
    ['#f72585', '#7209b7'], ['#80ffdb', '#5390d9'], ['#fb8500', '#023047'], ['#e9c46a', '#264653'],
    ['#c77dff', '#10002b'], ['#90e0ef', '#03045e'],
  ];
  const art = (i, label) => {
    const [a, b] = palette[i % palette.length];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="400" height="400" fill="url(#g)"/><circle cx="${110 + i * 23 % 180}" cy="${130 + i * 37 % 150}" r="${70 + i * 11 % 60}" fill="#fff" fill-opacity=".18"/><rect x="${200 - i * 13 % 90}" y="${210 + i * 7 % 60}" width="160" height="160" rx="30" fill="#000" fill-opacity=".18" transform="rotate(${i * 17} 280 290)"/><text x="28" y="372" font-family="Segoe UI,Arial" font-size="30" font-weight="800" fill="#fff" fill-opacity=".9">${label}</text></svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  };

  const spec = [
    ['Neon Harbor', 'Glass Animals', 2024, ['Heat Signature', 'Tokyo Drift Club', 'Pink Static', 'Low Orbit', 'Saltwater Radio', 'Night Bus', 'Gravity Well', 'Afterglow']],
    ['Paper Suns', 'Clairo Vale', 2023, ['Paper Suns', 'Cardigan Weather', 'Bloom', 'Quiet Hours', 'Postcards', 'Late Bloomer']],
    ['UTOPIA', 'Travis Scott', 2023, ['HYAENA', 'THANK GOD', 'MODERN JAM', 'MY EYES', 'GOD\'S COUNTRY', 'SIRENS', 'MELTDOWN', 'FE!N', 'DELRESTO', 'I KNOW ?']],
    ['Who Really Cares', 'TV Girl', 2016, ['Taking What\'s Not Yours', 'Song About Me', 'Cigarettes Out the Window', 'Not Allowed', 'Loving Machine', 'Heaven Is a Bedroom']],
    ['After Hours', 'The Weeknd', 2020, ['Alone Again', 'Too Late', 'Hardest to Love', 'Scared to Live', 'Heartless', 'Blinding Lights', 'In Your Eyes', 'Save Your Tears', 'After Hours']],
    ['Gemini Rights', 'Steve Lacy', 2022, ['Static', 'Helmet', 'Mercury', 'Buttons', 'Bad Habit', 'Amber', 'Sunshine', 'Cody Freestyle']],
    ['AM', 'Arctic Monkeys', 2013, ['Do I Wanna Know?', 'R U Mine?', 'One for the Road', 'Arabella', 'I Want It All', 'No. 1 Party Anthem', 'Mad Sounds', '505']],
    ['Die Lit', 'Playboi Carti', 2018, ['Long Time', 'R.I.P.', 'Lean 4 Real', 'Old Money', 'Love Hurts', 'Shoota', 'Right Now', 'Poke It Out']],
    ['Demos & Bits', 'Unknown artist', null, ['idea 03', 'voice memo', 'loop final final']],
  ];

  const tracks = [], albums = [], artMap = {};
  spec.forEach(([title, artist, year, songs], ai) => {
    const id = 'a' + String(ai).padStart(15, '0');
    const hasArt = ai !== spec.length - 1;
    if (hasArt) artMap[id] = art(ai, title.slice(0, 14));
    const ids = [];
    songs.forEach((song, si) => {
      const tid = tracks.length;
      const duration_ms = (128 + ((ai * 7 + si * 13) % 140)) * 1000;
      tracks.push({ id: tid, path: `C:/Music/${artist}/${title}/${String(si + 1).padStart(2, '0')} ${song}.flac`, title: song, artist, album: title, album_id: id, track_no: si + 1, disc_no: 1, year, duration_ms });
      ids.push(tid);
    });
    albums.push({ id, title, artist, year, track_ids: ids, duration_ms: ids.reduce((n, t) => n + tracks[t].duration_ms, 0), has_art: hasArt });
  });

  const lrc = `[00:00.50]Late night, the city hums in neon
[00:04.20]I keep your number like a secret
[00:08.00]Every light turns green when you call
[00:12.40]And I don't mind the wait at all
[00:16.80]
[00:18.00]So turn it up, turn it up
[00:21.60]We're running out of night
[00:25.20]Turn it up, turn it up
[00:28.90]Hold on to the light
[00:33.00]Hold on to the light
[00:37.50]Low orbit, we don't come down
[00:41.80]Static in the speakers now
[00:46.00]If tomorrow never shows
[00:50.20]At least we had tonight, you know`;

  // --- simulated engine -----------------------------------------------------
  const st = { queue: [], index: null, posAtStart: 0, startedAt: 0, playing: false, volume: 0.8, repeat: 'off' };
  const dur = () => (st.index == null ? 0 : (tracks.find((t) => t.path === st.queue[st.index])?.duration_ms ?? 180000));
  const pos = () => (st.index == null ? 0 : st.playing ? st.posAtStart + (Date.now() - st.startedAt) : st.posAtStart);
  const load = (i) => { st.index = i; st.posAtStart = 0; st.startedAt = Date.now(); st.playing = true; };
  const step = (d) => {
    if (st.index == null) return;
    const n = st.index + d;
    if (n >= 0 && n < st.queue.length) load(n);
    else if (d > 0 && st.repeat === 'all') load(0);
    else if (d > 0) { st.index = null; st.playing = false; }
    else load(0);
  };

  const commands = {
    default_music_dir: () => 'C:\\Users\\you\\Music',
    scan_library: async () => { await new Promise((r) => setTimeout(r, 400)); return { tracks, albums }; },
    lyrics: ({ path }) => (path.includes('Low Orbit') || path.includes('Blinding') ? { synced: true, text: lrc } : null),
    play_queue: ({ paths, start }) => { st.queue = paths; load(start); },
    enqueue: ({ paths }) => { st.queue.push(...paths); },
    toggle: () => { if (st.index == null) return; if (st.playing) { st.posAtStart = pos(); st.playing = false; } else { st.startedAt = Date.now(); st.playing = true; } },
    next: () => step(1),
    prev: () => (pos() < 3000 ? step(-1) : load(st.index)),
    seek: ({ ms }) => { st.posAtStart = ms; st.startedAt = Date.now(); },
    set_volume: ({ volume }) => { st.volume = volume; },
    set_repeat: ({ repeat }) => { st.repeat = repeat; },
    stop: () => { st.index = null; st.playing = false; },
    playback_state: () => {
      if (st.index != null && pos() >= dur()) { st.repeat === 'one' ? load(st.index) : step(1); }
      return {
        playing: st.playing && st.index != null, index: st.index, current_path: st.index == null ? null : st.queue[st.index],
        queue_len: st.queue.length, position_ms: Math.round(pos()), duration_ms: dur() || null,
        volume: st.volume, repeat: st.repeat, error: null,
      };
    },
  };

  window.__TAURI__ = {
    core: {
      invoke: async (cmd, args = {}) => {
        if (!commands[cmd]) throw new Error(`mock: unknown command ${cmd}`);
        return commands[cmd](args);
      },
      convertFileSrc: (id) => artMap[id] || '',
    },
    window: { getCurrentWindow: () => ({ minimize() {}, toggleMaximize() {}, close() {} }) },
  };
  console.info('[voltage] design preview mode: fake library, simulated playback');
})();
