# Voltage Player — Architecture

A desktop music player with accounts, customisable profiles, and listening rooms where
friends hear the same track in sync. Written in Rust.

## Where the music comes from

Every copy of the app streams from YouTube Music itself. Nobody running Voltage hosts or
relays music: there is no music server, and nothing is uploaded anywhere.

- **Catalogue** (search, albums, artists, charts, lyrics) comes from rustypipe.
- **Audio** comes from stream URLs that yt-dlp resolves, downloaded in ranged chunks and
  decoded with symphonia while the download continues.
- Your own files play alongside, from a folder you choose.

This breaks YouTube's Terms of Service for every copy, and it needs maintenance when YouTube
changes things (updating yt-dlp usually fixes it). That trade-off was made deliberately to give
everyone the full catalogue without anyone hosting music.

## The rule for rooms: sync, don't serve

A listening room syncs **what** is playing and **where** in the track. It never sends audio
from one person to another.

The server broadcasts "YouTube track X, position 2m14s, playing" and each client streams that
track itself and keeps aligned. For a local file, a client plays its own copy if it has one.
Relaying audio from the host to guests would make the host a distributor; syncing ids does not.

Cloudflare R2 is used only for avatars, profile banners and similar account images.

## Stack

| Piece | Choice | Why |
|---|---|---|
| Desktop shell | Tauri 2 | Rust core, web UI, produces a real Windows installer |
| Catalogue | `rustypipe` | Rust client for YouTube Music: search, albums, artists, charts, lyrics. GPL-3.0 |
| Stream URLs | yt-dlp (separate process) | Keeps up with YouTube's player changes; rustypipe's extraction currently fails |
| Downloads | `reqwest`, ranged 2 MB chunks | Single long requests are throttled to playback speed |
| Throttling | `throttle.rs` | Gap + per-minute ceiling on everything that reaches YouTube |
| Audio decode | `symphonia` (direct) | Handles AAC/MP3/FLAC/WAV/Vorbis; rodio's wrapper panics on fragmented MP4 |
| Audio output | `rodio` | Plays decoded samples, handles device selection |
| Tags | `lofty` | Reads ID3/Vorbis/MP4 tags and embedded art |
| Server | `axum` + `tokio` | Rust, WebSockets for rooms |
| Database | SQLite via `sqlx` | One file, no service to run, fine at this scale |
| Passwords | `argon2` | Memory-hard; never store or log the password itself |
| Sessions | Random opaque tokens in SQLite | Revocable, unlike stateless JWTs |
| Object storage | Cloudflare R2 via `aws-sdk-s3` | S3-compatible, zero egress fees |
| Public access | Cloudflare Tunnel | Free, no port forwarding, no static IP |

Server runs on the user's PC behind a Cloudflare Tunnel, so rooms work only while that
machine is on. Moving to a VPS later is a deploy change, not a code change.

## Layout

```
Voltage Player/
  shared/     types shared by app and server (room messages, API bodies)
  app/        Tauri desktop app (Rust core + web UI)
  server/     axum server: accounts, profiles, rooms
```

A Cargo workspace, so one `cargo build` covers all three and `shared` cannot drift
out of step between client and server.

## Room sync

Clients hold a WebSocket to the server. The server owns the truth about a room's state.

- Host actions (play, pause, seek, change track) go to the server, which rebroadcasts them.
- Every client applies the new state and corrects its own playback position.
- The server timestamps each update; clients estimate round-trip and compensate, so a late
  joiner lands at the right point rather than at the start.
- Tracks are identified by a content hash plus artist/title, so a client can tell whether its
  own copy is the same recording.

Drift correction nudges playback rate slightly rather than jumping, except when off by more
than about two seconds, where a seek is less jarring than a long pitch shift.

## Accounts

- Register with username, email and password. Password hashed with Argon2id, never stored
  or logged in the clear.
- Login returns an opaque session token, stored by the client in the OS credential store,
  not in a plain file.
- Every room and profile endpoint takes the token; the server resolves it to a user.
- Rate limit login attempts per account and per IP, so the tunnel's public address is not a
  free brute-force target.

Because the server will be reachable from the internet, treat it as hostile input: validate
every field, size-cap uploads, and never trust a client-supplied user id.

## Profiles

Public profile with avatar, banner, bio and modules (now playing, top artists, recent tracks).
Each module has its own visibility setting, so anything can be hidden without hiding the
profile. Images go to R2 with size and type limits enforced server-side.

## Build order

1. Player: YouTube Music streaming, local library, playback, queue, controls (done)
2. Windows installer via Tauri, bundling `yt-dlp.exe` and a small JavaScript runtime so friends
   don't need to install anything else
3. Accounts: server, database, register and login
4. Rooms: WebSocket sync, join by code, reactions
5. Profiles: avatars, banners, modules

Each step is runnable on its own, so there is always something that works.
