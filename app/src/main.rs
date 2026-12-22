// Hide the console window in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod update;
mod account;
mod audio;
mod library;
mod media;
mod sabr;
mod soundcloud;
mod throttle;
mod yt;

use std::borrow::Cow;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use account::Account;
use audio::{Audio, AudioCmd, ItemSource, PlaybackState, QueueItem, Repeat};
use base64::Engine;
use library::{ArtSource, Library, Lyrics};
use serde::Deserialize;
use tauri::http::{Response, StatusCode};
use tauri::{Emitter, Manager, State};
use voltage_shared::{FriendsList, LoginRequest, NowPlayingTrack, PasswordChange, Profile, ProfileUpdate, RegisterRequest};
use yt::{AlbumDetail, ArtistDetail, Catalogue, Home, Resolver, SearchResults};

/// Album id -> where its cover lives. Filled by each scan, read by the `voltage://` protocol.
#[derive(Default)]
struct Covers(Mutex<HashMap<String, ArtSource>>);

/// A queue entry as the UI sends it: `{ kind: "local", id: <path> }` or `{ kind: "yt", id: <video id> }`.
#[derive(Deserialize)]
struct ItemIn {
    kind: String,
    id: String,
}

fn to_items(items: Vec<ItemIn>) -> Result<Vec<QueueItem>, String> {
    items
        .into_iter()
        .map(|i| match i.kind.as_str() {
            "local" => Ok(QueueItem { key: i.id.clone(), source: ItemSource::Local(PathBuf::from(i.id)) }),
            "yt" if yt::valid_id(&i.id, 11, 11) => Ok(QueueItem { key: format!("yt:{}", i.id), source: ItemSource::Online(i.id) }),
            "yt" => Err(format!("Invalid track id: {}", i.id)),
            other => Err(format!("Unknown track kind: {other}")),
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Local library
// ---------------------------------------------------------------------------

#[tauri::command]
fn default_music_dir() -> Option<String> {
    dirs::audio_dir().map(|p| p.to_string_lossy().into_owned())
}

/// Scanning a big library can take seconds, so it runs off the main thread.
#[tauri::command]
async fn scan_library(covers: State<'_, Covers>, dir: Option<String>) -> Result<Library, String> {
    let root = match dir.filter(|d| !d.trim().is_empty()) {
        Some(d) => PathBuf::from(d),
        None => dirs::audio_dir().ok_or("Couldn't find your Music folder. Enter a folder path.")?,
    };
    if !root.is_dir() {
        return Err(format!("Not a folder: {}", root.display()));
    }
    let (library, art) = tauri::async_runtime::spawn_blocking(move || library::scan(&root))
        .await
        .map_err(|e| format!("Scan failed: {e}"))?;
    *covers.0.lock().map_err(|_| "Cover cache unavailable")? = art;
    Ok(library)
}

#[tauri::command]
fn lyrics(path: String) -> Option<Lyrics> {
    library::read_lyrics(&PathBuf::from(path))
}

// ---------------------------------------------------------------------------
// YouTube Music catalogue
// ---------------------------------------------------------------------------

#[tauri::command]
fn yt_status(resolver: State<'_, Arc<Resolver>>) -> Result<(), String> {
    resolver.available()
}

/// Called when the user hovers a song: look its stream up early, if there is spare budget.
#[tauri::command]
fn yt_prefetch(resolver: State<'_, Arc<Resolver>>, id: String) {
    resolver.prefetch(id);
}

#[tauri::command]
async fn yt_home(cat: State<'_, Arc<Catalogue>>) -> Result<Home, String> {
    cat.home().await
}

#[tauri::command]
async fn yt_search(cat: State<'_, Arc<Catalogue>>, query: String) -> Result<SearchResults, String> {
    if query.len() > 200 {
        return Err("Search is too long".into());
    }
    cat.search(&query).await
}

#[tauri::command]
async fn yt_playlist(cat: State<'_, Arc<Catalogue>>, id: String) -> Result<yt::PlaylistDetail, String> {
    cat.playlist(&id).await
}

#[tauri::command]
async fn yt_radio(cat: State<'_, Arc<Catalogue>>, id: String) -> Result<Vec<yt::OnlineTrack>, String> {
    cat.radio(&id).await
}

/// Whether an artist looks like a real one, so Surge can leave out mass-produced AI songs.
#[tauri::command]
async fn yt_artist_established(cat: State<'_, Arc<Catalogue>>, id: String) -> Result<bool, String> {
    cat.artist_established(&id).await
}

/// Opens the Terms of Service or Privacy Policy in the default browser. Only these two fixed
/// pages can be opened, so the page can't use this to launch anything else.
#[tauri::command]
fn open_legal(doc: String) -> Result<(), String> {
    let url = match doc.as_str() {
        "terms" => "https://github.com/Voltage-Internal/Voltage-Music-App-Cone/blob/main/docs/TERMS.md",
        "privacy" => "https://github.com/Voltage-Internal/Voltage-Music-App-Cone/blob/main/docs/PRIVACY.md",
        _ => return Err("Unknown document".into()),
    };
    #[cfg(target_os = "windows")]
    let mut cmd = std::process::Command::new("explorer.exe");
    #[cfg(target_os = "macos")]
    let mut cmd = std::process::Command::new("open");
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = std::process::Command::new("xdg-open");
    cmd.arg(url).spawn().map(drop).map_err(|e| format!("Couldn't open your browser: {e}"))
}

#[tauri::command]
async fn sc_lookup(url: String) -> Result<soundcloud::ScLink, String> {
    soundcloud::lookup(&url).await
}

#[tauri::command]
async fn yt_album(cat: State<'_, Arc<Catalogue>>, id: String) -> Result<AlbumDetail, String> {
    cat.album(&id).await
}

#[tauri::command]
async fn yt_artist(cat: State<'_, Arc<Catalogue>>, id: String) -> Result<ArtistDetail, String> {
    cat.artist(&id).await
}

#[tauri::command]
async fn synced_lyrics(cat: State<'_, Arc<Catalogue>>, title: String, artist: String, duration_ms: u64) -> Result<Option<String>, String> {
    cat.synced_lyrics(&title, &artist, duration_ms).await
}

#[tauri::command]
async fn yt_lyrics(cat: State<'_, Arc<Catalogue>>, id: String) -> Result<Option<String>, String> {
    cat.lyrics(&id).await
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

type Acct<'a> = State<'a, Arc<Account>>;

/// The configured server address (or the one baked into this build) and whether a session is stored.
#[tauri::command]
async fn update_check() -> Result<Option<update::UpdateInfo>, String> {
    update::check().await
}

/// Installs the newest release; on Windows the app quits so the installer can replace it.
#[tauri::command]
async fn update_install(app: tauri::AppHandle) -> Result<(), String> {
    if update::install().await? {
        app.exit(0);
    }
    Ok(())
}

#[tauri::command]
fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[tauri::command]
fn account_server(acct: Acct<'_>) -> (Option<String>, bool) {
    (acct.server(), acct.signed_in())
}

#[tauri::command]
fn account_set_server(acct: Acct<'_>, url: String) -> Result<(), String> {
    acct.set_server(&url)
}

#[tauri::command]
async fn account_me(acct: Acct<'_>) -> Result<Option<Profile>, String> {
    acct.me().await
}

#[tauri::command]
async fn account_register(acct: Acct<'_>, username: String, password: String, display_name: Option<String>, email: String) -> Result<Profile, String> {
    acct.register(RegisterRequest { username, password, display_name, email: Some(email) }).await
}

#[tauri::command]
async fn account_login(acct: Acct<'_>, username: String, password: String) -> Result<Profile, String> {
    acct.login(LoginRequest { username, password }).await
}

#[tauri::command]
async fn account_logout(acct: Acct<'_>) -> Result<(), String> {
    acct.logout().await;
    Ok(())
}

#[tauri::command]
async fn account_update(acct: Acct<'_>, update: ProfileUpdate) -> Result<Profile, String> {
    acct.update(update).await
}

/// `data` is the image file as base64, read by the page from a file picker.
#[tauri::command]
async fn account_upload(acct: Acct<'_>, slot: String, data: String) -> Result<Profile, String> {
    if data.len() > 12 * 1024 * 1024 {
        return Err("That image is too big.".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|_| "Couldn't read that image.".to_string())?;
    acct.upload(&slot, bytes).await
}

#[tauri::command]
async fn account_change_password(acct: Acct<'_>, current: String, new: String) -> Result<(), String> {
    acct.change_password(PasswordChange { current, new }).await
}

#[tauri::command]
async fn account_profile(acct: Acct<'_>, username: String) -> Result<Profile, String> {
    acct.profile(&username).await
}

#[tauri::command]
async fn account_friends(acct: Acct<'_>) -> Result<FriendsList, String> {
    acct.friends().await
}

#[tauri::command]
async fn account_friend(acct: Acct<'_>, username: String, add: bool) -> Result<Profile, String> {
    acct.friend(&username, add).await
}

#[tauri::command]
async fn account_library(acct: Acct<'_>) -> Result<voltage_shared::LibraryDoc, String> {
    acct.library().await
}

#[tauri::command]
async fn account_save_library(acct: Acct<'_>, base_version: i64, data: serde_json::Value) -> Result<account::LibrarySave, String> {
    acct.save_library(base_version, data).await
}

#[tauri::command]
async fn account_now_playing(acct: Acct<'_>, track: Option<NowPlayingTrack>) -> Result<(), String> {
    acct.now_playing(track).await
}

// ---------------------------------------------------------------------------
// Playback
// ---------------------------------------------------------------------------

#[tauri::command]
fn play_queue(audio: State<Audio>, items: Vec<ItemIn>, start: usize) -> Result<(), String> {
    audio.send(AudioCmd::PlayQueue { items: to_items(items)?, start });
    Ok(())
}

#[tauri::command]
fn enqueue(audio: State<Audio>, items: Vec<ItemIn>) -> Result<(), String> {
    audio.send(AudioCmd::Enqueue(to_items(items)?));
    Ok(())
}

/// Quits for real: the hidden resolver window would otherwise keep Voltage running.
#[tauri::command]
fn app_quit(app: tauri::AppHandle) {
    app.exit(0);
}

/// Hides the window; the music keeps playing and the tray icon brings it back.
#[tauri::command]
fn hide_to_tray(window: tauri::WebviewWindow) -> Result<(), String> {
    window.hide().map_err(|e| e.to_string())
}

fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// The tray icon: click to bring Voltage back; right-click for play/pause and quit.
fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    let show = MenuItem::with_id(app, "show", "Show Voltage", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", "Play / Pause", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Voltage", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &toggle, &quit])?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Voltage Player")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "show" => show_main(app),
            "toggle" => app.state::<Audio>().send(AudioCmd::Toggle),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

#[tauri::command]
fn toggle(audio: State<Audio>) {
    audio.send(AudioCmd::Toggle);
}

#[tauri::command]
fn next(audio: State<Audio>) {
    audio.send(AudioCmd::Next);
}

#[tauri::command]
fn prev(audio: State<Audio>) {
    audio.send(AudioCmd::Prev);
}

#[tauri::command]
fn seek(audio: State<Audio>, ms: u64) {
    audio.send(AudioCmd::Seek(Duration::from_millis(ms)));
}

#[tauri::command]
fn set_volume(audio: State<Audio>, volume: f32) {
    audio.send(AudioCmd::SetVolume(volume));
}

#[tauri::command]
fn set_repeat(audio: State<Audio>, repeat: Repeat) {
    audio.send(AudioCmd::SetRepeat(repeat));
}

#[tauri::command]
fn stop(audio: State<Audio>) {
    audio.send(AudioCmd::Stop);
}

#[tauri::command]
fn playback_state(audio: State<Audio>) -> PlaybackState {
    audio.snapshot()
}

fn not_found() -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .body(Cow::Borrowed(&[][..]))
        .expect("static response")
}

fn main() {
    let resolver = Arc::new(Resolver::new());
    let storage = dirs::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("VoltagePlayer");
    let catalogue = Arc::new(Catalogue::new(&storage));
    resolver.auto_update(&storage);
    resolver.use_cache_file(storage.join("stream-urls.json"));

    tauri::Builder::default()
        .manage(Audio::spawn(Arc::clone(&resolver)))
        .manage(resolver)
        .manage(catalogue)
        .manage(Covers::default())
        .manage(Arc::new(Account::new()))
        // `voltage://localhost/<album id>` serves local cover art (http://voltage.localhost/... on
        // Windows), and `.../img/<name>` serves avatars and banners fetched from the account
        // server. Lookups go through ids and validated names only, so the page can't use this to
        // read arbitrary files or reach arbitrary URLs.
        .register_asynchronous_uri_scheme_protocol("voltage", |ctx, request, responder| {
            let path = request.uri().path().trim_start_matches('/').to_string();
            if let Some(name) = path.strip_prefix("img/") {
                let name = name.to_string();
                let acct = Arc::clone(&ctx.app_handle().state::<Arc<Account>>());
                tauri::async_runtime::spawn(async move {
                    let response = match acct.image(&name).await {
                        Some((bytes, mime)) => Response::builder()
                            .header("Content-Type", mime)
                            .header("Cache-Control", "max-age=31536000, immutable")
                            .body(Cow::Owned(bytes))
                            .expect("image response"),
                        None => not_found(),
                    };
                    responder.respond(response);
                });
                return;
            }
            let album_id = path;
            let source = ctx
                .app_handle()
                .state::<Covers>()
                .0
                .lock()
                .ok()
                .and_then(|map| map.get(&album_id).cloned());

            // Reading tags off disk is slow enough to stutter the UI if done inline.
            std::thread::spawn(move || {
                let response = source
                    .and_then(|s| library::read_art(&s))
                    .and_then(|(bytes, mime)| {
                        Response::builder()
                            .header("Content-Type", mime)
                            .header("Cache-Control", "max-age=86400")
                            .body(Cow::Owned(bytes))
                            .ok()
                    })
                    .unwrap_or_else(not_found);
                responder.respond(response);
            });
        })
        .setup(|app| {
            sabr::init(app.handle());
            build_tray(app)?;
            Ok(())
        })
        // Closing the main window (X, Alt+F4) asks the page whether to hide to the tray or quit.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.emit("close-requested", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            default_music_dir,
            scan_library,
            lyrics,
            yt_status,
            yt_prefetch,
            yt_home,
            yt_search,
            yt_album,
            yt_artist,
            yt_lyrics,
            account_server,
            account_set_server,
            yt_playlist,
            yt_radio,
            yt_artist_established,
            sc_lookup,
            open_legal,
            synced_lyrics,
            app_version,
            update_check,
            update_install,
            account_me,
            account_register,
            account_login,
            account_logout,
            account_update,
            account_upload,
            account_change_password,
            account_profile,
            account_friends,
            account_friend,
            account_now_playing,
            account_library,
            account_save_library,
            play_queue,
            enqueue,
            toggle,
            next,
            prev,
            seek,
            set_volume,
            set_repeat,
            stop,
            playback_state,
            app_quit,
            hide_to_tray,
            sabr::sabr_ready,
            sabr::sabr_meta,
            sabr::sabr_chunk,
            sabr::sabr_end,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Voltage Player");
}
