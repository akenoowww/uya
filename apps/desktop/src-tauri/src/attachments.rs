use crate::workspace::canonicalize_clean;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::Serialize;
use std::fs::{self, Metadata, OpenOptions};
use std::io::Read;
#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
#[cfg(windows)]
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

const MAX_FILES: usize = 20;
const MAX_MEDIA_BYTES: u64 = 10 * 1024 * 1024;
const MAX_TOTAL_MEDIA_BYTES: u64 = 20 * 1024 * 1024;
const MAX_INLINE_TEXT_BYTES: u64 = 128 * 1024;
const MAX_WORKSPACE_TEXT_BYTES: u64 = 256 * 1024;
const DROP_TTL: Duration = Duration::from_secs(30);
const DROP_REQUIRED: &str = "Drop these files onto this window again to attach them.";
const ATTACHMENT_CHANGED: &str = "The attachment changed while opening. Choose it again.";

#[derive(Default)]
pub struct PendingDrops(Mutex<Option<PendingDrop>>);

struct PendingDrop {
    window: String,
    expires: Instant,
    files: Vec<AttachmentSource>,
}

impl PendingDrops {
    pub fn record(&self, window: &str, paths: &[PathBuf], now: Instant) {
        if let Ok(mut pending) = self.0.lock() {
            *pending = (!paths.is_empty() && paths.len() <= MAX_FILES).then(|| PendingDrop {
                window: window.into(),
                expires: now + DROP_TTL,
                files: paths.iter().cloned().map(AttachmentSource::new).collect(),
            });
        }
    }

    fn take(
        &self,
        window: &str,
        paths: &[PathBuf],
        now: Instant,
    ) -> Result<Vec<AttachmentSource>, String> {
        let mut pending = self.0.lock().map_err(|_| DROP_REQUIRED.to_owned())?;
        if pending.as_ref().is_some_and(|drop| now >= drop.expires) {
            *pending = None;
        }
        if pending.as_ref().is_some_and(|drop| {
            drop.window == window && drop.files.iter().map(|file| &file.requested).eq(paths)
        }) {
            return Ok(pending.take().unwrap().files);
        }
        Err(DROP_REQUIRED.into())
    }
}

struct AttachmentSource {
    requested: PathBuf,
    resolved: Result<ResolvedAttachment, &'static str>,
}

impl AttachmentSource {
    fn new(requested: PathBuf) -> Self {
        let resolved = inspect_attachment(&requested);
        Self {
            requested,
            resolved,
        }
    }
}

struct ResolvedAttachment {
    path: PathBuf,
    metadata: Metadata,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativePickedFile {
    name: String,
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    workspace_relative_path: Option<String>,
    mime_type: String,
    kind: String,
    bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

impl NativePickedFile {
    fn new(path: &Path) -> Self {
        Self {
            name: path
                .file_name()
                .unwrap_or(path.as_os_str())
                .to_string_lossy()
                .into_owned(),
            path: path.to_string_lossy().into_owned(),
            workspace_relative_path: None,
            mime_type: "application/octet-stream".into(),
            kind: "error".into(),
            bytes: 0,
            text: None,
            base64: None,
            error: None,
        }
    }
}

fn protected_path(path: &Path) -> bool {
    // Keep the rules in sync with packages/protocol/src/workspace-file-policy.ts.
    let mut parts = path
        .components()
        .filter_map(|component| match component {
            Component::Normal(part) => Some(part),
            _ => None,
        })
        .peekable();
    let mut after_var = false;
    while let Some(part) = parts.next() {
        let lower = part.to_string_lossy().to_lowercase();
        let name = lower.as_str();
        #[cfg(windows)]
        let name = name.trim_end_matches([' ', '.']);
        if (after_var && name == "ai") || protected_name(name, parts.peek().is_none()) {
            return true;
        }
        after_var = name == "var";
    }
    false
}

fn dotenv_is_example(name: &str) -> Option<bool> {
    let prefix_rest = [".envrc", ".env"].into_iter().find_map(|prefix| {
        name.strip_prefix(prefix)
            .filter(|rest| rest.is_empty() || rest.starts_with('.'))
    });
    let example_suffix = [".env.example", ".envrc.example"]
        .into_iter()
        .any(|suffix| name.ends_with(suffix));
    if prefix_rest.is_none()
        && !example_suffix
        && !name.ends_with(".env")
        && !name.ends_with(".envrc")
    {
        return None;
    }
    Some(
        example_suffix
            || name.ends_with(".example.env")
            || name.ends_with(".example.envrc")
            || prefix_rest
                .and_then(|rest| rest.strip_suffix(".example"))
                .is_some_and(|middle| {
                    middle.is_empty()
                        || middle.strip_prefix('.').is_some_and(|parts| {
                            parts.split('.').all(|part| {
                                !part.is_empty()
                                    && part.bytes().all(|byte| {
                                        byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')
                                    })
                            })
                        })
                }),
    )
}

fn protected_name(name: &str, is_file: bool) -> bool {
    let (stem, extension) = name.rsplit_once('.').unwrap_or((name, ""));
    let key = name.split('.').next().unwrap_or(name);
    let key = key.strip_suffix("_sk").unwrap_or(key);
    if matches!(
        name,
        ".aws"
            | ".azure"
            | ".claude"
            | ".codex"
            | ".config"
            | ".continue"
            | ".docker"
            | ".gemini"
            | ".git"
            | ".gnupg"
            | ".kimi"
            | ".kimi-code"
            | ".kube"
            | ".netrc"
            | ".npmrc"
            | ".ollama"
            | ".opencode"
            | ".pypirc"
            | ".qwen"
            | ".ssh"
            | "secrets"
            | "credentials"
            | "keychains"
            | "private-keys"
            | ".secrets"
            | ".credentials"
    ) || matches!(
        extension,
        "key" | "pem" | "p12" | "pfx" | "jks" | "keystore"
    ) || matches!(key, "id_rsa" | "id_dsa" | "id_ecdsa" | "id_ed25519")
    {
        return true;
    }
    if let Some(is_example) = dotenv_is_example(name) {
        return !is_file || !is_example;
    }
    let config_extensions = ["json", "jsonc", "yaml", "yml", "toml", "ini", "conf", "cfg"];
    if is_file
        && ((stem.ends_with(".example") && config_extensions.contains(&extension))
            || (extension == "example"
                && stem
                    .rsplit_once('.')
                    .is_some_and(|(_, ext)| config_extensions.contains(&ext))))
    {
        return false;
    }
    if name.starts_with(".aider.conf.") {
        return true;
    }
    if is_file
        && !stem.is_empty()
        && matches!(
            extension,
            "c" | "cc"
                | "cpp"
                | "cs"
                | "cts"
                | "dart"
                | "ex"
                | "exs"
                | "go"
                | "h"
                | "hpp"
                | "java"
                | "js"
                | "jsx"
                | "kt"
                | "kts"
                | "lua"
                | "mjs"
                | "cjs"
                | "mts"
                | "php"
                | "py"
                | "pyi"
                | "rb"
                | "rs"
                | "scala"
                | "sql"
                | "swift"
                | "ts"
                | "tsx"
                | "vue"
                | "svelte"
        )
    {
        return false;
    }
    [
        "credential",
        "secret",
        "api_key",
        "api-key",
        "apikey",
        "access_token",
        "access-token",
        "accesstoken",
        "private_key",
        "private-key",
        "privatekey",
        "private_api",
        "private-api",
        "privateapi",
        "service_account",
        "service-account",
        "serviceaccount",
    ]
    .iter()
    .any(|pattern| name.contains(pattern))
        || (matches!(extension, "json" | "jsonc" | "yaml" | "yml" | "toml")
            && ["auth", "provider", "providers", "model", "models"]
                .into_iter()
                .any(|prefix| {
                    stem.strip_prefix(prefix).is_some_and(|rest| {
                        rest.is_empty() || (rest.len() > 1 && rest.starts_with(['.', '_', '-']))
                    })
                }))
}

fn is_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    if metadata.file_attributes() & 0x400 != 0 {
        // FILE_ATTRIBUTE_REPARSE_POINT includes directory junctions.
        return true;
    }
    metadata.file_type().is_symlink()
}

fn check_parent_directories(path: &Path) -> Result<(), &'static str> {
    for parent in path
        .ancestors()
        .skip(1)
        .take_while(|part| part.file_name().is_some())
    {
        let metadata =
            fs::symlink_metadata(parent).map_err(|_| "Could not open the attachment folder.")?;
        #[cfg(target_os = "macos")]
        if is_link(&metadata)
            && ["/tmp", "/var", "/etc"]
                .iter()
                .any(|alias| Path::new(alias) == parent)
        {
            // macOS uses these system links even for ordinary Finder paths.
            if canonicalize_clean(parent).ok().as_deref()
                == Some(
                    Path::new("/private")
                        .join(parent.file_name().unwrap())
                        .as_path(),
                )
            {
                continue;
            }
        }
        if is_link(&metadata) {
            return Err("Attach files from their original folder instead of a symbolic link.");
        }
    }
    Ok(())
}

fn ensure_regular(metadata: &Metadata) -> Result<(), &'static str> {
    if is_link(metadata) || !metadata.is_file() {
        return Err("Only regular files can be attached. Choose the original file instead of a link or folder.");
    }
    Ok(())
}

fn same_file(first: &Metadata, current: &Metadata) -> bool {
    #[cfg(unix)]
    if first.dev() != current.dev()
        || first.ino() != current.ino()
        || first.ctime() != current.ctime()
        || first.ctime_nsec() != current.ctime_nsec()
    {
        return false;
    }
    #[cfg(windows)]
    if first.creation_time() != current.creation_time() {
        return false;
    }
    first.len() == current.len() && first.modified().ok() == current.modified().ok()
}

fn infer_mime_type(path: &Path) -> &'static str {
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default();
    match extension.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "tar" => "application/x-tar",
        "gz" | "tgz" => "application/gzip",
        "7z" => "application/x-7z-compressed",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "json" => "application/json",
        "csv" => "text/csv",
        "txt" | "log" | "ts" => "text/plain",
        "md" => "text/markdown",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "sqlite" | "sqlite3" => "application/vnd.sqlite3",
        _ => "application/octet-stream",
    }
}

fn media_mime_type(data: &[u8]) -> Option<&'static str> {
    match data {
        [0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n', ..] => Some("image/png"),
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => Some("image/gif"),
        [b'%', b'P', b'D', b'F', b'-', ..] => Some("application/pdf"),
        _ => None,
    }
}

fn workspace_relative_path(path: &Path, workspace: Option<&Path>) -> Option<String> {
    let relative = path.strip_prefix(workspace?).ok()?;
    let relative = relative.to_str()?;
    #[cfg(windows)]
    let relative = relative.replace('\\', "/");
    if relative.is_empty()
        || relative
            .chars()
            .any(|char| char == '\\' || char.is_control())
    {
        return None;
    }
    Some(relative.into())
}

fn inspect_attachment(requested: &Path) -> Result<ResolvedAttachment, &'static str> {
    if requested.to_str().is_none() {
        return Err("The selected file path is not UTF-8.");
    }
    if !requested.is_absolute()
        || requested
            .components()
            .any(|part| part == Component::ParentDir)
    {
        return Err("Choose a local file with an absolute path.");
    }
    #[cfg(windows)]
    if requested.components().any(|part| match part {
        Component::Prefix(prefix) => !matches!(
            prefix.kind(),
            std::path::Prefix::Disk(_)
                | std::path::Prefix::UNC(..)
                | std::path::Prefix::VerbatimDisk(_)
                | std::path::Prefix::VerbatimUNC(..)
        ),
        Component::Normal(part) => part.to_string_lossy().contains(':'),
        _ => false,
    }) {
        return Err("Choose a regular local file.");
    }
    if protected_path(requested) {
        return Err("This file is in a protected location or has a protected name.");
    }
    let metadata =
        fs::symlink_metadata(requested).map_err(|_| "Could not access the attachment.")?;
    ensure_regular(&metadata)?;
    check_parent_directories(requested)?;
    let path =
        canonicalize_clean(requested).map_err(|_| "Could not resolve the attachment path.")?;
    if protected_path(&path) {
        return Err("This file is in a protected location or has a protected name.");
    }
    Ok(ResolvedAttachment { path, metadata })
}

fn read_file(
    picked: &mut NativePickedFile,
    resolved: &ResolvedAttachment,
    workspace: Option<&Path>,
    remaining_media: &mut u64,
) -> Result<(), &'static str> {
    let ResolvedAttachment { path, metadata } = resolved;
    check_parent_directories(path)?;
    let current = fs::symlink_metadata(path).map_err(|_| ATTACHMENT_CHANGED)?;
    ensure_regular(&current)?;
    if !same_file(metadata, &current) {
        return Err(ATTACHMENT_CHANGED);
    }

    let len = metadata.len();
    let inferred_mime_type = infer_mime_type(path);
    picked.path = path.to_string_lossy().into_owned();
    picked.bytes = len;
    picked.mime_type = inferred_mime_type.into();
    picked.kind = "file".into();

    let relative = workspace_relative_path(path, workspace);
    let text_limit = if relative.is_some() {
        MAX_WORKSPACE_TEXT_BYTES
    } else {
        MAX_INLINE_TEXT_BYTES
    };
    let media_limit = MAX_MEDIA_BYTES.min(*remaining_media);
    let expects_media = matches!(
        inferred_mime_type,
        "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "application/pdf"
    );
    let candidate_limit = if expects_media {
        media_limit
    } else {
        text_limit
    };
    if len > candidate_limit {
        return Ok(());
    }

    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    #[cfg(windows)]
    options.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    let mut file = options
        .open(path)
        .map_err(|_| "Could not open the attachment.")?;
    let opened = file
        .metadata()
        .map_err(|_| "Could not verify the attachment.")?;
    ensure_regular(&opened)?;
    if !same_file(metadata, &opened) {
        return Err(ATTACHMENT_CHANGED);
    }

    // Verify media signatures before reading the body, including on small files with generic extensions.
    let mut header = [0; 12];
    let header_len = len.min(header.len() as u64) as usize;
    let header = &mut header[..header_len];
    file.read_exact(header)
        .map_err(|_| "Could not read the attachment.")?;
    let media_type = media_mime_type(header);
    let limit = if let Some(mime_type) = media_type {
        picked.mime_type = mime_type.into();
        media_limit
    } else {
        text_limit
    };
    if len > limit {
        if !same_file(&opened, &file.metadata().map_err(|_| ATTACHMENT_CHANGED)?) {
            return Err(ATTACHMENT_CHANGED);
        }
        return Ok(());
    }
    let mut bytes = Vec::with_capacity(len as usize);
    bytes.extend_from_slice(header);
    file.by_ref()
        .take(len + 1 - header_len as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the attachment.")?;
    if bytes.len() as u64 != len
        || !same_file(&opened, &file.metadata().map_err(|_| ATTACHMENT_CHANGED)?)
    {
        return Err(ATTACHMENT_CHANGED);
    }

    if let Some(mime_type) = media_type {
        picked.kind = if mime_type == "application/pdf" {
            "document"
        } else {
            "image"
        }
        .into();
        picked.base64 = Some(STANDARD.encode(bytes));
        *remaining_media -= len;
    } else if let Ok(text) = String::from_utf8(bytes) {
        if !text.contains('\0') {
            picked.kind = "text".into();
            picked.mime_type = "text/plain".into();
            picked.workspace_relative_path = relative;
            if len <= MAX_INLINE_TEXT_BYTES {
                picked.text = Some(text);
            }
        }
    }
    Ok(())
}

fn read_source(
    source: &AttachmentSource,
    workspace: Option<&Path>,
    remaining_media: &mut u64,
) -> NativePickedFile {
    let mut picked = NativePickedFile::new(&source.requested);
    picked.error = source
        .resolved
        .as_ref()
        .map_err(|error| *error)
        .and_then(|resolved| read_file(&mut picked, resolved, workspace, remaining_media))
        .err()
        .map(str::to_owned);
    if picked.error.is_some() {
        picked.kind = "error".into();
    }
    picked
}

fn check_file_count(count: usize) -> Result<(), String> {
    if count > MAX_FILES {
        return Err(format!("Choose up to {MAX_FILES} attachments at a time."));
    }
    Ok(())
}

fn read_attachments(
    paths: Vec<PathBuf>,
    workspace_path: Option<String>,
) -> Result<Vec<NativePickedFile>, String> {
    check_file_count(paths.len())?;
    Ok(read_sources(
        paths.into_iter().map(AttachmentSource::new),
        workspace_path,
    ))
}

fn read_sources(
    sources: impl IntoIterator<Item = AttachmentSource>,
    workspace_path: Option<String>,
) -> Vec<NativePickedFile> {
    let workspace = workspace_path
        .as_deref()
        .map(Path::new)
        .filter(|path| path.is_absolute())
        .and_then(|path| canonicalize_clean(path).ok())
        .filter(|path| path.is_dir());
    let mut remaining_media = MAX_TOTAL_MEDIA_BYTES;
    sources
        .into_iter()
        .map(|source| read_source(&source, workspace.as_deref(), &mut remaining_media))
        .collect()
}

#[tauri::command]
pub async fn select_attachments(
    window: WebviewWindow,
    workspace_path: Option<String>,
) -> Result<Vec<NativePickedFile>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let chosen = window
            .dialog()
            .file()
            .set_title("Attach Files")
            .set_parent(&window)
            .blocking_pick_files();
        let Some(chosen) = chosen else {
            return Ok(Vec::new());
        };
        check_file_count(chosen.len())?;
        let paths = chosen
            .into_iter()
            .map(|file| {
                file.into_path()
                    .map_err(|_| "Choose local files.".to_owned())
            })
            .collect::<Result<Vec<_>, _>>()?;
        read_attachments(paths, workspace_path)
    })
    .await
    .map_err(|_| "Could not select attachments.".to_owned())?
}

#[tauri::command]
pub async fn read_dropped_attachments(
    window: WebviewWindow,
    pending: State<'_, Arc<PendingDrops>>,
    paths: Vec<String>,
    workspace_path: Option<String>,
) -> Result<Vec<NativePickedFile>, String> {
    check_file_count(paths.len())?;
    let window_label = window.label().to_owned();
    let pending = Arc::clone(&pending);
    tauri::async_runtime::spawn_blocking(move || {
        let paths = paths.into_iter().map(PathBuf::from).collect::<Vec<_>>();
        let sources = pending.take(&window_label, &paths, Instant::now())?;
        Ok(read_sources(sources, workspace_path))
    })
    .await
    .map_err(|_| "Could not read dropped attachments.".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let nonce = getrandom::u64().unwrap();
            let path = std::env::temp_dir().join(format!("uya-attachments-{nonce:016x}"));
            fs::create_dir(&path).unwrap();
            Self(canonicalize_clean(&path).unwrap())
        }

        fn write(&self, name: &str, data: &[u8]) -> PathBuf {
            let path = self.0.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, data).unwrap();
            path
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn read_attachment(path: &Path, workspace: Option<&Path>) -> NativePickedFile {
        let mut remaining_media = MAX_TOTAL_MEDIA_BYTES;
        read_source(
            &AttachmentSource::new(path.into()),
            workspace,
            &mut remaining_media,
        )
    }

    #[test]
    fn native_drop_is_window_bound_and_consumed_once() {
        let fixture = Fixture::new();
        let path = fixture.write("dropped.txt", b"dropped");
        let other = fixture.write("other.txt", b"other");
        let paths = [path];
        let pending = PendingDrops::default();
        let now = Instant::now();

        assert!(pending.take("main", &paths, now).is_err());
        pending.record("main", &paths, now);
        assert!(pending.take("other-window", &paths, now).is_err());
        assert!(pending.take("main", &[other], now).is_err());
        let files = read_sources(pending.take("main", &paths, now).unwrap(), None);
        assert_eq!(files[0].text.as_deref(), Some("dropped"));
        assert!(pending.take("main", &paths, now).is_err());

        pending.record("main", &paths, now);
        assert!(pending.take("main", &paths, now + DROP_TTL).is_err());
    }

    #[test]
    fn file_changed_after_native_drop_is_rejected() {
        let fixture = Fixture::new();
        let paths = [
            fixture.write("dropped.txt", b"original"),
            fixture.write("large.zip", b"PK\x03\x04\0"),
        ];
        OpenOptions::new()
            .write(true)
            .open(&paths[1])
            .unwrap()
            .set_len(MAX_WORKSPACE_TEXT_BYTES + 1)
            .unwrap();
        let pending = PendingDrops::default();
        let now = Instant::now();
        pending.record("main", &paths, now);
        fs::write(&paths[0], b"replaced file").unwrap();
        fs::remove_file(&paths[1]).unwrap();
        let files = read_sources(pending.take("main", &paths, now).unwrap(), None);
        for file in &files {
            assert_eq!(file.kind, "error");
            assert!(file.text.is_none() && file.base64.is_none());
            assert_eq!(file.error.as_deref(), Some(ATTACHMENT_CHANGED));
        }
    }

    #[test]
    fn uses_file_paths_after_spending_the_inline_media_budget() {
        let fixture = Fixture::new();
        let paths = [
            fixture.write("first.png", b"\x89PNG\r\n\x1a\n"),
            fixture.write("second.pdf", b"%PDF-1.7\n"),
            fixture.write("overflow.gif", b"GIF89a"),
            fixture.write("signature.dat", b"GIF89a"),
            fixture.write("notes.txt", b"text still fits"),
        ];
        for path in &paths[..2] {
            OpenOptions::new()
                .write(true)
                .open(path)
                .unwrap()
                .set_len(MAX_MEDIA_BYTES)
                .unwrap();
        }
        let files = read_attachments(paths.to_vec(), None).unwrap();
        assert_eq!(files[0].kind, "image");
        assert_eq!(files[1].kind, "document");
        assert_eq!(files[0].bytes + files[1].bytes, MAX_TOTAL_MEDIA_BYTES);
        for (overflow, path) in files[2..4].iter().zip(&paths[2..4]) {
            assert_eq!(overflow.kind, "file");
            assert_eq!(overflow.path, path.to_string_lossy());
            assert_eq!(overflow.mime_type, "image/gif");
            assert!(
                overflow.error.is_none() && overflow.base64.is_none() && overflow.text.is_none()
            );
        }
        assert_eq!(files[4].text.as_deref(), Some("text still fits"));
    }

    #[test]
    fn returns_text_and_canonical_workspace_relative_paths() {
        let fixture = Fixture::new();
        let path = fixture.write("project/docs/notes.txt", "Сәлем\n".as_bytes());
        let workspace = fixture.0.join("project");
        let workspace_path = workspace.to_string_lossy().into_owned();
        let files = read_attachments(vec![path], Some(workspace_path)).unwrap();
        let picked = &files[0];
        assert_eq!(picked.kind, "text");
        let expected_path = workspace.join("docs").join("notes.txt");
        assert_eq!(picked.path, expected_path.to_string_lossy());
        assert_eq!(picked.text.as_deref(), Some("Сәлем\n"));
        let json = serde_json::to_value(picked).unwrap();
        assert_eq!(json["name"], "notes.txt");
        assert_eq!(json["mimeType"], "text/plain");
        assert_eq!(json["workspaceRelativePath"], "docs/notes.txt");
        assert_eq!(json["bytes"], "Сәлем\n".len());
        assert!(json.get("base64").is_none());
    }

    #[test]
    fn uses_file_paths_for_text_that_exceeds_the_inline_limits() {
        let fixture = Fixture::new();
        let path = fixture.write(
            "project/larger.txt",
            &vec![b'a'; MAX_INLINE_TEXT_BYTES as usize + 1],
        );
        let workspace = fixture.0.join("project");
        let external = read_attachment(&path, None);
        assert_eq!(external.kind, "file");
        let expected_path = workspace.join("larger.txt");
        assert_eq!(external.path, expected_path.to_string_lossy());
        assert_eq!(external.mime_type, "text/plain");
        assert_eq!(external.bytes, MAX_INLINE_TEXT_BYTES + 1);
        assert!(external.error.is_none() && external.text.is_none());
        let picked = read_attachment(&path, Some(&workspace));
        assert_eq!(picked.kind, "text");
        assert_eq!(
            picked.workspace_relative_path.as_deref(),
            Some("larger.txt")
        );
        assert!(picked.text.is_none());
        let too_large = fixture.write(
            "project/huge.txt",
            &vec![b'a'; MAX_WORKSPACE_TEXT_BYTES as usize + 1],
        );
        let large = read_attachment(&too_large, Some(&workspace));
        assert_eq!(large.kind, "file");
        assert_eq!(large.bytes, MAX_WORKSPACE_TEXT_BYTES + 1);
        assert!(large.error.is_none() && large.text.is_none());
        let outside = fixture.write("project-backup/note.txt", b"outside");
        assert!(read_attachment(&outside, Some(&workspace))
            .workspace_relative_path
            .is_none());
    }

    #[test]
    fn inlines_only_media_with_a_supported_signature() {
        let fixture = Fixture::new();
        let media: &[(&str, &[u8], &str, &str)] = &[
            ("picture.PNG", b"\x89PNG\r\n\x1a\n", "image/png", "image"),
            ("photo.jpeg", b"\xff\xd8\xff\xe0", "image/jpeg", "image"),
            ("picture.webp", b"RIFF\0\0\0\0WEBP", "image/webp", "image"),
            ("frame.gif", b"GIF89a", "image/gif", "image"),
            ("report.pdf", b"%PDF-1.7\n", "application/pdf", "document"),
        ];
        for (name, data, mime, kind) in media {
            let path = fixture.write(name, data);
            let picked = read_attachment(&path, Some(&fixture.0));
            assert_eq!(
                (picked.mime_type.as_str(), picked.kind.as_str()),
                (*mime, *kind)
            );
            assert_eq!(picked.bytes, data.len() as u64);
            assert_eq!(STANDARD.decode(picked.base64.unwrap()).unwrap(), *data);
            assert!(picked.workspace_relative_path.is_none() && picked.text.is_none());
        }
        let picked = read_attachment(&fixture.write("fake.png", b"plain text"), None);
        assert_eq!(picked.kind, "text");
        assert_eq!(picked.text.as_deref(), Some("plain text"));
        assert!(picked.error.is_none() && picked.base64.is_none());
    }

    #[test]
    fn uses_file_paths_for_binary_attachments_inside_and_outside_the_workspace() {
        let fixture = Fixture::new();
        for (name, data, mime_type) in [
            (
                "frontend-kit.zip",
                b"PK\x05\x06\0".as_slice(),
                "application/zip",
            ),
            (
                "notes.docx",
                b"PK\x03\x04\0".as_slice(),
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ),
            (
                "unknown.bin",
                b"\xff".as_slice(),
                "application/octet-stream",
            ),
        ] {
            let path = fixture.write(name, data);
            for workspace in [None, Some(fixture.0.as_path())] {
                let picked = read_attachment(&path, workspace);
                assert_eq!(picked.name, name);
                assert_eq!(picked.kind, "file");
                assert_eq!(picked.path, path.to_string_lossy());
                assert_eq!(picked.mime_type, mime_type);
                assert_eq!(picked.bytes, data.len() as u64);
                assert!(picked.workspace_relative_path.is_none());
                assert!(picked.error.is_none() && picked.base64.is_none() && picked.text.is_none());
            }
        }
    }

    #[test]
    fn uses_file_paths_for_oversized_media() {
        let fixture = Fixture::new();
        for (name, data, bytes, mime_type) in [
            (
                "huge.png",
                b"\x89PNG\r\n\x1a\n".as_slice(),
                MAX_MEDIA_BYTES + 1,
                "image/png",
            ),
            (
                "huge.pdf",
                b"%PDF-1.7\n".as_slice(),
                MAX_MEDIA_BYTES + 1,
                "application/pdf",
            ),
            ("video.mp4", b"".as_slice(), 50 * 1024 * 1024, "video/mp4"),
        ] {
            let path = fixture.write(name, data);
            OpenOptions::new()
                .write(true)
                .open(&path)
                .unwrap()
                .set_len(bytes)
                .unwrap();
            let picked = read_attachment(&path, None);
            assert_eq!(picked.kind, "file");
            assert_eq!(picked.path, path.to_string_lossy());
            assert_eq!(picked.mime_type, mime_type);
            assert_eq!(picked.bytes, bytes);
            assert!(picked.error.is_none() && picked.base64.is_none() && picked.text.is_none());
        }
    }

    #[test]
    fn accepts_up_to_twenty_native_attachments() {
        let fixture = Fixture::new();
        let path = fixture.write("notes.txt", b"fixture");
        assert_eq!(MAX_FILES, 20);
        assert!(check_file_count(MAX_FILES).is_ok());
        assert!(read_attachments(vec![path; MAX_FILES + 1], None).is_err());
    }

    #[test]
    fn rejects_protected_path_components_before_opening() {
        for path in [
            ".ENV.local",
            "service.envrc",
            ".env.example/notes.txt",
            ".ssh/config",
            ".aws/file",
            ".gnupg/file",
            ".kimi/file",
            ".kimi-code/file",
            ".kube/file",
            ".docker/file",
            "identity.PEM",
            "identity.key",
            "identity.p12",
            "identity.pfx",
            "id_rsa.pub",
            "id_ed25519",
            "id_ecdsa_sk.pub",
            "Credentials.json",
            "secrets/notes.txt",
            "my-api_key.txt",
            "service-account.json",
            "providers.local.json",
            "model.yaml",
            "accesstoken.txt",
            "private-api.json",
            ".aider.conf.yml",
            "secrets/providers.example.json",
            "var/ai/screenshot.png",
        ] {
            assert!(protected_path(Path::new(path)), "{path}");
        }
        let fixture = Fixture::new();
        let picked = read_attachment(&fixture.0.join("secrets/missing.txt"), None);
        assert!(picked.error.unwrap().contains("protected"));
        for path in [
            "project/screenshots/codex.png",
            ".env.example",
            ".envrc.local.example",
            "production.example.env",
            "providers.example.json",
            "private-api.json.example",
            "credentials.ts",
            "Credentials.cs",
        ] {
            assert!(!protected_path(Path::new(path)), "{path}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn rejects_paths_that_cannot_be_returned_to_the_webview_losslessly() {
        use std::ffi::OsString;
        use std::os::unix::ffi::OsStringExt;

        let path = std::env::temp_dir().join(OsString::from_vec(b"note-\xff.txt".to_vec()));
        let picked = read_attachment(&path, None);
        assert_eq!(picked.kind, "error");
        assert!(picked.error.unwrap().contains("UTF-8"));
        assert!(picked.text.is_none());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinks_directories_and_fifos() {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        use std::os::unix::fs::symlink;

        let fixture = Fixture::new();
        let original = fixture.write("nested/original.txt", b"fixture");
        let link = fixture.0.join("file-link.txt");
        symlink(&original, &link).unwrap();
        let folder_link = fixture.0.join("folder-link");
        symlink(original.parent().unwrap(), &folder_link).unwrap();
        let fifo = fixture.0.join("input.pipe");
        let fifo_name = CString::new(fifo.as_os_str().as_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(fifo_name.as_ptr(), 0o600) }, 0);
        for path in [
            link,
            folder_link.join("original.txt"),
            fixture.0.join("nested"),
            fifo,
        ] {
            let picked = read_attachment(&path, None);
            assert_eq!(picked.kind, "error");
            assert!(picked.text.is_none() && picked.base64.is_none());
        }
    }
}
