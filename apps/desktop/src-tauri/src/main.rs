#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod attachments;
mod run_control;
mod sidecar;
mod terminal;
mod updater;
mod workspace;

use attachments::PendingDrops;
use sidecar::{Connection, Sidecar};
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::Instant;
use tauri::webview::NewWindowResponse;
use tauri::{DragDropEvent, Manager, RunEvent, State, WebviewWindowBuilder, WindowEvent};
use terminal::Terminals;
use workspace::Workspace;

#[tauri::command]
async fn get_core_connection(
    app: tauri::AppHandle,
    sidecar: State<'_, Arc<Sidecar>>,
) -> Result<Connection, String> {
    let sidecar = Arc::clone(&sidecar);
    tauri::async_runtime::spawn_blocking(move || sidecar.connect(&app))
        .await
        .map_err(|_| "Could not start the local orchestrator.".to_owned())?
}

fn validate_external_url(raw: &str) -> Result<String, String> {
    if raw.is_empty() || raw.len() > 2048 || raw.bytes().any(|byte| byte.is_ascii_control()) {
        return Err("The URL is empty, too long, or contains control characters.".into());
    }
    let url = tauri::Url::parse(raw).map_err(|_| "Enter a valid HTTP or HTTPS URL.")?;
    if !matches!(url.scheme(), "http" | "https") || !url.has_host() {
        return Err("Only HTTP and HTTPS URLs with a host can be opened.".into());
    }
    Ok(url.into())
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let validated = validate_external_url(&url)?;
    #[cfg(target_os = "macos")]
    let child = Command::new("open").arg("--").arg(&validated).spawn();
    #[cfg(windows)]
    let child = Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", &validated])
        .spawn();
    #[cfg(not(any(target_os = "macos", windows)))]
    let child = Command::new("xdg-open").arg(&validated).spawn();

    let mut child = child.map_err(|_| "Could not open the URL in the default browser.")?;
    // Reap the launcher in the background.
    drop(tauri::async_runtime::spawn_blocking(move || child.wait()));
    Ok(())
}

// GUI apps on macOS and Windows often miss user-installed CLI folders from a login shell PATH.
fn local_path(app: &tauri::AppHandle) -> Option<OsString> {
    cli_search_path(
        std::env::var_os("PATH").as_deref(),
        app.path().home_dir().ok().as_deref(),
    )
}

fn cli_search_path(inherited: Option<&OsStr>, home: Option<&Path>) -> Option<OsString> {
    let mut paths: Vec<PathBuf> = inherited
        .into_iter()
        .flat_map(std::env::split_paths)
        .collect();
    let home = home.filter(|path| path.is_absolute());
    if let Some(home) = home {
        #[cfg(unix)]
        paths.extend(
            [".local/bin", ".bun/bin", ".cargo/bin", "bin"]
                .map(|relative| home.join(relative))
                .into_iter(),
        );
        #[cfg(windows)]
        paths.extend(
            [".bun\\bin", ".cargo\\bin", ".local\\bin"]
                .map(|relative| home.join(relative))
                .into_iter(),
        );
    }
    #[cfg(unix)]
    paths.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from));
    #[cfg(unix)]
    if let Some(home) = home {
        paths.extend(
            [
                ".opencode/bin",
                ".kimi-code/bin",
                ".volta/bin",
                ".npm-global/bin",
                ".mise/shims",
                ".asdf/shims",
                ".nvm/current/bin",
                ".fnm/current/bin",
            ]
            .map(|relative| home.join(relative)),
        );
        #[cfg(target_os = "macos")]
        let pnpm = home.join("Library/pnpm");
        #[cfg(not(target_os = "macos"))]
        let pnpm = home.join(".local/share/pnpm");
        // pnpm 11+ uses bin/; previous installations put global commands in its parent.
        paths.extend([pnpm.join("bin"), pnpm]);
    }
    #[cfg(windows)]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            paths.push(PathBuf::from(appdata).join("npm"));
        }
        if let Some(local_appdata) = std::env::var_os("LOCALAPPDATA") {
            let base = PathBuf::from(local_appdata);
            paths.push(base.join("Programs").join("Ollama"));
            paths.push(base.join("Microsoft").join("WindowsApps"));
            paths.push(base.join("Volta").join("bin"));
            paths.push(base.join("pnpm").join("bin"));
            paths.push(base.join("pnpm"));
        }
    }
    std::env::join_paths(paths.into_iter().filter(|path| path.is_absolute())).ok()
}

#[cfg(target_os = "macos")]
const QUIT_MENU_ID: &str = "uya-quit";

#[cfg(target_os = "macos")]
fn macos_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};

    // The native Quit selector terminates the process without requesting a window
    // close. Replace only that item and retain Tauri's standard menus and shortcuts.
    let menu = Menu::default(app)?;
    let quit_title = PredefinedMenuItem::quit(app, None)?.text()?;
    if let Some(application) = menu.items()?.first().and_then(|item| item.as_submenu()) {
        for (index, item) in application.items()?.iter().enumerate() {
            let Some(predefined) = item.as_predefined_menuitem() else {
                continue;
            };
            if predefined.text()? == quit_title {
                let quit = MenuItem::with_id(app, QUIT_MENU_ID, quit_title, true, Some("Cmd+Q"))?;
                application.remove(predefined)?;
                application.insert(&quit, index)?;
                break;
            }
        }
    }
    Ok(menu)
}

fn main() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(macos_menu).on_menu_event(|app, event| {
        if event.id() == QUIT_MENU_ID {
            if let Some(window) = app.get_webview_window("main") {
                // A pending confirmation must be visible even when Uya was minimized.
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
                let _ = window.close();
            } else {
                app.exit(0);
            }
        }
    });
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .manage(Arc::new(Sidecar::default()))
        .manage(Arc::new(Terminals::default()))
        .manage(Workspace::default())
        .manage(Arc::new(PendingDrops::default()))
        .on_window_event(|window, event| {
            if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
                window
                    .state::<Arc<PendingDrops>>()
                    .record(window.label(), paths, Instant::now());
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_core_connection,
            run_control::run_control,
            open_external_url,
            updater::get_app_update_info,
            #[cfg(any(target_os = "macos", windows))]
            updater::prepare_app_update,
            #[cfg(any(target_os = "macos", windows))]
            updater::install_app_update,
            workspace::select_workspace,
            workspace::list_recent_workspaces,
            workspace::prepare_recent_workspace,
            workspace::activate_workspace,
            workspace::deactivate_workspace,
            attachments::select_attachments,
            attachments::read_dropped_attachments,
            terminal::pty_open,
            terminal::pty_write,
            terminal::pty_resize,
            terminal::pty_close
        ])
        .setup(|app| {
            #[cfg(any(target_os = "macos", windows))]
            updater::configure(app)?;
            let window_config = &app.config().app.windows[0];
            let window = WebviewWindowBuilder::from_config(app, window_config)?;
            #[cfg(target_os = "macos")]
            let window = window
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(12.0, 24.0));
            window
                .on_navigation(|url| {
                    let scheme = url.scheme();
                    let host = url.host_str();
                    let bundled = (scheme == "tauri" && host == Some("localhost"))
                        || ((scheme == "http" || scheme == "https")
                            && host == Some("tauri.localhost"));
                    let dev = tauri::is_dev()
                        && scheme == "http"
                        && host == Some("127.0.0.1")
                        && url.port() == Some(1420);
                    bundled || dev
                })
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Could not initialize Uya.");

    app.run(|app, event| {
        match event {
            // The only Windows webview is gone at this point, even if the native
            // event loop lingers. A cancelled close never reaches Destroyed.
            #[cfg(windows)]
            RunEvent::WindowEvent {
                label,
                event: WindowEvent::Destroyed,
                ..
            } if label == "main" => shutdown_native_services(app),
            RunEvent::Exit => shutdown_native_services(app),
            _ => {}
        }
    });
}

fn shutdown_native_services(app: &tauri::AppHandle) {
    app.state::<Arc<Terminals>>().shutdown();
    app.state::<Arc<Sidecar>>().shutdown();
}

#[cfg(test)]
mod tests {
    #[cfg(unix)]
    use super::cli_search_path;
    use super::validate_external_url;
    #[cfg(unix)]
    use std::path::{Path, PathBuf};

    #[cfg(unix)]
    #[test]
    fn cli_search_path_includes_user_cli_and_version_manager_dirs() {
        let home = Path::new("/Users/example");
        let path = cli_search_path(Some("/usr/bin:/bin".as_ref()), Some(home)).unwrap();
        let entries: Vec<PathBuf> = std::env::split_paths(&path).collect();
        for relative in [
            ".kimi-code/bin",
            ".npm-global/bin",
            ".mise/shims",
            ".asdf/shims",
            ".nvm/current/bin",
            ".fnm/current/bin",
        ] {
            let expected = home.join(relative);
            assert!(
                entries.contains(&expected),
                "missing expected CLI path {}",
                expected.display()
            );
        }
    }

    #[test]
    fn external_urls_accept_http_and_https() {
        assert_eq!(
            validate_external_url("http://localhost:1420/").unwrap(),
            "http://localhost:1420/"
        );
        assert_eq!(
            validate_external_url("HTTPS://Example.com/a b").unwrap(),
            "https://example.com/a%20b"
        );
    }

    #[test]
    fn external_urls_reject_other_schemes_and_missing_or_invalid_hosts() {
        for url in [
            "",
            "file:///tmp/example",
            "javascript:alert(1)",
            "data:text/plain,example",
            "mailto:example@example.com",
            "https://",
            "http://?query",
            "https://bad host/",
            "example.com",
        ] {
            assert!(validate_external_url(url).is_err(), "accepted {url:?}");
        }
    }

    #[test]
    fn external_urls_reject_ascii_controls_and_enforce_the_length_limit() {
        for control in (0..=0x1f).chain([0x7f]) {
            let url = format!("https://example.com/{}", char::from(control));
            assert!(validate_external_url(&url).is_err(), "accepted {url:?}");
        }
        let base = "https://example.com/";
        let mut url = format!("{base}{}", "a".repeat(2048 - base.len()));
        assert!(validate_external_url(&url).is_ok());
        url.push('a');
        assert!(validate_external_url(&url).is_err());
    }
}
