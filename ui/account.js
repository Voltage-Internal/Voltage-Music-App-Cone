'use strict';
// Accounts: sign-in, profiles, friends, and sharing what you're playing.
//
// Loaded before app.js and declares functions only, so nothing here runs until app.js calls
// accountStart(). Every server call goes through Rust commands (account_*); the page never sees
// the session token.

const USERNAME_RE = /^[a-z0-9_.]{3,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Base URL of the voltage:// protocol, built by hand so `img/<name>` isn't percent-encoded. */
function voltageBase() {
  return window.__TAURI__.core.convertFileSrc('x', 'voltage').replace(/x$/, '');
}
const imgUrl = (name) => (name ? `${voltageBase()}img/${name}` : null);

function initials(name) {
  return (name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
}

function avatarEl(p, cls = '') {
  const el = h('div', { class: `avatar ${cls}` });
  const fallback = () => {
    el.textContent = initials(p?.display_name || p?.username);
    el.style.background = p?.accent || '#3a3a46';
  };
  if (p?.avatar) {
    const img = h('img', { src: imgUrl(p.avatar), alt: '', draggable: 'false' });
    img.addEventListener('error', () => { img.remove(); fallback(); });
    el.append(img);
  } else {
    fallback();
  }
  return el;
}

// ---------------------------------------------------------------------------
// State and startup
// ---------------------------------------------------------------------------

async function accountStart() {
  S.account = { server: null, me: null, ready: false };
  S.friends = null;
  try {
    const saved = load('server', null);
    if (saved) await invoke('account_set_server', { url: saved });
    const [server, hasSession] = await invoke('account_server');
    S.account.server = server;
    S.account.hasSession = hasSession;
    S.account.me = server ? await invoke('account_me') : null;
  } catch (e) {
    console.warn('account:', e);
  }
  S.account.ready = true;
  updateAccountButton();
  requireAccount();
  if (S.account.me) { refreshFriends(); syncLibrary(); }
  // Pick up likes and playlists changed on your other devices.
  setInterval(() => { if (S.account.me) syncLibrary(); }, 120_000);
  // Friend requests and who's listening change on their own; check once a minute.
  setInterval(() => { if (S.account.me) refreshFriends(); }, 60_000);
  // While music plays, re-announce it every few minutes so friends don't see it go stale.
  setInterval(() => { if (S.account.me && S.pb.playing && S.current) sendPresence(true); }, 4 * 60_000);
  if (['home', 'settings', 'friends', 'profile'].includes(S.view.name)) render();
}

function updateAccountButton() {
  const btn = $('rail-account');
  if (!btn) return;
  const me = S.account?.me;
  btn.replaceChildren(me ? avatarEl(me, 'sm') : h('span', { html: I.user }), h('span', { class: 'rail-label', text: me ? me.display_name : 'Sign in' }));
  btn.title = me ? `${me.display_name} (@${me.username})` : 'Sign in';
  btn.setAttribute('aria-label', btn.title);
  const pending = S.friends?.incoming?.length || 0;
  $('rail-friends-dot').hidden = pending === 0;
}

async function refreshFriends() {
  try {
    S.friends = await invoke('account_friends');
  } catch (e) {
    S.friends = S.friends || { friends: [], incoming: [], outgoing: [] };
    if (!S.account.me) return;
  }
  updateAccountButton();
  if (S.view.name === 'friends') fillFriends();
}

function signedOut() {
  S.account.me = null;
  S.account.hasSession = false;
  S.friends = null;
  updateAccountButton();
  render();
  requireAccount();
}

// Voltage needs an account. With no sign-in, the sign-up window opens and can't be closed.
// Someone with a saved session whose server is briefly unreachable isn't locked out.
function requireAccount() {
  if (!S.account?.ready || !S.account.server || S.account.me || S.account.hasSession) return;
  openAuth('create', { locked: true });
}

// ---------------------------------------------------------------------------
// Presence: tell friends what's playing
// ---------------------------------------------------------------------------

let presenceTimer;
let lastPresenceKey = null;
/** Called on every track change. Waits a moment so skipping through songs sends one update. */
function sendPresence(force = false) {
  if (!S.account?.me) return;
  clearTimeout(presenceTimer);
  presenceTimer = setTimeout(() => {
    const t = S.current;
    const key = t?.key ?? null;
    if (!force && key === lastPresenceKey) return;
    lastPresenceKey = key;
    const track = t
      ? {
          kind: t.kind, id: t.kind === 'yt' ? t.id : '', title: t.title, artist: t.artist || '', cover: t.kind === 'yt' ? t.cover : null,
          position_ms: Math.max(0, Math.round(currentPositionMs())), paused: !S.pb.playing && !S.pb.loading,
        }
      : null;
    invoke('account_now_playing', { track }).catch(() => {});
  }, force ? 0 : 2500);
}

// ---------------------------------------------------------------------------
// Listen along: join a friend's song at their second, and follow them when it changes
// ---------------------------------------------------------------------------

/** Where the friend is now: their position when they sent it, plus how long ago that was. */
const friendPositionMs = (np) => np.position_ms + (np.paused ? 0 : np.age_ms || 0);

function listenAlong(username, np) {
  const t = trackFromPresence(np);
  if (!t) return;
  S.along = { username, key: t.key };
  playTracks([t], 0, { along: true });
  S.pendingSeek = { key: t.key, ms: friendPositionMs(np), at: performance.now(), paused: np.paused };
  updateAlongChip();
  toast(`Listening along with @${username}`);
}

function stopListeningAlong(quiet = false) {
  if (!S.along) return;
  const who = S.along.username;
  S.along = null;
  S.pendingSeek = null;
  updateAlongChip();
  if (!quiet) toast(`Stopped listening along with @${who}`);
}

function updateAlongChip() {
  const chip = $('along-chip');
  if (!chip) return;
  chip.hidden = !S.along;
  if (S.along) chip.textContent = `With @${S.along.username}`;
}

/** Called from the playback poll: seeks once a friend's song has loaded. */
function applyPendingSeek(pb) {
  const p = S.pendingSeek;
  if (!p || pb.current_key !== p.key || pb.loading || !pb.duration_ms) return;
  S.pendingSeek = null;
  // Loading took time; they kept playing meanwhile.
  const ms = Math.round(p.ms + (p.paused ? 0 : performance.now() - p.at));
  if (ms > 1500 && ms < pb.duration_ms - 2000) invoke('seek', { ms });
  if (p.paused && pb.playing) invoke('toggle');
}

// Check the friend every 10 seconds: a new song, a pause, or drift of more than 3 seconds.
setInterval(async () => {
  const a = S.along;
  if (!a || !S.account?.me) return;
  let p;
  try { p = await invoke('account_profile', { username: a.username }); } catch { return; }
  if (S.along !== a) return;
  const np = p.now_playing;
  const t = trackFromPresence(np);
  if (!t) { stopListeningAlong(true); toast(`@${a.username} stopped playing`); return; }
  if (t.key !== S.current?.key) { listenAlong(a.username, np); return; }
  if (np.paused !== !S.pb.playing && !S.pb.loading) invoke('toggle');
  const drift = Math.abs(friendPositionMs(np) - currentPositionMs());
  if (!np.paused && drift > 3000) invoke('seek', { ms: Math.round(friendPositionMs(np)) });
}, 10_000);

function trackFromPresence(np) {
  if (np?.kind !== 'yt' || !np.id) return null;
  return register({ key: `yt:${np.id}`, kind: 'yt', id: np.id, title: np.title, artist: np.artist, artistRef: null, album: null, albumRef: null, cover: np.cover, seed: np.id, duration_ms: 0 });
}

function sinceText(unix) {
  const mins = Math.max(0, Math.round((Date.now() / 1000 - unix) / 60));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  return `${Math.round(mins / 60)} hr ago`;
}

// ---------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------

/** A link that opens the Terms of Service or Privacy Policy in the browser. */
function legalLink(doc, text) {
  return h('button', { type: 'button', class: 'link accent-link', text, onclick: () => invoke('open_legal', { doc }).catch((e) => toast(String(e), true)) });
}

function openModal(title, body, { wide = false, locked = false } = {}) {
  const box = $('modal');
  S.modalLocked = locked;
  const card = h('div', { class: `modal${wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'modal-head' },
      h('h2', { text: title }),
      locked ? null : h('button', { class: 'icon-btn', html: I.close, 'aria-label': 'Close', onclick: closeModal })),
    body);
  box.replaceChildren(card);
  box.hidden = false;
  setTimeout(() => card.querySelector('input, textarea')?.focus(), 0);
}

function closeModal() {
  S.modalLocked = false;
  $('modal').hidden = true;
  $('modal').replaceChildren();
}

function field(label, input, hint) {
  return h('label', { class: 'field' }, h('span', { class: 'field-label', text: label }), input, hint ? h('span', { class: 'field-hint', text: hint }) : null);
}

// ---------------------------------------------------------------------------
// Sign in / create account
// ---------------------------------------------------------------------------

function openAuth(mode = 'signin', { locked = false } = {}) {
  const needsServer = !S.account.server;
  const server = h('input', { type: 'url', placeholder: 'https://voltage.example.com', value: S.account.server || '', spellcheck: 'false' });
  const username = h('input', { type: 'text', autocomplete: 'username', spellcheck: 'false', maxlength: '20' });
  const display = h('input', { type: 'text', maxlength: '32', placeholder: 'How your name appears' });
  const email = h('input', { type: 'email', autocomplete: 'email', spellcheck: 'false', maxlength: '254', placeholder: 'you@example.com' });
  const password = h('input', { type: 'password', autocomplete: mode === 'signin' ? 'current-password' : 'new-password', maxlength: '128' });
  const err = h('div', { class: 'form-error', role: 'alert' });
  const submit = h('button', { class: 'btn accent block', type: 'submit', text: mode === 'signin' ? 'Sign in' : 'Create account' });

  username.addEventListener('input', () => { username.value = username.value.toLowerCase().replace(/\s/g, ''); });

  const form = h('form', {
    class: 'form',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      const u = username.value.trim();
      if (!USERNAME_RE.test(u)) { err.textContent = 'Usernames are 3 to 20 characters: lowercase letters, numbers, _ and .'; return; }
      if (mode === 'create' && !EMAIL_RE.test(email.value.trim())) { err.textContent = 'Add a valid email address.'; return; }
      if (password.value.length < 8) { err.textContent = 'Use at least 8 characters for your password.'; return; }
      submit.disabled = true;
      submit.innerHTML = I.spin;
      try {
        if (needsServer) {
          await invoke('account_set_server', { url: server.value });
          save('server', server.value.trim());
          S.account.server = server.value.trim().replace(/\/+$/, '');
        }
        S.account.me = mode === 'signin'
          ? await invoke('account_login', { username: u, password: password.value })
          : await invoke('account_register', { username: u, password: password.value, displayName: display.value.trim() || null, email: email.value.trim() });
        S.account.hasSession = true;
        closeModal();
        toast(mode === 'signin' ? `Signed in as @${S.account.me.username}` : `Welcome to Voltage, ${S.account.me.display_name}`);
        updateAccountButton();
        refreshFriends();
        syncLibrary();
        sendPresence(true);
        render();
      } catch (e2) {
        err.textContent = String(e2);
        submit.disabled = false;
        submit.textContent = mode === 'signin' ? 'Sign in' : 'Create account';
      }
    },
  },
    needsServer ? field('Server address', server, 'Ask whoever runs your Voltage server for this.') : null,
    field('Username', username),
    mode === 'create' ? field('Email', email, 'Needed to create an account. It stays private.') : null,
    mode === 'create' ? field('Display name', display, 'Optional. You can change it later.') : null,
    field('Password', password, mode === 'create' ? 'At least 8 characters.' : null),
    err,
    mode === 'create' ? h('div', { class: 'field-hint' }, 'By creating an account you agree to the ', legalLink('terms', 'Terms of Service'), ' and ', legalLink('privacy', 'Privacy Policy'), '.') : null,
    submit,
    h('div', { class: 'form-switch' },
      mode === 'signin' ? 'New to Voltage? ' : 'Already have an account? ',
      h('button', { type: 'button', class: 'link accent-link', text: mode === 'signin' ? 'Create an account' : 'Sign in', onclick: () => openAuth(mode === 'signin' ? 'create' : 'signin', { locked }) })));

  openModal(mode === 'signin' ? 'Sign in to Voltage' : 'Create your account', form, { locked });
}

function openChangePassword() {
  const current = h('input', { type: 'password', autocomplete: 'current-password', maxlength: '128' });
  const next = h('input', { type: 'password', autocomplete: 'new-password', maxlength: '128' });
  const err = h('div', { class: 'form-error', role: 'alert' });
  const submit = h('button', { class: 'btn accent block', type: 'submit', text: 'Change password' });
  const form = h('form', {
    class: 'form',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      if (next.value.length < 8) { err.textContent = 'Use at least 8 characters for your password.'; return; }
      submit.disabled = true;
      try {
        await invoke('account_change_password', { current: current.value, new: next.value });
        closeModal();
        toast('Password changed. Your other devices are signed out.');
      } catch (e2) {
        err.textContent = String(e2.message || e2);
        submit.disabled = false;
      }
    },
  },
    field('Current password', current),
    field('New password', next, 'At least 8 characters.'),
    err,
    submit);
  openModal('Change password', form);
}

async function signOut() {
  sendPresenceClear();
  await invoke('account_logout').catch(() => {});
  toast('Signed out');
  signedOut();
}

function sendPresenceClear() {
  clearTimeout(presenceTimer);
  lastPresenceKey = null;
  invoke('account_now_playing', { track: null }).catch(() => {});
}

// ---------------------------------------------------------------------------
// Profile page
// ---------------------------------------------------------------------------

function openProfile(username) {
  go('profile', username || S.account?.me?.username || null);
}

function viewProfile() {
  if (!S.account?.ready) return loadingBlock();
  if (!S.account.server) return accountNeedsServer();
  const username = S.view.arg;
  if (!username) return accountSignInPrompt('Sign in to see your profile.');
  const isMe = S.account.me?.username === username;
  // Your own profile renders straight from what we have; others are fetched each visit,
  // since what they're playing changes.
  if (isMe) return profilePage(S.account.me);
  const wrap = h('div', null, loadingBlock());
  const viewAtStart = S.view;
  invoke('account_profile', { username })
    .then((p) => { if (S.view === viewAtStart) wrap.replaceChildren(...profilePage(p)); })
    .catch((e) => { if (S.view === viewAtStart) wrap.replaceChildren(errorBlock(String(e), () => render())); });
  return wrap;
}

function profilePage(p) {
  const banner = p.banner
    ? h('div', { class: 'profile-banner', style: `background-image:url("${imgUrl(p.banner)}")` })
    : h('div', { class: 'profile-banner', style: `background:linear-gradient(135deg, ${p.accent}, #121218 85%)` });
  setAmbient(p.banner ? imgUrl(p.banner) : null, p.username);

  const actions = h('div', { class: 'profile-actions' });
  const rel = p.relation;
  if (rel === 'me') {
    actions.append(h('button', { class: 'btn', onclick: openEditProfile }, 'Edit profile'));
  } else if (S.account.me) {
    const act = async (add) => {
      try {
        const updated = await invoke('account_friend', { username: p.username, add });
        refreshFriends();
        render();
        if (updated.relation === 'friend' && add) toast(`You and ${p.display_name} are friends`);
      } catch (e) { toast(String(e), true); }
    };
    if (rel === 'none') actions.append(h('button', { class: 'btn accent', onclick: () => act(true) }, h('span', { html: I.plus }), 'Add friend'));
    if (rel === 'outgoing') actions.append(h('button', { class: 'btn', onclick: () => act(false) }, 'Cancel request'));
    if (rel === 'incoming') actions.append(
      h('button', { class: 'btn accent', onclick: () => act(true) }, 'Accept request'),
      h('button', { class: 'btn', onclick: () => act(false) }, 'Decline'));
    if (rel === 'friend') actions.append(h('button', { class: 'btn', onclick: () => act(false) }, 'Remove friend'));
  }

  const joined = new Date(p.created_at * 1000).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const np = p.now_playing;
  const npTrack = trackFromPresence(np);

  return [
    h('div', { class: 'profile' },
      banner,
      h('div', { class: 'profile-head' },
        avatarEl(p, 'xl'),
        h('div', { class: 'profile-names' },
          h('div', { class: 'profile-display', text: p.display_name }),
          h('div', { class: 'profile-meta' },
            h('span', { text: `@${p.username}` }),
            h('span', { text: plural(p.friends, 'friend') }),
            h('span', { text: `Joined ${joined}` }))),
        actions),
      p.bio ? h('div', { class: 'profile-bio', text: p.bio }) : null,
      np ? h('div', { class: 'listening-card' },
        coverEl(np.cover, np.id || np.title),
        h('div', { class: 'listening-text' },
          h('div', { class: 'listening-label' }, h('span', { class: 'live-dot' }), rel === 'me' ? 'You\'re listening to' : 'Listening now'),
          h('div', { class: 'track-title', text: np.title }),
          h('div', { class: 'track-artist', text: np.artist })),
        npTrack && rel !== 'me' ? h('button', { class: 'play-btn', html: I.play, 'aria-label': `Listen along with ${p.display_name}`, onclick: () => listenAlong(p.username, np) }) : null) : null),
    rel === 'me' && S.friends?.friends?.length
      ? section('Friends', h('div', { class: 'row-scroll' }, S.friends.friends.map(friendCard)))
      : null,
  ].flat().filter(Boolean);
}

function friendCard(f) {
  return h('div', { class: 'card friend-card', tabindex: '0', onclick: () => openProfile(f.username), onkeydown: (e) => { if (e.key === 'Enter') openProfile(f.username); } },
    h('div', { class: 'card-art' }, avatarEl(f, 'card')),
    h('div', { class: 'card-title', text: f.display_name }),
    h('div', { class: 'card-sub', text: f.now_playing ? `▶ ${f.now_playing.title}` : `@${f.username}` }));
}

// ---------------------------------------------------------------------------
// Edit profile
// ---------------------------------------------------------------------------

function readFileBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(new Error('Couldn\'t read that file.'));
    r.readAsDataURL(file);
  });
}

function openEditProfile() {
  const me = S.account.me;
  const display = h('input', { type: 'text', value: me.display_name, maxlength: '32' });
  const bio = h('textarea', { maxlength: '300', rows: '4', placeholder: 'Say something about your taste in music' });
  bio.value = me.bio;
  const count = h('span', { class: 'field-hint', text: `${me.bio.length}/300` });
  bio.addEventListener('input', () => { count.textContent = `${bio.value.length}/300`; });
  const accent = h('input', { type: 'color', value: me.accent });
  const err = h('div', { class: 'form-error', role: 'alert' });

  const preview = h('div', { class: 'edit-preview' });
  const drawPreview = () => {
    const m = S.account.me;
    preview.replaceChildren(
      m.banner ? h('div', { class: 'profile-banner small', style: `background-image:url("${imgUrl(m.banner)}")` })
        : h('div', { class: 'profile-banner small', style: `background:linear-gradient(135deg, ${accent.value}, #121218 85%)` }),
      avatarEl(m, 'lg'));
  };
  drawPreview();
  accent.addEventListener('input', drawPreview);

  const picker = (slot, label, maxMb) => {
    const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', hidden: true });
    const btn = h('button', { type: 'button', class: 'btn', text: label, onclick: () => input.click() });
    input.addEventListener('change', async () => {
      const file = input.files[0];
      input.value = '';
      if (!file) return;
      if (file.size > maxMb * 1024 * 1024) { err.textContent = `That image is over ${maxMb} MB.`; return; }
      err.textContent = '';
      btn.disabled = true;
      btn.innerHTML = I.spin;
      try {
        S.account.me = await invoke('account_upload', { slot, data: await readFileBase64(file) });
        drawPreview();
        updateAccountButton();
      } catch (e) {
        err.textContent = String(e);
      } finally {
        btn.disabled = false;
        btn.textContent = label;
      }
    });
    return [btn, input];
  };

  const saveBtn = h('button', { class: 'btn accent', type: 'submit', text: 'Save' });
  const form = h('form', {
    class: 'form',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      if (!display.value.trim()) { err.textContent = 'Display name can\'t be empty.'; return; }
      saveBtn.disabled = true;
      try {
        S.account.me = await invoke('account_update', { update: { display_name: display.value.trim(), bio: bio.value, accent: accent.value } });
        closeModal();
        updateAccountButton();
        toast('Profile saved');
        render();
      } catch (e2) {
        err.textContent = String(e2);
        saveBtn.disabled = false;
      }
    },
  },
    preview,
    h('div', { class: 'edit-images' }, ...picker('avatar', 'Change photo', 4), ...picker('banner', 'Change banner', 8)),
    field('Display name', display),
    h('label', { class: 'field' }, h('span', { class: 'field-label', text: 'Bio' }), bio, count),
    h('label', { class: 'field inline' }, h('span', { class: 'field-label', text: 'Accent colour' }), accent, h('span', { class: 'field-hint', text: 'Shows on your banner when you have no banner image.' })),
    err,
    h('div', { class: 'form-row' }, h('button', { type: 'button', class: 'btn', text: 'Cancel', onclick: closeModal }), saveBtn));

  openModal('Edit profile', form, { wide: true });
}

// ---------------------------------------------------------------------------
// Friends view
// ---------------------------------------------------------------------------

function accountNeedsServer() {
  return h('div', { class: 'empty' },
    h('h2', { text: 'Connect to a Voltage server' }),
    h('div', { text: 'Profiles and friends live on a Voltage server. Add its address in Settings.' }),
    h('button', { class: 'btn accent', style: 'margin-top:16px', onclick: () => go('settings') }, 'Open Settings'));
}

function accountSignInPrompt(msg) {
  return h('div', { class: 'empty' },
    h('h2', { text: msg }),
    h('div', { class: 'form-row center', style: 'margin-top:16px' },
      h('button', { class: 'btn accent', onclick: () => openAuth('signin') }, 'Sign in'),
      h('button', { class: 'btn', onclick: () => openAuth('create') }, 'Create account')));
}

function viewFriends() {
  if (!S.account?.ready) return loadingBlock();
  if (!S.account.server) return accountNeedsServer();
  if (!S.account.me) return accountSignInPrompt('Sign in to see what your friends are playing');

  const input = h('input', { type: 'text', placeholder: 'Add a friend by username', spellcheck: 'false', maxlength: '21' });
  const add = h('form', {
    class: 'add-friend',
    onsubmit: async (e) => {
      e.preventDefault();
      const name = input.value.trim().replace(/^@/, '').toLowerCase();
      if (!name) return;
      try {
        const p = await invoke('account_friend', { username: name, add: true });
        input.value = '';
        toast(p.relation === 'friend' ? `You and ${p.display_name} are friends` : `Friend request sent to ${p.display_name}`);
        refreshFriends();
      } catch (e2) { toast(String(e2), true); }
    },
  }, h('span', { html: I.user }), input, h('button', { class: 'btn accent', type: 'submit', text: 'Add' }));

  setTimeout(fillFriends, 0);
  if (!S.friends) refreshFriends();
  return [h('div', { class: 'page-title', text: 'Friends' }), add, h('div', { id: 'friends-body' }, S.friends ? null : loadingBlock())];
}

function fillFriends() {
  const box = $('friends-body');
  if (!box || !S.friends) return;
  const { friends, incoming, outgoing } = S.friends;
  const act = (username, add) => async (e) => {
    e.stopPropagation();
    try { await invoke('account_friend', { username, add }); refreshFriends(); } catch (err) { toast(String(err), true); }
  };
  const row = (p, extra) => h('div', { class: 'friend-row', tabindex: '0', onclick: () => openProfile(p.username) },
    avatarEl(p, 'md'),
    h('div', { class: 'friend-text' },
      h('div', { class: 'track-title', text: p.display_name }),
      p.now_playing
        ? h('div', { class: 'friend-np' }, h('span', { class: 'live-dot' }), `${p.now_playing.title} · ${p.now_playing.artist}`, h('span', { class: 'muted', text: ` · ${sinceText(p.now_playing.since)}` }))
        : h('div', { class: 'track-artist', text: `@${p.username}` })),
    extra);

  const out = [];
  if (incoming.length) {
    out.push(...section(`Requests · ${incoming.length}`, h('div', { class: 'friend-list' }, incoming.map((p) => row(p, h('div', { class: 'form-row' },
      h('button', { class: 'btn accent small', onclick: act(p.username, true) }, 'Accept'),
      h('button', { class: 'btn small', onclick: act(p.username, false) }, 'Decline')))))));
  }
  const listening = friends.filter((f) => f.now_playing);
  if (listening.length) {
    out.push(...section('Listening now', h('div', { class: 'friend-list' }, listening.map((p) => {
      const t = trackFromPresence(p.now_playing);
      return row(p, t ? h('button', { class: 'icon-btn', html: I.play, 'aria-label': `Listen along with ${p.display_name}`, onclick: (e) => { e.stopPropagation(); listenAlong(p.username, p.now_playing); } }) : null);
    }))));
  }
  // Friends who are listening are already above.
  const others = friends.filter((f) => !f.now_playing);
  if (others.length || !friends.length) out.push(...section(listening.length ? 'Not listening' : 'Friends', others.length
    ? h('div', { class: 'friend-list' }, others.map((p) => row(p, null)))
    : h('div', { class: 'empty small', text: 'Add someone by their username to see what they play' })));
  if (outgoing.length) {
    out.push(...section('Sent requests', h('div', { class: 'friend-list' }, outgoing.map((p) => row(p, h('button', { class: 'btn small', onclick: act(p.username, false) }, 'Cancel'))))));
  }
  box.replaceChildren(...out);
}

// ---------------------------------------------------------------------------
// Settings card
// ---------------------------------------------------------------------------

function accountSettingsCard() {
  const server = h('input', { type: 'url', value: load('server', '') || '', placeholder: 'https://voltage.example.com', spellcheck: 'false' });
  const me = S.account?.me;
  return h('div', { class: 'settings-card' },
    h('h3', { text: 'Account' }),
    me
      ? h('div', { class: 'account-row' }, avatarEl(me, 'md'),
          h('div', { class: 'friend-text' }, h('div', { class: 'track-title', text: me.display_name }), h('div', { class: 'track-artist', text: `@${me.username}` })),
          h('button', { class: 'btn', onclick: () => openProfile() }, 'View profile'),
          h('button', { class: 'btn', onclick: openChangePassword }, 'Change password'),
          h('button', { class: 'btn', onclick: signOut }, 'Sign out'))
      : h('div', { class: 'form-row' },
          h('button', { class: 'btn accent', onclick: () => openAuth('signin') }, 'Sign in'),
          h('button', { class: 'btn', onclick: () => openAuth('create') }, 'Create account')),
    // Installers ship with the voltage server built in, so the address only matters to people
    // running their own. Empty and saved means back to the built-in server.
    h('details', { class: 'server-details', open: !S.account?.server },
      h('summary', { text: 'Use a different server' }),
      h('p', { text: 'Your account, profile and friends are stored on this server. Leave it empty for the voltage server.' }),
      h('form', {
        class: 'folder-form',
        onsubmit: async (e) => {
          e.preventDefault();
          try {
            await invoke('account_set_server', { url: server.value });
            save('server', server.value.trim());
            [S.account.server, S.account.hasSession] = await invoke('account_server');
            S.friends = null;
            S.account.me = S.account.server ? await invoke('account_me').catch(() => null) : null;
            updateAccountButton();
            toast('Server saved');
            render();
          } catch (err) { toast(String(err), true); }
        },
      }, server, h('button', { class: 'btn', type: 'submit', text: 'Save' }))));
}

function wireAccount() {
  $('along-chip').addEventListener('click', () => stopListeningAlong());
  $('rail-account').addEventListener('click', () => {
    if (!S.account?.ready) return;
    if (S.account.me) openProfile();
    else if (!S.account.server) go('settings');
    else openAuth('signin');
  });
  $('modal').addEventListener('mousedown', (e) => { if (e.target === $('modal') && !S.modalLocked) closeModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('modal').hidden) { e.stopImmediatePropagation(); if (!S.modalLocked) closeModal(); }
  }, true);
}
