# Voltage Player — Architecture

A desktop music player with accounts, customisable profiles, and listening rooms where
friends hear the same track in sync. Written in Rust.

Working name only. The app name, crate names and bundle identifier are trivial to change
now and annoying to change later, so rename before the first build if you want something else.

## The one rule that shapes everything: sync, don't serve

A listening room syncs **what** is playing and **where** in the track. It never sends audio
from one person to another.

Each client plays the track from its own library. The server broadcasts "track X, position
2m14s, playing" and clients keep themselves aligned. If a friend doesn't have the track,
their client says so instead of receiving it.

This matters because the alternative — streaming the host's music to guests — is distributing
copyrighted works, with the installer's author on the hook. Where the bytes are stored
(local disk, Cloudflare R2, anything else) does not change that; who receives them does.

A personal R2 bucket holding your own library is a cloud locker and is fine. The same bucket
serving your friends is not. So R2 is used for:

- your own library, private to your account, so your music follows you between your machines
- avatars, profile banners and cached cover art

## Stack

| Piece | Choice | Why |
|---|---|---|
| Desktop shell | Tauri 2 | Rust core, web UI, produces a real Windows installer |
| Audio decode | `symphonia` | Pure Rust, handles MP3/FLAC/AAC/WAV/OGG |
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

1. Player: library scan, tags, playback, queue, controls
2. Windows installer via Tauri
3. Accounts: server, database, register and login
4. Rooms: WebSocket sync, join by code, reactions
5. Profiles: avatars, banners, modules

Each step is runnable on its own, so there is always something that works.
