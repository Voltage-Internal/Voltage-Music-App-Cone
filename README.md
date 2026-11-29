# Voltage Player

A desktop music player for the voltage server, written in Rust with Tauri. It streams from the
YouTube Music catalogue and also plays your own music files.
Design decisions and the build order are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Status

| Piece | State |
|---|---|
| Streaming from YouTube Music: search, albums, artists, charts, new releases, lyrics | built |
| Local files: library scan, tags, albums, cover art, synced `.lrc` lyrics | built |
| Player: queue, seek, volume, shuffle, repeat, likes, recent albums | built |
| Interface: home, search, library, album and artist pages, now playing with lyrics | built |
| Windows installer | next |
| Accounts | planned |
| Listening rooms | planned |
| Profiles | planned |

## Run it

Needs:

- Rust (`rustup`) and the Visual Studio C++ Build Tools ("Desktop development with C++")
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) for streaming: `winget install yt-dlp`, or `pip install yt-dlp`
- A JavaScript runtime for yt-dlp: Node.js or Deno

```
cargo run -p voltage-player
```

The first build compiles a few hundred crates and takes several minutes. Later builds are fast.

Without yt-dlp the app still browses the catalogue and plays local files; it shows a banner
explaining what to install for streaming.

## How streaming works

- **Catalogue** (search, albums, artists, charts, lyrics): [rustypipe](https://codeberg.org/ThetaDev/rustypipe).
- **Stream URLs**: yt-dlp, run as a separate process. rustypipe's own stream extraction is
  currently broken against YouTube (outdated deobfuscator; the iOS client is cut off after ~2 MB
  without a PO token), while yt-dlp keeps up with YouTube's changes.
- **Downloading**: ranged 2 MB requests. A single long request is throttled by YouTube to about
  playback speed (a 3 MB song took 90 seconds); ranged requests arrive at full speed.
- **Decoding**: symphonia directly. rodio's built-in decoder panics on the fragmented MP4 that
  YouTube serves. Playback starts while the rest of the file downloads.
- The next song's stream is looked up while the current one plays.

Measured: first song about 2.6 s from click to sound (most of it the yt-dlp lookup), following
songs about 0.5 s.

### Rate limiting

Everything that reaches YouTube is throttled in `app/src/throttle.rs`, so heavy use doesn't get
your IP rate-limited:

| Requests | Minimum gap | Per minute |
|---|---|---|
| Catalogue (search, albums, artists, lyrics) | 0.35 s | 50 |
| Stream lookups (yt-dlp) | 1.2 s | 20 |

Searches are also debounced while you type. Past a limit, requests queue rather than fail; if a
wait would be too long, the app says so instead of hammering YouTube.

### Terms of use

Streaming audio this way breaks YouTube's Terms of Service, for every copy of the app. It can
also stop working when YouTube changes something; updating yt-dlp (`yt-dlp -U` or
`pip install -U yt-dlp`) is usually the fix.

## Using it

- Double-click a song to play it; the rest of the list is queued after it.
- **Space** play/pause, **←/→** seek 5 seconds, **Alt+←** back, **Ctrl+F** search, **Esc** close panels.
- Click the cover in the player bar for the full-screen now playing view with lyrics.
- Add a folder of your own music under **Settings**. For synced lyrics on your files, put an
  `.lrc` file with the same name next to the song.

## Working on the interface

The UI is plain HTML, CSS and JS in `ui/`. Open it outside the app to iterate on design without
rebuilding Rust: `ui/mock.js` notices there is no Tauri bridge and fills in a fake catalogue,
a fake library and simulated playback.

```
python -m http.server 5180 --directory ui
```

Then open http://127.0.0.1:5180. Inside the real app `mock.js` does nothing.

## Tests

```
cargo test -p voltage-player                 # unit tests
cargo test -p voltage-player -- --ignored    # end-to-end against YouTube Music (network)
```

## Layout

```
app/                Tauri desktop app
  src/audio.rs        playback engine thread, queue, background loading
  src/media.rs        symphonia decoder source and progressive download buffer
  src/yt.rs           YouTube Music catalogue (rustypipe) and streams (yt-dlp)
  src/throttle.rs     request rate limiting
  src/library.rs      local folder scan, tags, albums, cover art, lyrics
  src/main.rs         commands the UI calls, local cover-art protocol
ui/                 the interface: index.html, style.css, app.js, mock.js
server/             accounts, profiles, rooms (stub for now)
shared/             message types used by both app and server
```

## License

GNU General Public License v3.0 or later, because the app uses rustypipe (GPL-3.0). Anyone
you give the app to is entitled to its source code under the same licence. See [LICENSE](LICENSE).
