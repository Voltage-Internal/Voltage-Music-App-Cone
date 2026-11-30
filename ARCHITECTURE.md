# Voltage Player architecture

Voltage Player is a desktop music player for the voltage Discord server. People stream from the
YouTube Music catalogue, keep a profile, and see what their friends play. The app and the server
are both written in Rust.

## Where the music comes from

Each copy of the app streams from YouTube Music over its own connection. Nobody running Voltage
hosts or relays music, and the account server never handles audio.

rustypipe supplies search, albums, artists and charts. yt-dlp looks up a stream URL for each
song; the app downloads that stream in 2 MB ranges and symphonia decodes it while the download
continues. Time-stamped lyrics come from LRCLIB, with YouTube Music's plain lyrics as the
fallback. The app also plays a folder of music on your PC.

Streaming this way breaks YouTube's Terms of Service for each copy of the app. YouTube also
changes its site from time to time, and streaming stops until yt-dlp catches up, so the app
updates its bundled yt-dlp once a day. The voltage team accepted that trade-off to give everyone
the full catalogue with nobody hosting music.

## Accounts

The account server in `server/` keeps accounts, profiles and friendships in one SQLite file, and
stores uploaded avatars and banners in a folder beside it.

The server hashes each password with Argon2id and keeps only the hash. Signing in returns a
random 32-byte token, and the server stores only the token's SHA-256 hash, so a copy of the
database can't be used to sign in as anyone. The app keeps the token in the system's password
store: Credential Manager on Windows, Keychain on macOS, the Secret Service on Linux.

New accounts need an email, which stays private and is never shown on a profile. One address
gets 20 sign-in attempts a minute and 240 requests a minute overall, and ten wrong passwords
lock an account for 15 minutes whatever address they come from.

Uploads are typed by their first bytes, not by what the upload claims to be. The server accepts
PNG, JPEG, GIF and WebP, up to 4 MB for avatars and 8 MB for banners, and saves each file under
a random name.

Your friends see what you play and strangers see nothing. For a local file, friends get the
title and artist; the file's path stays on your PC.

The app sends all account requests from its Rust side. The page's content security policy can
then stay locked down without knowing the server's address, and JavaScript never sees the token.

## Hosting the server

The server listens on `127.0.0.1:8787` and sits behind a proxy on the same machine that gives it
a public HTTPS address: a Cloudflare Tunnel on a home PC, or Caddy on a cloud server. The server
trusts the proxy's client-address header only on connections from localhost.

| Where | Cost | Catch |
|---|---|---|
| Your PC with a Cloudflare Tunnel | Free | Accounts go offline while your PC is off |
| An AWS EC2 t3.micro with Caddy (`scripts/aws/`) | About $13 a month after free credits | You keep it updated |

Music keeps working in both cases. Only sign-in, profiles and friends need the server.

## Listen along

Now playing carries your position and whether you're paused, and the server adds how long ago
each update arrived. A friend who presses play on your profile joins at your second, then the
app checks every 10 seconds and follows your song changes, pauses and seeks.

## Listening rooms (next)

A room shares which song is playing and how far into it everyone is. The server never sends audio
between people.

The server announces "YouTube track X, at 2:14, playing", and each client streams that track
itself and keeps in step. A guest with a local file plays their own copy if they have one.
Relaying audio from the host to guests would make the host a distributor; sending song ids
doesn't.

Clients keep a WebSocket open to the server, and the server holds the room's state. When the host
changes the song or its position, the server stamps the change with its clock and sends it out.
Each client measures the round trip and corrects for it, so a late joiner starts at the right
point. A client that drifts adjusts its playback rate a little, and seeks once it falls more than
two seconds behind.

## Stack

| Piece | Choice | Why |
|---|---|---|
| Desktop shell | Tauri 2 | Rust core with a web UI; builds a Windows installer |
| Catalogue | rustypipe | YouTube Music client in Rust. GPL-3.0 |
| Stream URLs | yt-dlp, run as a separate process | Keeps up with YouTube's player changes; rustypipe's own extraction fails at the moment |
| Downloads | reqwest, in 2 MB ranges | YouTube slows a single long request to playback speed |
| Throttling | `throttle.rs` | Spaces out requests to YouTube and caps them per minute |
| Decoding | symphonia, without rodio's wrapper | rodio's wrapper panics on the fragmented MP4 that YouTube serves |
| Audio output | rodio | Sends decoded audio to the speakers |
| Tags | lofty | Reads ID3, Vorbis and MP4 tags with embedded art |
| Server | axum on tokio | HTTP now, WebSockets for rooms next |
| Database | SQLite through rusqlite, compiled in | One file, with no database service to run |
| Passwords | argon2 | Memory-hard hashing |
| Token storage | keyring | Windows Credential Manager |
| Public access | Cloudflare Tunnel at home, Caddy on EC2 | Free HTTPS either way |

## Layout

```
Voltage Player/
  shared/    types used by both app and server, so the two can't disagree on a message
  app/       Tauri desktop app (Rust core)
  ui/        the interface: HTML, CSS and JavaScript
  server/    account server
  scripts/   fetch-yt-dlp.ps1, which downloads the yt-dlp build the installer bundles
```

## Build order

1. Player: YouTube Music streaming, local files, queue and controls (done)
2. Windows installer with yt-dlp bundled and updating itself (done)
3. Accounts: sign-up, profiles with avatars and banners, friends, now playing (done)
4. Listening rooms: WebSocket sync, join by code, reactions
5. Profile extras: top artists and recent plays

Each step leaves a working app, so you can use it between steps.
