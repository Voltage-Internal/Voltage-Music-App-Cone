'use strict';
// Playlists: imported from a YouTube / YouTube Music link, or built from a pasted list of songs
// matched on YouTube Music. Kept on this PC (localStorage), like liked songs.

const PLAYLIST_FIELDS = ['key', 'kind', 'id', 'title', 'artist', 'artistRef', 'album', 'albumRef', 'cover', 'seed', 'duration_ms', 'video'];
const snapshotTrack = (t) => Object.fromEntries(PLAYLIST_FIELDS.map((k) => [k, t[k]]));

function playlists() {
  S.playlists ||= load('playlists', []);
  return S.playlists;
}

function savePlaylists() {
  save('playlists', S.playlists);
  renderSidebar();
  libraryChanged();
}

/** Liked Songs and your playlists, in the sidebar. */
function renderSidebar() {
  const box = $('side-playlists');
  if (!box) return;
  const v = S.view || {};
  const item = (active, art, label, n, onclick) =>
    h('button', { class: `rail-tile${active ? ' active' : ''}`, onclick, title: label, 'aria-label': label }, art,
      h('span', { class: 'rail-label' }, h('span', { class: 'rail-name', text: label }), h('span', { class: 'rail-count', title: plural(n, 'song'), text: n })));
  const rows = [item(v.name === 'liked', likedCover(), 'Liked Songs', S.liked.size, () => go('liked'))];
  for (const p of playlists()) rows.push(item(v.name === 'playlist' && v.arg === p.id, playlistCover(p), p.name, p.tracks.length, () => go('playlist', p.id)));
  box.replaceChildren(...rows);
}

const playlistTracks = (p) => p.tracks.map((t) => S.tracks.get(t.key) || register({ ...t }));

/** A playlist's cover: the imported one, or four of its songs' covers, or one when it has fewer than four. */
function playlistCover(p) {
  if (!p.cover) return songsCover(p);
  const el = coverEl(p.cover, p.id);
  // YouTube's playlist image links can stop working; the songs' covers take over.
  el.querySelector('img').addEventListener('error', () => el.replaceWith(songsCover(p)));
  return el;
}

function songsCover(p) {
  const urls = [...new Set(p.tracks.map((t) => t.cover).filter(Boolean))];
  if (urls.length < 4) return coverEl(urls[0], p.id);
  return h('div', { class: 'cover mosaic' }, urls.slice(0, 4).map((u) => {
    const tile = coverEl(u, u);
    tile.classList.remove('cover'); // sized by the grid, not by the rules for a whole cover
    return tile;
  }));
}

function playlistCard(p) {
  return cardWrap({
    onopen: () => go('playlist', p.id),
    art: playlistCover(p),
    title: p.name,
    sub: `Playlist · ${plural(p.tracks.length, 'song')}`,
    onplay: p.tracks.length ? () => playTracks(playlistTracks(p), 0) : null,
  });
}

function viewPlaylist() {
  const p = playlists().find((x) => x.id === S.view.arg);
  if (!p) return h('div', { class: 'empty', text: 'This playlist was deleted' });
  const list = playlistTracks(p);
  const remove = h('button', { class: 'btn', text: 'Delete playlist' });
  remove.addEventListener('click', () => {
    // Two clicks, since a deleted playlist can't be brought back.
    if (remove.dataset.armed) {
      S.playlists = playlists().filter((x) => x.id !== p.id);
      notePlaylistDeleted(p.id);
      savePlaylists();
      toast(`Deleted ${p.name}`);
      go('library');
    } else {
      remove.dataset.armed = '1';
      remove.textContent = 'Click again to delete';
    }
  });
  const sub = p.missing?.length ? `${p.missing.length} not found on YouTube Music` : null;
  return [
    detailHead({ cover: playlistCover(p), kicker: 'Playlist', title: p.name, sub, pills: [{ text: plural(list.length, 'song') }] }),
    h('div', { class: 'actions-row' }, list.length ? playActions(list) : null, remove),
    list.length ? trackList(list, { album: true }) : h('div', { class: 'empty', text: 'No songs in this playlist' }),
    p.missing?.length ? h('details', { class: 'missing' }, h('summary', { text: 'Songs not found' }), h('ul', null, p.missing.map((m) => h('li', { text: m })))) : null,
  ];
}

/** The playlist id in a YouTube or YouTube Music link, or a bare id. */
function youtubePlaylistId(text) {
  const t = text.trim();
  const fromUrl = t.match(/[?&]list=([A-Za-z0-9_-]{10,64})/);
  if (fromUrl) return fromUrl[1];
  if (/^(PL|OLAK5uy_|RD|UU|LL|FL|VL)[A-Za-z0-9_-]{8,62}$/.test(t)) return t.replace(/^VL/, '');
  return null;
}

/** "Artist - Title" lines, as typed or pasted. Numbering, quotes and blank lines are dropped. */
function songLines(text) {
  return text.split(/\r?\n/)
    .map((l) => l.replace(/^\s*\d+[.)]\s*/, '').replace(/^["']|["']$/g, '').replace(/\t+/g, ' - ').trim())
    .filter((l) => l && !/^https?:\/\//.test(l))
    .slice(0, 300);
}

function newPlaylistId() {
  return `pl_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function addPlaylist(p) {
  p.updatedAt = Date.now();
  S.playlists = [p, ...playlists()];
  savePlaylists();
  go('playlist', p.id);
}

/** A new, empty playlist: songs go in from the song menu ("Add to …"). */
function openNewPlaylist() {
  const name = h('input', { type: 'text', maxlength: '60', placeholder: 'My playlist', required: '' });
  const form = h('form', {
    class: 'form',
    onsubmit: (e) => {
      e.preventDefault();
      const n = name.value.trim();
      if (!n) return;
      closeModal();
      addPlaylist({ id: newPlaylistId(), name: n, source: 'manual', tracks: [] });
    },
  },
    field('Name', name, "Add songs from any song's menu (right-click it)."),
    h('button', { class: 'btn accent block', type: 'submit', text: 'Create playlist' }),
    h('button', { class: 'btn block', type: 'button', text: 'Import from a link or a list instead', onclick: () => { closeModal(); openImport(); } }));
  openModal('New playlist', form);
  name.focus();
}

/** Adds a song to a playlist, once. */
function addToPlaylist(p, t) {
  if (p.tracks.some((x) => x.key === t.key)) { toast(`Already in ${p.name}`); return; }
  p.tracks.push(snapshotTrack(t));
  p.updatedAt = Date.now();
  savePlaylists();
  if (S.view.name === 'playlist' && S.view.arg === p.id) render();
  toast(`Added to ${p.name}`);
}

function removeFromPlaylist(p, t) {
  p.tracks = p.tracks.filter((x) => x.key !== t.key);
  p.updatedAt = Date.now();
  savePlaylists();
  render();
}

function openImport() {
  const source = h('textarea', { rows: '7', spellcheck: 'false', placeholder: 'https://music.youtube.com/playlist?list=…\n\nor one song per line:\nSkye Newman - Family Matters\nJorja Smith - Blue Lights' });
  const name = h('input', { type: 'text', maxlength: '60', placeholder: 'Imported playlist' });
  const err = h('div', { class: 'form-error', role: 'alert' });
  const progress = h('div', { class: 'field-hint' });
  const submit = h('button', { class: 'btn accent block', type: 'submit', text: 'Import' });
  let cancelled = false;

  const form = h('form', {
    class: 'form',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      const text = source.value;
      if (/open\.spotify\.com|music\.apple\.com|deezer\.com|soundcloud\.com/.test(text)) {
        err.textContent = 'Links from Spotify, Apple Music, Deezer and SoundCloud can\'t be read yet. Paste the songs as "Artist - Title" lines instead.';
        return;
      }
      submit.disabled = true;
      submit.innerHTML = I.spin;
      try {
        const listId = youtubePlaylistId(text);
        if (listId) {
          const d = await invoke('yt_playlist', { id: listId });
          const tracks = d.tracks.map(trackFromYt).map(snapshotTrack);
          if (!tracks.length) throw new Error('That playlist is empty, or private.');
          closeModal();
          addPlaylist({ id: newPlaylistId(), name: name.value.trim() || d.name, cover: d.cover, source: `youtube:${d.id}`, tracks });
          toast(`Imported ${plural(tracks.length, 'song')}`);
          return;
        }
        const lines = songLines(text);
        if (!lines.length) throw new Error('Paste a YouTube playlist link, or songs as "Artist - Title", one per line.');
        const tracks = [];
        const missing = [];
        for (const [i, line] of lines.entries()) {
          if (cancelled) return;
          progress.textContent = `Finding ${i + 1} of ${lines.length}: ${line}`;
          try {
            const r = await invoke('yt_search', { query: line });
            const best = r.tracks.find((t) => !t.video) || r.tracks[0];
            if (best) tracks.push(snapshotTrack(trackFromYt(best))); else missing.push(line);
          } catch {
            missing.push(line);
          }
        }
        if (!tracks.length) throw new Error('None of those songs were found on YouTube Music.');
        closeModal();
        addPlaylist({ id: newPlaylistId(), name: name.value.trim() || 'Imported playlist', source: 'list', tracks, missing });
        toast(missing.length ? `Imported ${plural(tracks.length, 'song')}, ${missing.length} not found` : `Imported ${plural(tracks.length, 'song')}`);
      } catch (e2) {
        err.textContent = String(e2.message || e2);
        progress.textContent = '';
        submit.disabled = false;
        submit.textContent = 'Import';
      }
    },
  },
    field('Playlist link or songs', source, 'A YouTube or YouTube Music playlist link, or songs as "Artist - Title", one per line. Each song is matched on YouTube Music.'),
    field('Name', name, 'Optional. A link keeps its playlist\'s name.'),
    progress,
    err,
    submit);

  openModal('Import a playlist', form);
  // Stop matching if the window is closed part way.
  const box = $('modal');
  const obs = new MutationObserver(() => { if (box.hidden) { cancelled = true; obs.disconnect(); } });
  obs.observe(box, { attributes: true, attributeFilter: ['hidden'] });
}
