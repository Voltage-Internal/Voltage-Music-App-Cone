# Voltage Player

A desktop music player for the voltage Discord server, written in Rust with Tauri. It streams
from the YouTube Music catalogue, plays your own music files, and shows what your friends are
listening to. The design and the reasons behind it are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Status

| Piece | State |
|---|---|
| Streaming from YouTube Music: search, albums, artists, charts, lyrics | built |
| Your own files: folder scan, tags, cover art, synced `.lrc` lyrics | built |
| Surge: an endless mix of songs you know and new ones, leaving out likely AI artists | built |
| Lyrics that follow the singer syllable by syllable | built |
| SoundCloud links, through its official player | built |
| Player: queue, shuffle, repeat, likes, recent albums | built |
| Windows installer, with yt-dlp bundled and kept updated | built |
| Accounts: sign-up with email, profiles with avatars and banners, friends, now playing | built |
| Listen along: join a friend's song at their second and follow them | built |
| Playlists: import from YouTube links or pasted song lists | built |
| Installers for Windows, macOS (Apple silicon, Intel) and Linux (AppImage, .deb) | built |
| Listening rooms with a code | next |

## Install it

Download your installer from the latest GitHub release. [docs/INSTALL.md](docs/INSTALL.md) says
which file fits your computer and how to install it on Windows, macOS and Linux.

## Run it while developing

You need Rust (`rustup`) and the Visual Studio C++ Build Tools ("Desktop development with C++").
For streaming you also need yt-dlp: run `scripts/fetch-yt-dlp.ps1` once, or install yt-dlp
yourself with `winget install yt-dlp`.

```
cargo run -p voltage-server     # account server, in one terminal
cargo run -p voltage-player     # the app, in another
```

Debug builds of the app look for the account server at `http://127.0.0.1:8787`, so sign-up works
straight away on your own PC. The first build compiles a few hundred crates and takes several
minutes.

## Build the installer

```
powershell -ExecutionPolicy Bypass -File scripts/fetch-yt-dlp.ps1
cargo install tauri-cli --version "^2" --locked
cd app
cargo tauri build
```

The first two lines are one-time setup. The installer lands in
`target/release/bundle/nsis/Voltage Player_<version>_x64-setup.exe`, about 21 MB.

To ship the installer pointing at your server, set the address before building:

```
set VOLTAGE_SERVER_URL=https://voltage.example.com
cargo tauri build
```

Without it, people type the server address into the sign-in window once.

On a friend's PC the installer:

- installs for that user only, into `%LOCALAPPDATA%\Voltage Player`, so it needs no admin rights;
- brings its own yt-dlp, which updates itself once a day;
- downloads Microsoft's WebView2 runtime only if the PC lacks it.

The installer isn't code-signed, so Windows SmartScreen warns about it the first time. Your
friends click **More info**, then **Run anyway**. A paid code-signing certificate removes the
warning.

## Host the account server

Music works without the server. Sign-in, profiles and friends need it running somewhere your
friends can reach.

### On your own PC (free)

1. Install Cloudflare's tunnel tool: `winget install Cloudflare.cloudflared`
2. Start the server: `cargo run --release -p voltage-server`
3. In a second terminal: `cloudflared tunnel --url http://127.0.0.1:8787`
4. Copy the `https://….trycloudflare.com` address it prints into **Settings → Account** in the app.

A quick tunnel gets a new address each time you start it. For an address that stays the same, add
a domain to Cloudflare and create a named tunnel. Accounts go offline while your PC is off.

### On a cloud server (always on)

`scripts/aws/make-user-data.sh` writes `target/aws-user-data.sh`, a first-boot script for an
Ubuntu EC2 machine. It builds the server from source, runs it as a systemd service with its data
in `/var/lib/voltage`, and puts Caddy in front with a free HTTPS certificate for
`https://<public-ip-with-dashes>.sslip.io`. You don't need AWS's database or file storage.

1. Run `bash scripts/aws/make-user-data.sh`.
2. In the EC2 console, launch an Ubuntu t3.micro with no key pair, HTTP and HTTPS allowed, SSH
   off, and a 16 GiB disk. Paste the script into **Advanced details → User data**.
3. Allocate an Elastic IP and associate it with the machine straight away, before the build ends,
   so the certificate matches the address that stays.
4. The build takes 10 to 20 minutes. When `https://<ip-with-dashes>.sslip.io/api/health` answers,
   build the installer with that address in `VOLTAGE_SERVER_URL`.

The machine's system log (**Actions → Monitor and troubleshoot → Get system log**) shows the setup
output.

To update the server later, give the machine an IAM role with `AmazonSSMManagedInstanceCore`
(the console's "EC2 Role for AWS Systems Manager" use case) so Session Manager can open a
terminal on it with no ports open. Then run `bash scripts/aws/make-update.sh` and paste
`target/aws-update.sh` into that terminal. It rebuilds in about 10 minutes, swaps the binary and
restarts the service; accounts and images in `/var/lib/voltage` stay. A t3.micro with its IP address costs about $13 a month once free credits run out, so set an
AWS budget alert.

Server settings come from environment variables: `VOLTAGE_BIND` (default `127.0.0.1:8787`) and
`VOLTAGE_DATA` (default `voltage-data`). Back up the data folder; it holds the accounts database
and every uploaded image.

## How streaming works

[rustypipe](https://codeberg.org/ThetaDev/rustypipe) handles search, albums, artists and charts.
yt-dlp, run as a separate process, finds each song's stream URL, because rustypipe's own stream
extraction fails against YouTube at the moment: its deobfuscator is out of date, and YouTube cuts
off its iOS client after about 2 MB without a PO token.

The app downloads each stream in 2 MB ranges. YouTube slowed one long request to about playback
speed, so a 3 MB song took 90 seconds, while ranged requests arrive at full speed. symphonia
decodes the audio as it arrives; rodio's own decoder panics on YouTube's fragmented MP4.

Lyrics come from [LRCLIB](https://lrclib.net) when it has a time-stamped version of the song, so
each line lights up as it's sung, and from YouTube Music's plain text otherwise.

The first song takes about 2.6 seconds from click to sound with a Python install of yt-dlp, and
about 5 seconds with the bundled one; most of that is the yt-dlp lookup. Later songs start in
about half a second, because the app looks up the next song while the current one plays, and
starts a lookup for any song your pointer rests on. Those early lookups run only when the request
budget has room, so they can't delay a song you clicked.

The bundled yt-dlp is yt-dlp's folder build. Its single-file build unpacks itself on each launch
and antivirus rescans it each time, which made lookups take 9 to 20 seconds.

### Rate limiting

All traffic to YouTube passes through `app/src/throttle.rs`, so heavy use won't get your IP
rate-limited:

| Requests | Minimum gap | Per minute |
|---|---|---|
| Catalogue (search, albums, artists, lyrics) | 0.35 s | 50 |
| Stream lookups (yt-dlp) | 1.2 s | 20 |

The search box also waits until you pause typing. Requests over a limit wait their turn; if the
wait would run long, the app tells you instead of sending them.

### Terms of use

Streaming audio this way breaks YouTube's Terms of Service, for each copy of the app. YouTube
changes can also stop streaming for a while; an updated yt-dlp is the usual fix, and the
installed app fetches one daily.

## Using it

- Double-click a song to play it. The rest of the list queues up after it.
- **Space** plays and pauses, **←/→** seek 5 seconds, **Alt+←** goes back, **Ctrl+F** searches,
  **Esc** closes panels.
- Click the cover in the player bar for full-screen now playing with lyrics.
- Click your avatar at the bottom of the left bar for your profile, and the people icon for friends.
- For synced lyrics on your own files, put an `.lrc` file with the same name next to the song.

## Working on the interface

The interface is plain HTML, CSS and JavaScript in `ui/`. `ui/mock.js` fakes the catalogue,
playback and accounts when the page runs outside the app, so you can work on the design in a
browser without rebuilding:

```
python -m http.server 5180 --directory ui
```

Then open http://127.0.0.1:5180. Inside the real app, `mock.js` does nothing.

## Tests

```
cargo test --workspace                          # unit and integration tests
cargo test -p voltage-player -- --ignored       # streams a real song from YouTube Music
```

The server tests start the real server on a random port and drive it over HTTP: sign-up,
profile edits, uploads, friends, now playing and the sign-in lockout. Another test runs the app's
own account client against that server.

## Layout

```
app/               Tauri desktop app
  src/audio.rs       playback engine thread and queue
  src/media.rs       symphonia decoding and the progressive download buffer
  src/yt.rs          YouTube Music catalogue (rustypipe) and streams (yt-dlp)
  src/throttle.rs    request rate limiting
  src/account.rs     client for the account server
  src/library.rs     your own files: scan, tags, cover art, lyrics
  src/main.rs        commands the interface calls, and the voltage:// image protocol
ui/                the interface: index.html, style.css, app.js, account.js, mock.js
server/            account server: auth, profiles, friends, uploads
shared/            types used by both app and server
scripts/           fetch-yt-dlp.ps1
```

## License

GNU General Public License v3.0 or later, because the app uses rustypipe (GPL-3.0). Anyone you
give the app to may ask for its source code under the same licence. See [LICENSE](LICENSE).
