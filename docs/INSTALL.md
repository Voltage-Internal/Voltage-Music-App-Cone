# Installing Voltage Player

Download the file for your computer from the latest release on GitHub, under **Assets**.

| Your computer | File | Ends in |
|---|---|---|
| Windows | `Voltage.Player_<version>_x64-setup.exe` | `.exe` |
| macOS, Apple silicon (M1 and later) | `Voltage.Player_<version>_aarch64.dmg` | `.dmg` |
| macOS, Intel | `Voltage.Player_<version>_x64.dmg` | `.dmg` |
| Linux, any distribution | `Voltage.Player_<version>_amd64.AppImage` | `.AppImage` |
| Linux, Debian or Ubuntu | `Voltage.Player_<version>_amd64.deb` | `.deb` |

Not sure which Mac you have? Open the Apple menu → **About This Mac**. "Chip: Apple M…" means
Apple silicon; "Processor: Intel" means Intel.

Every installer brings its own copy of yt-dlp and keeps it updated, so there is nothing else to
install. You sign in or create an account the first time Voltage opens.

## Windows

1. Run the `.exe`. It installs for your Windows user only, so it asks for no admin password.
2. Windows SmartScreen may say it protected your PC, because the installer isn't code-signed.
   Click **More info**, then **Run anyway**.

If your PC lacks Microsoft's WebView2 runtime, the installer downloads it.

## macOS

1. Open the `.dmg` and drag **Voltage Player** into **Applications**.
2. The app isn't signed with an Apple developer certificate, so macOS blocks the first launch.
   Open **Terminal** and run:

   ```
   xattr -cr "/Applications/Voltage Player.app"
   ```

   Then open Voltage Player as usual. You only need to do this once per version.
3. The first time you sign in, macOS may ask to let Voltage use your keychain. Click
   **Always Allow** so you stay signed in.

macOS 11 Big Sur or later is needed.

## Linux

The AppImage runs on any distribution:

```
chmod +x "Voltage.Player_"*.AppImage
./"Voltage.Player_"*.AppImage
```

On Debian, Ubuntu and their derivatives, install the .deb:

```
sudo apt install ./"Voltage.Player_"*_amd64.deb
```

Then start Voltage Player from your applications menu.

Voltage keeps you signed in through your desktop's password store (GNOME Keyring or KWallet).
Without one, it asks you to sign in each time it starts.

## Updating

Install the new version over the old one. Your sign-in, liked songs and playlists stay.

## Making a release

Push a version tag and GitHub builds all five files and attaches them to a release:

```
git tag v0.2.0
git push origin v0.2.0
```

Set the same version in `Cargo.toml` and `app/tauri.conf.json` first. The workflow is in
`.github/workflows/release.yml`.
