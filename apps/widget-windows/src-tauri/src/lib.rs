//! AI Usage desktop widget (Tauri v2).
//!
//! Security model:
//! - All network access happens here (Rust), never in the webview.
//! - Tokens live in the OS credential store (Windows Credential Manager) via `keyring`;
//!   the settings file never contains secrets.
//! - Only read-only widget tokens (`aiu_wid_…`) are accepted for the cloud API,
//!   and only HTTPS URLs (plain HTTP is allowed for loopback addresses only).

use std::{fs, path::PathBuf, sync::Mutex, time::Duration};

use serde::{Deserialize, Serialize};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WebviewWindow, WindowEvent, Wry,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_window_state::StateFlags;
use url::Url;

const KEYRING_SERVICE: &str = "dev.aiusage.widget";
const WINDOW: &str = "widget";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub mode: String,
    pub cloud_url: String,
    pub local_url: String,
    pub poll_seconds: u32,
    pub opacity: u32,
    pub compact: bool,
    /// "list" (instrument list) or "dial" (12-hour reset clock).
    pub view: String,
    pub always_on_top: bool,
    pub notifications: bool,
    pub notify_threshold: u32,
    pub autostart: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            mode: "cloud".into(),
            cloud_url: String::new(),
            local_url: "http://127.0.0.1:47820".into(),
            poll_seconds: 300,
            opacity: 92,
            compact: false,
            view: "list".into(),
            always_on_top: false,
            notifications: true,
            notify_threshold: 20,
            autostart: false,
        }
    }
}

impl Settings {
    fn sanitized(mut self) -> Self {
        self.mode = if self.mode == "local" { "local".into() } else { "cloud".into() };
        self.view = if self.view == "dial" { "dial".into() } else { "list".into() };
        self.poll_seconds = self.poll_seconds.clamp(60, 3600);
        self.opacity = self.opacity.clamp(35, 100);
        self.notify_threshold = self.notify_threshold.min(99);
        self.cloud_url = self.cloud_url.trim().trim_end_matches('/').to_string();
        self.local_url = self.local_url.trim().trim_end_matches('/').to_string();
        self
    }
}

pub struct AppState {
    settings: Mutex<Settings>,
    etag: Mutex<Option<String>>,
    settings_path: PathBuf,
    http: reqwest::Client,
    always_on_top_item: Mutex<Option<CheckMenuItem<Wry>>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchResult {
    ok: bool,
    not_modified: bool,
    status: u16,
    payload: Option<serde_json::Value>,
    error: Option<String>,
}

impl FetchResult {
    fn err(status: u16, msg: impl Into<String>) -> Self {
        Self { ok: false, not_modified: false, status, payload: None, error: Some(msg.into()) }
    }
}

/// HTTPS is required except for loopback addresses (local collector).
pub fn validate_url(raw: &str) -> Result<Url, String> {
    let u = Url::parse(raw).map_err(|_| "URL が正しくありません".to_string())?;
    let loopback = matches!(u.host_str(), Some("127.0.0.1") | Some("localhost") | Some("[::1]") | Some("::1"));
    match u.scheme() {
        "https" => Ok(u),
        "http" if loopback => Ok(u),
        _ => Err("https:// を使ってください（http は localhost のみ）".into()),
    }
}

/// Only read-only widget tokens may be used for the cloud API.
pub fn validate_token(kind: &str, token: &str) -> Result<(), String> {
    let ok_chars = |rest: &str| rest.len() >= 20 && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    match kind {
        "cloud" if token.starts_with("aiu_wid_") && ok_chars(&token[8..]) => Ok(()),
        "cloud" => Err("クラウドのトークンは読み取り専用のウィジェット用トークン（aiu_wid_…）を指定してください。デバイス用トークンは使えません。".into()),
        "local" if token.starts_with("aiu_loc_") && ok_chars(&token[8..]) => Ok(()),
        "local" => Err("ローカルトークンは aiu_loc_ で始まります（aiusage local-token を参照）。".into()),
        _ => Err("unknown token kind".into()),
    }
}

fn keyring_entry(kind: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, &format!("{kind}-token")).map_err(|e| format!("credential store unavailable: {e}"))
}

fn read_token(kind: &str) -> Option<String> {
    keyring_entry(kind).ok()?.get_password().ok()
}

fn load_settings(path: &PathBuf) -> Settings {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<Settings>(&s).ok())
        .unwrap_or_default()
        .sanitized()
}

fn widget(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(WINDOW)
}

fn show_widget(app: &AppHandle) {
    if let Some(w) = widget(app) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn toggle_widget(app: &AppHandle) {
    if let Some(w) = widget(app) {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
        } else {
            show_widget(app);
        }
    }
}

/// Move the window back onto a monitor if a saved position is off-screen
/// (e.g. a monitor was disconnected).
fn ensure_on_screen(w: &WebviewWindow) {
    let (Ok(pos), Ok(monitors)) = (w.outer_position(), w.available_monitors()) else { return };
    let inside = monitors.iter().any(|m| {
        let mp = m.position();
        let ms = m.size();
        pos.x >= mp.x - 40 && pos.y >= mp.y - 40 && pos.x < mp.x + ms.width as i32 - 40 && pos.y < mp.y + ms.height as i32 - 40
    });
    if !inside {
        let _ = w.center();
    }
}

fn apply_settings(app: &AppHandle, s: &Settings) {
    if let Some(w) = widget(app) {
        let _ = w.set_always_on_top(s.always_on_top);
    }
    let auto = app.autolaunch();
    let enabled = auto.is_enabled().unwrap_or(false);
    if s.autostart && !enabled {
        let _ = auto.enable();
    } else if !s.autostart && enabled {
        let _ = auto.disable();
    }
    if let Some(item) = app.state::<AppState>().always_on_top_item.lock().unwrap().as_ref() {
        let _ = item.set_checked(s.always_on_top);
    }
}

#[tauri::command]
fn get_settings(state: State<AppState>) -> Settings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
fn save_settings(app: AppHandle, state: State<AppState>, settings: Settings) -> Result<Settings, String> {
    let s = settings.sanitized();
    if !s.cloud_url.is_empty() {
        validate_url(&s.cloud_url)?;
    }
    validate_url(&s.local_url)?;
    if let Some(dir) = state.settings_path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    fs::write(&state.settings_path, serde_json::to_string_pretty(&s).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let mode_changed = state.settings.lock().unwrap().mode != s.mode;
    *state.settings.lock().unwrap() = s.clone();
    if mode_changed {
        *state.etag.lock().unwrap() = None;
    }
    apply_settings(&app, &s);
    Ok(s)
}

#[tauri::command]
fn set_token(state: State<AppState>, kind: String, token: String) -> Result<(), String> {
    let token = token.trim();
    validate_token(&kind, token)?;
    keyring_entry(&kind)?.set_password(token).map_err(|e| format!("could not save token: {e}"))?;
    *state.etag.lock().unwrap() = None;
    Ok(())
}

#[tauri::command]
fn is_configured(state: State<AppState>) -> bool {
    let s = state.settings.lock().unwrap().clone();
    if s.mode == "local" {
        read_token("local").is_some()
    } else {
        !s.cloud_url.is_empty() && read_token("cloud").is_some()
    }
}

#[tauri::command]
async fn fetch_widget(state: State<'_, AppState>) -> Result<FetchResult, String> {
    let s = state.settings.lock().unwrap().clone();
    let (base, kind) = if s.mode == "local" { (s.local_url.clone(), "local") } else { (s.cloud_url.clone(), "cloud") };
    if base.is_empty() {
        return Ok(FetchResult::err(0, "設定でダッシュボードの URL を入力してください"));
    }
    let url = match validate_url(&base).and_then(|u| u.join("/api/v1/widget?pools=8&sort=board").map_err(|_| "URL が正しくありません".to_string())) {
        Ok(u) => u,
        Err(e) => return Ok(FetchResult::err(0, e)),
    };
    let Some(token) = read_token(kind) else {
        return Ok(FetchResult::err(0, "トークンが保存されていません。設定を開いてください"));
    };
    let mut req = state.http.get(url).bearer_auth(token);
    if let Some(tag) = state.etag.lock().unwrap().clone() {
        req = req.header("if-none-match", tag);
    }
    let res = match req.send().await {
        Ok(r) => r,
        Err(e) if e.is_timeout() => return Ok(FetchResult::err(0, "タイムアウトしました")),
        Err(e) if e.is_connect() => {
            return Ok(FetchResult::err(0, if kind == "local" { "ローカルコレクターが動いていません（aiusage daemon --serve）" } else { "ダッシュボードに接続できません（オフライン？）" }))
        }
        Err(_) => return Ok(FetchResult::err(0, "ネットワークエラー")),
    };
    let status = res.status().as_u16();
    if status == 304 {
        return Ok(FetchResult { ok: true, not_modified: true, status, payload: None, error: None });
    }
    if status == 401 || status == 403 {
        return Ok(FetchResult::err(status, "トークンが拒否されました（無効化または種類違い）。設定で更新してください"));
    }
    if !(200..300).contains(&status) {
        return Ok(FetchResult::err(status, format!("サーバーエラー（HTTP {status}）")));
    }
    let tag = res.headers().get("etag").and_then(|v| v.to_str().ok()).map(str::to_string);
    match res.json::<serde_json::Value>().await {
        Ok(v) if v.get("version").is_some() && v.get("accounts").is_some() => {
            *state.etag.lock().unwrap() = tag;
            Ok(FetchResult { ok: true, not_modified: false, status, payload: Some(v), error: None })
        }
        _ => Ok(FetchResult::err(status, "予期しない応答")),
    }
}

/// Ask the local collector to collect now (only meaningful when it runs with --serve).
#[tauri::command]
async fn trigger_refresh(state: State<'_, AppState>) -> Result<bool, String> {
    let s = state.settings.lock().unwrap().clone();
    let Some(token) = read_token("local") else { return Ok(false) };
    let Ok(url) = validate_url(&s.local_url).and_then(|u| u.join("/api/v1/refresh").map_err(|e| e.to_string())) else { return Ok(false) };
    let ok = state.http.post(url).bearer_auth(token).send().await.map(|r| r.status().is_success()).unwrap_or(false);
    if ok {
        // give the collector a moment before the caller fetches again
        tokio_sleep(Duration::from_millis(1500)).await;
    }
    Ok(ok)
}

async fn tokio_sleep(d: Duration) {
    tauri::async_runtime::spawn_blocking(move || std::thread::sleep(d)).await.ok();
}

#[tauri::command]
fn open_dashboard(app: AppHandle, state: State<AppState>) -> Result<(), String> {
    let s = state.settings.lock().unwrap().clone();
    let target = if s.cloud_url.is_empty() { None } else { Some(s.cloud_url) };
    match target {
        Some(u) => {
            validate_url(&u)?;
            app.opener().open_url(u, None::<&str>).map_err(|e| e.to_string())
        }
        None => Err("ダッシュボードの URL が未設定です".into()),
    }
}

#[tauri::command]
fn notify(app: AppHandle, title: String, body: String) -> Result<(), String> {
    let t: String = title.chars().take(120).collect();
    let b: String = body.chars().take(240).collect();
    app.notification().builder().title(t).body(b).show().map_err(|e| e.to_string())
}

#[tauri::command]
fn hide_window(app: AppHandle) {
    if let Some(w) = widget(&app) {
        let _ = w.hide();
    }
}

fn build_tray(app: &AppHandle, s: &Settings) -> tauri::Result<CheckMenuItem<Wry>> {
    let show = MenuItem::with_id(app, "toggle", "ウィジェットを表示 / 隠す", true, None::<&str>)?;
    let refresh = MenuItem::with_id(app, "refresh", "今すぐ更新", true, None::<&str>)?;
    let top = CheckMenuItem::with_id(app, "top", "最前面に固定", true, s.always_on_top, None::<&str>)?;
    let dash = MenuItem::with_id(app, "dashboard", "Web ダッシュボードを開く", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "設定…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "終了", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&show, &refresh, &top, &sep1, &dash, &settings, &sep2, &quit])?;
    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("AI Usage")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "toggle" => toggle_widget(app),
            "refresh" => {
                show_widget(app);
                let _ = app.emit("refresh-requested", ());
            }
            "top" => {
                let state = app.state::<AppState>();
                let mut s = state.settings.lock().unwrap().clone();
                s.always_on_top = !s.always_on_top;
                let _ = save_settings(app.clone(), state, s);
                let _ = app.emit("settings-changed", ());
            }
            "dashboard" => {
                let _ = open_dashboard(app.clone(), app.state::<AppState>());
            }
            "settings" => {
                show_widget(app);
                let _ = app.emit("open-settings", ());
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                toggle_widget(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(top)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Must be first: a second launch focuses the running widget instead.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_widget(app)))
        .plugin(tauri_plugin_window_state::Builder::default().with_state_flags(StateFlags::all() & !StateFlags::VISIBLE).build())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--autostart"])))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let settings_path = app.path().app_config_dir()?.join("settings.json");
            let settings = load_settings(&settings_path);
            let http = reqwest::Client::builder()
                .timeout(Duration::from_secs(20))
                .user_agent(concat!("aiusage-widget/", env!("CARGO_PKG_VERSION")))
                .build()?;
            app.manage(AppState {
                settings: Mutex::new(settings.clone()),
                etag: Mutex::new(None),
                settings_path,
                http,
                always_on_top_item: Mutex::new(None),
            });
            let top = build_tray(app.handle(), &settings)?;
            *app.state::<AppState>().always_on_top_item.lock().unwrap() = Some(top);
            if let Some(w) = widget(app.handle()) {
                ensure_on_screen(&w);
                let _ = w.set_always_on_top(settings.always_on_top);
                let hidden = std::env::args().any(|a| a == "--hidden");
                if !hidden {
                    let _ = w.show();
                }
                let w2 = w.clone();
                w.on_window_event(move |e| {
                    if let WindowEvent::CloseRequested { api, .. } = e {
                        // Closing hides to the tray; use the tray menu to quit.
                        api.prevent_close();
                        let _ = w2.hide();
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            set_token,
            is_configured,
            fetch_widget,
            trigger_refresh,
            open_dashboard,
            notify,
            hide_window
        ])
        .run(tauri::generate_context!())
        .expect("error while running the AI Usage widget");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_require_https_except_loopback() {
        assert!(validate_url("https://usage.example.com").is_ok());
        assert!(validate_url("http://127.0.0.1:47820").is_ok());
        assert!(validate_url("http://localhost:3000").is_ok());
        assert!(validate_url("http://usage.example.com").is_err());
        assert!(validate_url("file:///etc/passwd").is_err());
        assert!(validate_url("not a url").is_err());
    }

    #[test]
    fn only_read_only_tokens_are_accepted_for_the_cloud() {
        assert!(validate_token("cloud", "aiu_wid_abcdefghijklmnopqrstuvwxyz012345").is_ok());
        assert!(validate_token("cloud", "aiu_dev_abcdefghijklmnopqrstuvwxyz012345").is_err());
        assert!(validate_token("cloud", "aiu_wid_short").is_err());
        assert!(validate_token("cloud", "aiu_wid_abcdefghijklmnopqrstu vwxyz").is_err());
        assert!(validate_token("local", "aiu_loc_abcdefghijklmnopqrstuvwxyz012345").is_ok());
        assert!(validate_token("local", "aiu_wid_abcdefghijklmnopqrstuvwxyz012345").is_err());
    }

    #[test]
    fn settings_are_sanitized() {
        let s = Settings { poll_seconds: 5, opacity: 500, notify_threshold: 300, mode: "weird".into(), cloud_url: " https://x.example/ ".into(), ..Default::default() }.sanitized();
        assert_eq!(s.poll_seconds, 60);
        assert_eq!(s.opacity, 100);
        assert_eq!(s.notify_threshold, 99);
        assert_eq!(s.mode, "cloud");
        assert_eq!(s.view, "list");
        assert_eq!(s.cloud_url, "https://x.example");
        let d = Settings { view: "dial".into(), ..Default::default() }.sanitized();
        assert_eq!(d.view, "dial");
    }

    #[test]
    fn settings_json_never_contains_tokens() {
        let json = serde_json::to_string(&Settings::default()).unwrap();
        assert!(!json.contains("token"));
    }
}
