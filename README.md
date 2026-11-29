# Voltage Player

A desktop music player for the voltage server, written in Rust with Tauri.
Design decisions and the build order are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Status

| Piece | State |
|---|---|
| Player: library scan, tags, albums, artists, cover art, playback, queue, seek, volume, repeat, shuffle | built |
| Interface: frameless window, cover grid, album and artist pages, search, now playing with synced lyrics | built |
| Windows installer | next |
| Accounts | planned |
| Listening rooms | planned |
| Profiles | planned |

## Run it

Needs Rust (`rustup`) and the Visual Studio C++ Build Tools ("Desktop development with C++").

```
cargo run -p voltage-player
```

The first build compiles a few hundred crates and takes several minutes. Later builds are fast.

On first launch the app scans your Windows Music folder. Change the folder in **Settings**.

- Double-click a track to play it; the rest of the list is queued after it.
- **Space** play/pause, **←/→** seek 5 seconds, **Alt+←** back, **Ctrl+F** search, **Esc** close panels.
- Click the cover in the player bar for the full-screen now playing view.
- Synced lyrics: put an `.lrc` file with the same name next to a song. Lyrics embedded in tags also show.
- Likes, recent albums, volume, shuffle and repeat are remembered between launches.

Supported formats: MP3, FLAC, WAV, OGG Vorbis, M4A, AAC.

## Working on the interface

The UI is plain HTML, CSS and JS in `ui/`. Open it outside the app to iterate on design without
rebuilding Rust: `ui/mock.js` notices there is no Tauri bridge and fills in a fake library with
simulated playback.

```
python -m http.server 5180 --directory ui
```

Then open http://127.0.0.1:5180. Inside the real app `mock.js` does nothing.

## Layout

```
app/              Tauri desktop app
  src/audio.rs      playback engine on its own thread
  src/library.rs    folder scan, tags, albums, cover art, lyrics
  src/main.rs       commands the UI calls, cover-art protocol
  icons/            app icon
ui/               the interface: index.html, style.css, app.js, mock.js
server/           accounts, profiles, rooms (stub for now)
shared/           message types used by both app and server
```
