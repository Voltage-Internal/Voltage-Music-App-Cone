'use strict';
// Liked songs, playlists and recent plays are saved with your account, so they follow you to
// every device you sign in on (and survive a reinstall). This PC keeps a copy for speed.
//
// The server keeps one library per account with a version number. Saving from an older version
// is refused with the current library, which is merged and saved again, so two devices never
// overwrite each other. Merging works item by item using times: the newer like, playlist edit or
// play wins, and unliking a song or deleting a playlist is remembered (in `removed`) so the other
// device's copy doesn't bring it back.

const LIB_PUSH_DELAY = 2500;
const TOMBSTONE_DAYS = 180;
const libSync = { timer: 0, pushing: false, again: false };

/** Times for likes and removals, kept beside the liked songs themselves. */
const likedAt = () => (S.likedAt ||= load('likedAt', {}));
const libRemoved = () => (S.libRemoved ||= load('libRemoved', {}));

function noteLiked(key, on) {
  const now = Date.now();
  if (on) { likedAt()[key] = now; delete libRemoved()[`like:${key}`]; }
  else { delete likedAt()[key]; libRemoved()[`like:${key}`] = now; }
  save('likedAt', likedAt());
  save('libRemoved', libRemoved());
}

function notePlaylistDeleted(id) {
  libRemoved()[`pl:${id}`] = Date.now();
  save('libRemoved', libRemoved());
}

/** This PC's library, in the shape the server stores (see forServer for what isn't sent). */
function localLibrary() {
  return {
    liked: [...S.liked.values()].map((t) => ({ t, at: likedAt()[t.key] || 0 })),
    playlists: playlists().map((p) => ({ ...p, updatedAt: p.updatedAt || 0 })),
    recent: S.recent.map((r) => ({ ...r, at: r.at || 0 })),
    removed: { ...libRemoved() },
  };
}

const isLocalSong = (t) => t?.kind === 'local';

/** What's saved to the account: everything but songs from this PC's own files, whose keys are file paths. */
function forServer(lib) {
  return {
    liked: lib.liked.filter((x) => !isLocalSong(x.t)),
    playlists: lib.playlists.map((p) => ({ ...p, tracks: p.tracks.filter((t) => !isLocalSong(t)) })),
    recent: lib.recent.filter((r) => !isLocalRecent(r)),
    removed: Object.fromEntries(Object.entries(lib.removed).filter(([k]) => /^(pl|like:yt|like:sc):/.test(k))),
  };
}
const isLocalRecent = (r) => isLocalSong(r.song) || String(r.ref).startsWith('local:');

/** Puts this PC's own files back where they were in a playlist that came from the server. */
function withLocalSongs(p, mine) {
  if (!mine || p === mine) return p;
  const tracks = [...p.tracks];
  mine.tracks.forEach((t, i) => {
    if (isLocalSong(t) && !tracks.some((x) => x.key === t.key)) tracks.splice(i, 0, t);
  });
  return { ...p, tracks };
}

/** Combines two libraries item by item; the later change to each item wins. */
function mergeLibraries(a, b) {
  const removed = { ...(a?.removed || {}) };
  for (const [k, at] of Object.entries(b?.removed || {})) removed[k] = Math.max(removed[k] || 0, at);
  const cutoff = Date.now() - TOMBSTONE_DAYS * 86_400_000;
  for (const k of Object.keys(removed)) if (removed[k] < cutoff) delete removed[k];

  const newest = (lists, keyOf, timeOf) => {
    const out = new Map();
    for (const item of lists.flat()) {
      const k = keyOf(item), prev = out.get(k);
      if (k && (!prev || timeOf(item) > timeOf(prev))) out.set(k, item);
    }
    return [...out.values()];
  };
  const liked = newest([a?.liked || [], b?.liked || []], (x) => x.t?.key, (x) => x.at || 0)
    .filter((x) => !((removed[`like:${x.t.key}`] || 0) > (x.at || 0)))
    .sort((x, y) => (x.at || 0) - (y.at || 0));
  // Order playlists as `b` (this PC) has them, with ones only on the other side first.
  const order = new Map((b?.playlists || []).map((p, i) => [p.id, i]));
  const playlists = newest([a?.playlists || [], b?.playlists || []], (p) => p.id, (p) => p.updatedAt || 0)
    .filter((p) => !((removed[`pl:${p.id}`] || 0) > (p.updatedAt || 0)))
    .sort((x, y) => (order.get(x.id) ?? -1) - (order.get(y.id) ?? -1))
    .map((p) => withLocalSongs(p, b?.playlists?.find((x) => x.id === p.id)));
  const recent = newest([a?.recent || [], b?.recent || []], (r) => r.ref, (r) => r.at || 0)
    .sort((x, y) => (y.at || 0) - (x.at || 0));
  // 20 of each: counting local plays against the shared list would make two PCs keep undoing each other.
  const shared = new Set(recent.filter((r) => !isLocalRecent(r)).slice(0, 20));
  const own = new Set(recent.filter(isLocalRecent).slice(0, 20));
  return { liked, playlists, recent: recent.filter((r) => shared.has(r) || own.has(r)), removed };
}

/** Replaces this PC's library with `lib` and redraws what shows it. */
function applyLibrary(lib) {
  S.liked = new Map(lib.liked.map((x) => [x.t.key, x.t]));
  S.likedAt = Object.fromEntries(lib.liked.map((x) => [x.t.key, x.at || 0]));
  S.playlists = lib.playlists;
  S.recent = lib.recent;
  S.libRemoved = lib.removed;
  save('likedTracks', [...S.liked.values()]);
  save('likedAt', S.likedAt);
  save('playlists', S.playlists);
  save('recentPlays', S.recent);
  save('libRemoved', S.libRemoved);
  renderSidebar();
  updateLikeButtons();
  if (['home', 'library', 'liked', 'playlist'].includes(S.view.name)) render();
}

const sameLibrary = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Called on sign-in and at startup. A library left on this PC by a different account is set
 * aside, on this PC as well since its local songs aren't saved with the account; one from this account, or from before accounts saved
 * libraries, is merged in.
 */
async function syncLibrary() {
  const me = S.account?.me;
  if (!me) return;
  try {
    const doc = await invoke('account_library');
    const owner = load('libOwner', null);
    let local = localLibrary();
    if (owner && owner !== me.username) {
      save(`libAside.${owner}`, local);
      local = load(`libAside.${me.username}`, { liked: [], playlists: [], recent: [], removed: {} });
    }
    const merged = mergeLibraries(doc.data, local);
    save('libOwner', me.username);
    save('libVersion', doc.version);
    if (!sameLibrary(merged, localLibrary())) applyLibrary(merged);
    if (!doc.data || !sameLibrary(forServer(merged), doc.data)) await pushLibrary();
  } catch (e) {
    console.warn('library sync:', e);
  }
}

/** Something in the library changed: save it to the account shortly. */
function libraryChanged() {
  if (!S.account?.me) return;
  clearTimeout(libSync.timer);
  libSync.timer = setTimeout(pushLibrary, LIB_PUSH_DELAY);
}

async function pushLibrary() {
  if (!S.account?.me || load('libOwner', null) !== S.account.me.username) return;
  if (libSync.pushing) { libSync.again = true; return; }
  libSync.pushing = true;
  try {
    let data = localLibrary();
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await invoke('account_save_library', { baseVersion: load('libVersion', 0), data: forServer(data) });
      if (res.result === 'saved') { save('libVersion', res.version); break; }
      // Another device saved first: merge its library in and try again on top of it.
      save('libVersion', res.current.version);
      data = mergeLibraries(res.current.data, localLibrary());
      applyLibrary(data);
    }
  } catch (e) {
    console.warn('library save:', e);
    if (/too big/i.test(String(e))) toast(String(e), true);
  } finally {
    libSync.pushing = false;
    if (libSync.again) { libSync.again = false; libraryChanged(); }
  }
}
