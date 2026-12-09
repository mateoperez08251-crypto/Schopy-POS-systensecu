use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::env;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, ToSocketAddrs, UdpSocket};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const MODEL_FILENAME: &str = "qwen2.5-1.5b-instruct-q4_k_m.gguf";
const MODEL_DOWNLOAD_URL: &str =
    "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf";
const DEFAULT_LAN_PORT: u16 = 17420;
const MAX_LAN_BODY_BYTES: usize = 32 * 1024 * 1024; // 32 MB

struct VoiceAiState {
    child: Mutex<Option<Child>>,
}

struct LanServerState {
    running: Arc<AtomicBool>,
    port: Mutex<u16>,
    file_lock: Arc<Mutex<()>>,
    version: Arc<AtomicU64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HardwareInfo {
    total_ram_gb: f64,
    available_ram_gb: f64,
    cpu_threads: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VoiceAiStatus {
    installed: bool,
    running: bool,
    model_name: String,
    model_size_mb: u64,
    engine_ready: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct InstallProgressEvent {
    stage: String,
    percent: u8,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DataPathsInfo {
    root_dir: String,
    datos_dir: String,
    backups_dir: String,
    excel_dir: String,
    pdf_dir: String,
    lan_ips: Vec<String>,
    host_name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LanServerStatus {
    running: bool,
    port: u16,
    urls: Vec<String>,
    host_name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LanHttpResponse {
    status: u16,
    body: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StockAdjustPayload {
    id: String,
    delta: f64,
}

fn get_ai_dir() -> PathBuf {
    let base = env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| env::temp_dir());
    base.join("SchopyPOS").join("ai")
}

/// Carpeta visible en el Explorador de Windows: Documentos\SchopyPOS
fn get_schopy_root_dir() -> PathBuf {
    if let Ok(profile) = env::var("USERPROFILE") {
        let docs = PathBuf::from(&profile).join("Documents");
        if docs.exists() {
            return docs.join("SchopyPOS");
        }
        let onedrive_docs = PathBuf::from(&profile).join("OneDrive").join("Documents");
        if onedrive_docs.exists() {
            return onedrive_docs.join("SchopyPOS");
        }
        return docs.join("SchopyPOS");
    }
    if let Ok(home) = env::var("HOME") {
        return PathBuf::from(home).join("Documents").join("SchopyPOS");
    }
    env::temp_dir().join("SchopyPOS")
}

fn ensure_data_subfolders() -> Result<PathBuf, String> {
    let root = get_schopy_root_dir();
    for sub in ["Datos", "Respaldos", "Reportes_Excel", "Reportes_PDF"] {
        fs::create_dir_all(root.join(sub))
            .map_err(|e| format!("No se pudo crear carpeta {}: {}", sub, e))?;
    }
    Ok(root)
}

fn sanitize_name(raw: &str) -> String {
    let clean: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    if clean.is_empty() {
        "datos".into()
    } else {
        clean
    }
}

fn sanitize_filename(raw: &str) -> String {
    let clean: String = raw
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            _ => c,
        })
        .collect();
    let trimmed = clean.trim().trim_matches('.');
    if trimmed.is_empty() {
        "archivo_schopy.bin".into()
    } else {
        trimmed.to_string()
    }
}

/// Escritura atómica resistente a apagones: escribe .tmp, hace fsync al disco y reemplaza.
fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Error creando carpeta: {}", e))?;
    }
    let tmp_name = format!(
        "{}.tmp",
        target
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("schopy")
    );
    let tmp_path = target.with_file_name(tmp_name);
    {
        let mut f = File::create(&tmp_path)
            .map_err(|e| format!("Error creando archivo temporal: {}", e))?;
        f.write_all(bytes)
            .map_err(|e| format!("Error escribiendo archivo temporal: {}", e))?;
        let _ = f.sync_all();
    }
    if let Err(_) = fs::rename(&tmp_path, target) {
        // Fallback por si Windows tenía un handle de lectura abierto brevemente
        fs::copy(&tmp_path, target)
            .map_err(|e| format!("Error finalizando escritura en disco: {}", e))?;
        let _ = fs::remove_file(&tmp_path);
    }
    Ok(())
}

fn detect_lan_ips() -> Vec<String> {
    let mut ips: Vec<String> = Vec::new();
    for probe in ["192.168.1.1:80", "10.0.0.1:80", "8.8.8.8:80"] {
        if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
            if sock.connect(probe).is_ok() {
                if let Ok(local) = sock.local_addr() {
                    let ip = local.ip().to_string();
                    if !ip.starts_with("127.") && !ip.starts_with("0.") && !ips.contains(&ip) {
                        ips.push(ip);
                    }
                }
            }
        }
    }
    if ips.is_empty() {
        ips.push("127.0.0.1".into());
    }
    ips
}

fn get_host_name() -> String {
    env::var("COMPUTERNAME")
        .or_else(|_| env::var("HOSTNAME"))
        .unwrap_or_else(|_| "PC-Schopy".into())
}

fn find_llama_server(ai_dir: &PathBuf) -> Option<PathBuf> {
    let direct = ai_dir.join("llama-server.exe");
    if direct.exists() {
        return Some(direct);
    }
    let nested = ai_dir.join("bin").join("llama-server.exe");
    if nested.exists() {
        return Some(nested);
    }
    None
}

#[cfg(target_os = "windows")]
fn query_windows_memory_gb() -> Option<(f64, f64)> {
    #[repr(C)]
    struct MemoryStatusEx {
        dw_length: u32,
        dw_memory_load: u32,
        ull_total_phys: u64,
        ull_avail_phys: u64,
        ull_total_page_file: u64,
        ull_avail_page_file: u64,
        ull_total_virtual: u64,
        ull_avail_virtual: u64,
        ull_avail_extended_virtual: u64,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalMemoryStatusEx(lp_buffer: *mut MemoryStatusEx) -> i32;
    }

    let mut status = MemoryStatusEx {
        dw_length: std::mem::size_of::<MemoryStatusEx>() as u32,
        dw_memory_load: 0,
        ull_total_phys: 0,
        ull_avail_phys: 0,
        ull_total_page_file: 0,
        ull_avail_page_file: 0,
        ull_total_virtual: 0,
        ull_avail_virtual: 0,
        ull_avail_extended_virtual: 0,
    };

    let ok = unsafe { GlobalMemoryStatusEx(&mut status as *mut MemoryStatusEx) };
    if ok != 0 && status.ull_total_phys > 0 {
        let gib = 1024.0 * 1024.0 * 1024.0;
        let total = (status.ull_total_phys as f64 / gib * 10.0).round() / 10.0;
        let avail = (status.ull_avail_phys as f64 / gib * 10.0).round() / 10.0;
        Some((total, avail))
    } else {
        None
    }
}

#[cfg(not(target_os = "windows"))]
fn query_windows_memory_gb() -> Option<(f64, f64)> {
    None
}

fn kill_managed_engine(state: &VoiceAiState) {
    if let Ok(mut guard) = state.child.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

// ============================================================================
// SERVIDOR HTTP LAN INTEGRADO (PC PRINCIPAL)
// ============================================================================

fn read_json_array_unlocked(col_path: &Path) -> Vec<Value> {
    match fs::read_to_string(col_path) {
        Ok(raw) => serde_json::from_str::<Vec<Value>>(&raw).unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

fn extract_item_id(col: &str, item: &Value) -> Option<String> {
    let keys: [&str; 2] = if col == "sales" {
        ["docId", "id"]
    } else {
        ["id", "docId"]
    };
    for k in keys {
        if let Some(v) = item.get(k) {
            if let Some(s) = v.as_str() {
                if !s.is_empty() {
                    return Some(s.to_string());
                }
            } else if v.is_number() {
                return Some(v.to_string());
            }
        }
    }
    None
}

fn send_http_response(stream: &mut TcpStream, status: u16, reason: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: application/json; charset=utf-8\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        status,
        reason,
        body.as_bytes().len(),
        body
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn handle_lan_connection(
    mut stream: TcpStream,
    port: u16,
    file_lock: Arc<Mutex<()>>,
    version: Arc<AtomicU64>,
    app_handle: AppHandle,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(12)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(12)));

    let mut raw: Vec<u8> = Vec::with_capacity(4096);
    let mut buf = [0u8; 4096];
    let header_end: usize;

    loop {
        match stream.read(&mut buf) {
            Ok(0) => return,
            Ok(n) => {
                raw.extend_from_slice(&buf[..n]);
                if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = pos + 4;
                    break;
                }
                if raw.len() > 65536 {
                    send_http_response(&mut stream, 431, "Header Too Large", r#"{"error":"header_too_large"}"#);
                    return;
                }
            }
            Err(_) => return,
        }
    }

    let header_str = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let mut lines = header_str.lines();
    let request_line = match lines.next() {
        Some(l) => l,
        None => return,
    };
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_uppercase();
    let full_path = parts.next().unwrap_or("/");
    let path = full_path.split('?').next().unwrap_or("/");

    if method == "OPTIONS" {
        send_http_response(&mut stream, 200, "OK", "{}");
        return;
    }

    let mut content_length: usize = 0;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse::<usize>().unwrap_or(0);
            }
        }
    }

    if content_length > MAX_LAN_BODY_BYTES {
        send_http_response(&mut stream, 413, "Payload Too Large", r#"{"error":"payload_too_large"}"#);
        return;
    }

    while raw.len() < header_end + content_length {
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => raw.extend_from_slice(&buf[..n]),
            Err(_) => break,
        }
    }

    let body_bytes = if raw.len() >= header_end + content_length {
        &raw[header_end..header_end + content_length]
    } else {
        &raw[header_end..]
    };
    let body_str = String::from_utf8_lossy(body_bytes).to_string();

    if path == "/api/ping" && method == "GET" {
        let json = serde_json::json!({
            "ok": true,
            "app": "SchopyPOS",
            "role": "principal",
            "hostName": get_host_name(),
            "port": port,
            "version": version.load(Ordering::SeqCst),
            "lanIps": detect_lan_ips()
        })
        .to_string();
        send_http_response(&mut stream, 200, "OK", &json);
        return;
    }

    if path == "/api/version" && method == "GET" {
        let json = serde_json::json!({
            "version": version.load(Ordering::SeqCst)
        })
        .to_string();
        send_http_response(&mut stream, 200, "OK", &json);
        return;
    }

    let root = match ensure_data_subfolders() {
        Ok(r) => r,
        Err(e) => {
            send_http_response(&mut stream, 500, "Internal Server Error", &serde_json::json!({ "error": e }).to_string());
            return;
        }
    };
    let datos_dir = root.join("Datos");

    if path == "/api/snapshot" && method == "GET" {
        let _guard = file_lock.lock().unwrap_or_else(|e| e.into_inner());
        let cols = [
            "inventory",
            "customers",
            "sales",
            "mechanics",
            "staff",
            "suppliers",
            "receivings",
        ];
        let mut map = serde_json::Map::new();
        for c in cols {
            let items = read_json_array_unlocked(&datos_dir.join(format!("{}.json", c)));
            map.insert(c.to_string(), Value::Array(items));
        }
        let payload = Value::Object(map).to_string();
        send_http_response(&mut stream, 200, "OK", &payload);
        return;
    }

    if let Some(rest) = path.strip_prefix("/api/collections/") {
        let segs: Vec<&str> = rest.split('/').filter(|s| !s.is_empty()).collect();
        if segs.is_empty() {
            send_http_response(&mut stream, 400, "Bad Request", r#"{"error":"missing_collection"}"#);
            return;
        }
        let col_name = sanitize_name(segs[0]);
        let col_path = datos_dir.join(format!("{}.json", col_name));

        // GET /api/collections/:name
        if segs.len() == 1 && method == "GET" {
            let _guard = file_lock.lock().unwrap_or_else(|e| e.into_inner());
            let content = fs::read_to_string(&col_path).unwrap_or_else(|_| "[]".to_string());
            send_http_response(&mut stream, 200, "OK", &content);
            return;
        }

        // PUT /api/collections/:name
        if segs.len() == 1 && method == "PUT" {
            if serde_json::from_str::<Vec<Value>>(&body_str).is_err() {
                send_http_response(&mut stream, 400, "Bad Request", r#"{"error":"invalid_json_array"}"#);
                return;
            }
            let _guard = file_lock.lock().unwrap_or_else(|e| e.into_inner());
            match atomic_write_bytes(&col_path, body_str.as_bytes()) {
                Ok(_) => {
                    version.fetch_add(1, Ordering::SeqCst);
                    let _ = app_handle.emit("lan-data-changed", col_name.clone());
                    send_http_response(&mut stream, 200, "OK", r#"{"ok":true}"#);
                }
                Err(e) => send_http_response(&mut stream, 500, "Internal Server Error", &serde_json::json!({ "error": e }).to_string()),
            }
            return;
        }

        // POST /api/collections/:name/upsert
        if segs.len() == 2 && segs[1] == "upsert" && method == "POST" {
            let incoming: Value = match serde_json::from_str(&body_str) {
                Ok(v) => v,
                Err(_) => {
                    send_http_response(&mut stream, 400, "Bad Request", r#"{"error":"invalid_json"}"#);
                    return;
                }
            };
            let incoming_id = match extract_item_id(&col_name, &incoming) {
                Some(id) => id,
                None => {
                    send_http_response(&mut stream, 400, "Bad Request", r#"{"error":"missing_id"}"#);
                    return;
                }
            };

            let _guard = file_lock.lock().unwrap_or_else(|e| e.into_inner());
            let mut list = read_json_array_unlocked(&col_path);
            let mut updated = false;
            for existing in list.iter_mut() {
                if extract_item_id(&col_name, existing).as_deref() == Some(incoming_id.as_str()) {
                    if let (Some(dest), Some(src)) = (existing.as_object_mut(), incoming.as_object()) {
                        for (k, v) in src {
                            dest.insert(k.clone(), v.clone());
                        }
                    } else {
                        *existing = incoming.clone();
                    }
                    updated = true;
                    break;
                }
            }
            if !updated {
                if col_name == "sales" {
                    list.insert(0, incoming);
                } else {
                    list.push(incoming);
                }
            }
            let serialized = serde_json::to_string(&list).unwrap_or_else(|_| "[]".into());
            match atomic_write_bytes(&col_path, serialized.as_bytes()) {
                Ok(_) => {
                    version.fetch_add(1, Ordering::SeqCst);
                    let _ = app_handle.emit("lan-data-changed", col_name.clone());
                    send_http_response(&mut stream, 200, "OK", &serde_json::json!({ "ok": true, "id": incoming_id }).to_string());
                }
                Err(e) => send_http_response(&mut stream, 500, "Internal Server Error", &serde_json::json!({ "error": e }).to_string()),
            }
            return;
        }

        // POST /api/collections/:name/adjust-stock
        if segs.len() == 2 && segs[1] == "adjust-stock" && method == "POST" {
            let req: StockAdjustPayload = match serde_json::from_str(&body_str) {
                Ok(v) => v,
                Err(_) => {
                    send_http_response(&mut stream, 400, "Bad Request", r#"{"error":"invalid_payload"}"#);
                    return;
                }
            };
            let _guard = file_lock.lock().unwrap_or_else(|e| e.into_inner());
            let mut list = read_json_array_unlocked(&col_path);
            let mut next_stock = 0.0;
            for item in list.iter_mut() {
                if extract_item_id(&col_name, item).as_deref() == Some(req.id.as_str()) {
                    let curr = item
                        .get("stock")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0);
                    next_stock = curr + req.delta;
                    if let Some(obj) = item.as_object_mut() {
                        obj.insert("stock".into(), serde_json::json!(next_stock));
                    }
                    break;
                }
            }
            let serialized = serde_json::to_string(&list).unwrap_or_else(|_| "[]".into());
            match atomic_write_bytes(&col_path, serialized.as_bytes()) {
                Ok(_) => {
                    version.fetch_add(1, Ordering::SeqCst);
                    let _ = app_handle.emit("lan-data-changed", col_name.clone());
                    send_http_response(&mut stream, 200, "OK", &serde_json::json!({ "ok": true, "id": req.id, "stock": next_stock }).to_string());
                }
                Err(e) => send_http_response(&mut stream, 500, "Internal Server Error", &serde_json::json!({ "error": e }).to_string()),
            }
            return;
        }

        // DELETE /api/collections/:name/:id
        if segs.len() == 2 && method == "DELETE" {
            let target_id = segs[1];
            let _guard = file_lock.lock().unwrap_or_else(|e| e.into_inner());
            let list = read_json_array_unlocked(&col_path);
            let filtered: Vec<Value> = list
                .into_iter()
                .filter(|item| extract_item_id(&col_name, item).as_deref() != Some(target_id))
                .collect();
            let serialized = serde_json::to_string(&filtered).unwrap_or_else(|_| "[]".into());
            match atomic_write_bytes(&col_path, serialized.as_bytes()) {
                Ok(_) => {
                    version.fetch_add(1, Ordering::SeqCst);
                    let _ = app_handle.emit("lan-data-changed", col_name.clone());
                    send_http_response(&mut stream, 200, "OK", r#"{"ok":true}"#);
                }
                Err(e) => send_http_response(&mut stream, 500, "Internal Server Error", &serde_json::json!({ "error": e }).to_string()),
            }
            return;
        }
    }

    send_http_response(&mut stream, 404, "Not Found", r#"{"error":"not_found"}"#);
}

// ============================================================================
// COMANDOS TAURI — ARCHIVOS VISIBLES EN DISCO Y RED LAN
// ============================================================================

#[tauri::command]
fn get_data_paths() -> Result<DataPathsInfo, String> {
    let root = ensure_data_subfolders()?;
    Ok(DataPathsInfo {
        root_dir: root.to_string_lossy().to_string(),
        datos_dir: root.join("Datos").to_string_lossy().to_string(),
        backups_dir: root.join("Respaldos").to_string_lossy().to_string(),
        excel_dir: root.join("Reportes_Excel").to_string_lossy().to_string(),
        pdf_dir: root.join("Reportes_PDF").to_string_lossy().to_string(),
        lan_ips: detect_lan_ips(),
        host_name: get_host_name(),
    })
}

#[tauri::command]
fn write_collection_file(
    collection: String,
    json_content: String,
    lan_state: State<'_, LanServerState>,
) -> Result<String, String> {
    let root = ensure_data_subfolders()?;
    let safe_col = sanitize_name(&collection);
    let target = root.join("Datos").join(format!("{}.json", safe_col));
    let _guard = lan_state.file_lock.lock().unwrap_or_else(|e| e.into_inner());
    atomic_write_bytes(&target, json_content.as_bytes())?;
    lan_state.version.fetch_add(1, Ordering::SeqCst);
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
fn read_collection_file(
    collection: String,
    lan_state: State<'_, LanServerState>,
) -> Result<Option<String>, String> {
    let root = ensure_data_subfolders()?;
    let safe_col = sanitize_name(&collection);
    let target = root.join("Datos").join(format!("{}.json", safe_col));
    let _guard = lan_state.file_lock.lock().unwrap_or_else(|e| e.into_inner());
    if !target.exists() {
        return Ok(None);
    }
    let content = fs::read_to_string(&target)
        .map_err(|e| format!("Error leyendo {}: {}", safe_col, e))?;
    Ok(Some(content))
}

#[tauri::command]
fn save_exported_file(
    subfolder: String,
    filename: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    let root = ensure_data_subfolders()?;
    let target_sub = match subfolder.as_str() {
        "Respaldos" | "Reportes_Excel" | "Reportes_PDF" | "Datos" => subfolder,
        _ => "Reportes_Excel".to_string(),
    };
    let safe_file = sanitize_filename(&filename);
    let target = root.join(&target_sub).join(&safe_file);
    atomic_write_bytes(&target, &bytes)?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
fn open_data_folder(subfolder: Option<String>) -> Result<String, String> {
    let root = ensure_data_subfolders()?;
    let target = match subfolder.as_deref() {
        Some("Datos") => root.join("Datos"),
        Some("Respaldos") => root.join("Respaldos"),
        Some("Reportes_Excel") => root.join("Reportes_Excel"),
        Some("Reportes_PDF") => root.join("Reportes_PDF"),
        _ => root,
    };
    let target_str = target.to_string_lossy().to_string();

    #[cfg(target_os = "windows")]
    {
        Command::new("explorer.exe")
            .arg(&target_str)
            .spawn()
            .map_err(|e| format!("No se pudo abrir el Explorador: {}", e))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = Command::new("xdg-open").arg(&target_str).spawn();
    }

    Ok(target_str)
}

#[tauri::command]
fn reveal_file_in_explorer(file_path: String) -> Result<(), String> {
    let path = PathBuf::from(&file_path);
    #[cfg(target_os = "windows")]
    {
        if path.exists() {
            Command::new("explorer.exe")
                .args(&["/select,", &file_path])
                .spawn()
                .map_err(|e| format!("No se pudo abrir el Explorador: {}", e))?;
        } else if let Some(parent) = path.parent() {
            Command::new("explorer.exe")
                .arg(parent.to_string_lossy().to_string())
                .spawn()
                .map_err(|e| format!("No se pudo abrir la carpeta: {}", e))?;
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Some(parent) = path.parent() {
            let _ = Command::new("xdg-open").arg(parent).spawn();
        }
    }
    Ok(())
}

#[tauri::command]
fn start_lan_server(
    app: AppHandle,
    port: Option<u16>,
    lan_state: State<'_, LanServerState>,
) -> Result<LanServerStatus, String> {
    let _ = ensure_data_subfolders()?;
    let target_port = port.unwrap_or(DEFAULT_LAN_PORT);

    if lan_state.running.load(Ordering::SeqCst) {
        let active_port = *lan_state.port.lock().unwrap_or_else(|e| e.into_inner());
        let urls = detect_lan_ips()
            .into_iter()
            .map(|ip| format!("http://{}:{}", ip, active_port))
            .collect();
        return Ok(LanServerStatus {
            running: true,
            port: active_port,
            urls,
            host_name: get_host_name(),
        });
    }

    let listener = TcpListener::bind(("0.0.0.0", target_port))
        .map_err(|e| format!("No se pudo iniciar servidor LAN en puerto {}: {}", target_port, e))?;
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Error configurando socket LAN: {}", e))?;

    lan_state.running.store(true, Ordering::SeqCst);
    *lan_state.port.lock().unwrap_or_else(|e| e.into_inner()) = target_port;

    let running_flag = Arc::clone(&lan_state.running);
    let file_lock = Arc::clone(&lan_state.file_lock);
    let version_counter = Arc::clone(&lan_state.version);

    std::thread::spawn(move || {
        while running_flag.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, _addr)) => {
                    let _ = stream.set_nonblocking(false);
                    let lock_clone = Arc::clone(&file_lock);
                    let ver_clone = Arc::clone(&version_counter);
                    let app_clone = app.clone();
                    std::thread::spawn(move || {
                        handle_lan_connection(stream, target_port, lock_clone, ver_clone, app_clone);
                    });
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(60));
                }
                Err(_) => {
                    std::thread::sleep(Duration::from_millis(120));
                }
            }
        }
    });

    let urls = detect_lan_ips()
        .into_iter()
        .map(|ip| format!("http://{}:{}", ip, target_port))
        .collect();

    Ok(LanServerStatus {
        running: true,
        port: target_port,
        urls,
        host_name: get_host_name(),
    })
}

#[tauri::command]
fn stop_lan_server(lan_state: State<'_, LanServerState>) -> Result<String, String> {
    lan_state.running.store(false, Ordering::SeqCst);
    Ok("Servidor LAN detenido.".into())
}

#[tauri::command]
fn get_lan_server_status(lan_state: State<'_, LanServerState>) -> LanServerStatus {
    let running = lan_state.running.load(Ordering::SeqCst);
    let port = *lan_state.port.lock().unwrap_or_else(|e| e.into_inner());
    let urls = detect_lan_ips()
        .into_iter()
        .map(|ip| format!("http://{}:{}", ip, port))
        .collect();
    LanServerStatus {
        running,
        port,
        urls,
        host_name: get_host_name(),
    }
}

#[tauri::command]
async fn lan_http_request(
    method: String,
    url: String,
    body: Option<String>,
) -> Result<LanHttpResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let stripped = url
            .trim()
            .strip_prefix("http://")
            .ok_or_else(|| "URL LAN debe comenzar con http://".to_string())?;
        let (host_port, path) = match stripped.find('/') {
            Some(idx) => (&stripped[..idx], &stripped[idx..]),
            None => (stripped, "/"),
        };

        let addr: SocketAddr = host_port
            .to_socket_addrs()
            .map_err(|e| format!("Dirección LAN inválida ({}): {}", host_port, e))?
            .next()
            .ok_or_else(|| format!("No se pudo resolver dirección LAN {}", host_port))?;

        let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(3))
            .map_err(|e| format!("Sin conexión con la PC Principal ({}): {}", host_port, e))?;
        let _ = stream.set_read_timeout(Some(Duration::from_secs(12)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(12)));

        let body_str = body.unwrap_or_default();
        let req = format!(
            "{} {} HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            method.to_uppercase(),
            path,
            host_port,
            body_str.as_bytes().len(),
            body_str
        );
        stream
            .write_all(req.as_bytes())
            .map_err(|e| format!("Error enviando solicitud LAN: {}", e))?;
        let _ = stream.flush();

        let mut resp_bytes = Vec::new();
        stream
            .read_to_end(&mut resp_bytes)
            .map_err(|e| format!("Error leyendo respuesta LAN: {}", e))?;

        let sep = resp_bytes
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .ok_or_else(|| "Respuesta HTTP inválida desde la PC Principal".to_string())?;

        let headers_txt = String::from_utf8_lossy(&resp_bytes[..sep]);
        let status: u16 = headers_txt
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|s| s.parse::<u16>().ok())
            .unwrap_or(500);
        let resp_body = String::from_utf8_lossy(&resp_bytes[sep + 4..]).to_string();

        Ok(LanHttpResponse {
            status,
            body: resp_body,
        })
    })
    .await
    .map_err(|e| format!("Error interno LAN: {}", e))?
}

// ============================================================================
// COMANDOS EXISTENTES (VOZ IA + GAVETA DE EFECTIVO)
// ============================================================================

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[tauri::command]
fn get_system_hardware_info() -> HardwareInfo {
    let cpu_threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let (total_ram_gb, available_ram_gb) = query_windows_memory_gb().unwrap_or((8.0, 3.8));
    HardwareInfo {
        total_ram_gb,
        available_ram_gb,
        cpu_threads,
    }
}

#[tauri::command]
fn get_voice_ai_status(state: State<'_, VoiceAiState>) -> VoiceAiStatus {
    let ai_dir = get_ai_dir();
    let model_path = ai_dir.join(MODEL_FILENAME);
    let engine_ready = find_llama_server(&ai_dir).is_some();

    let model_size_mb = fs::metadata(&model_path)
        .map(|m| m.len() / (1024 * 1024))
        .unwrap_or(0);
    let model_valid = model_size_mb >= 900;

    let mut running = false;
    if let Ok(mut guard) = state.child.lock() {
        if let Some(child) = guard.as_mut() {
            match child.try_wait() {
                Ok(None) => running = true,
                _ => {
                    *guard = None;
                }
            }
        }
    }

    VoiceAiStatus {
        installed: model_valid && engine_ready,
        running,
        model_name: "Qwen 2.5 · 1.5B (Optimizado 8GB RAM)".into(),
        model_size_mb,
        engine_ready,
    }
}

#[tauri::command]
async fn install_voice_ai_model(app: AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ai_dir = get_ai_dir();
        let bin_dir = ai_dir.join("bin");
        fs::create_dir_all(&bin_dir)
            .map_err(|e| format!("No se pudo crear carpeta de IA: {}", e))?;

        let emit_progress = |stage: &str, percent: u8| {
            let _ = app.emit(
                "voice-ai-install-progress",
                InstallProgressEvent {
                    stage: stage.to_string(),
                    percent,
                },
            );
        };

        if find_llama_server(&ai_dir).is_none() {
            emit_progress("Descargando motor local optimizado para CPU...", 12);

            let ps_script = format!(
                "$ErrorActionPreference='Stop'; \
                 $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/ggml-org/llama.cpp/releases/latest' -Headers @{{'User-Agent'='SchopyPOS'}}; \
                 $asset = $rel.assets | Where-Object {{ $_.name -like '*bin-win-cpu-x64.zip' }} | Select-Object -First 1; \
                 if (-not $asset) {{ throw 'No se encontró paquete CPU x64' }}; \
                 $zipPath = Join-Path '{}' 'llama-cpu.zip'; \
                 curl.exe -sSL -o $zipPath $asset.browser_download_url; \
                 Expand-Archive -Path $zipPath -DestinationPath '{}' -Force; \
                 Remove-Item -Force $zipPath",
                ai_dir.to_string_lossy().replace('\'', "''"),
                bin_dir.to_string_lossy().replace('\'', "''")
            );

            let mut ps = Command::new("powershell");
            ps.args(&["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &ps_script]);
            #[cfg(target_os = "windows")]
            ps.creation_flags(CREATE_NO_WINDOW);

            let out = ps
                .output()
                .map_err(|e| format!("Error descargando motor local: {}", e))?;
            if !out.status.success() {
                return Err(format!(
                    "Error al instalar el motor local: {}",
                    String::from_utf8_lossy(&out.stderr)
                ));
            }
        }

        let model_path = ai_dir.join(MODEL_FILENAME);
        let existing_mb = fs::metadata(&model_path)
            .map(|m| m.len() / (1024 * 1024))
            .unwrap_or(0);

        if existing_mb < 900 {
            emit_progress("Descargando Qwen 2.5 1.5B (986 MB · optimizado 8GB RAM)...", 35);
            let mut curl = Command::new("curl.exe");
            curl.args(&[
                "-L",
                "-C",
                "-",
                "--fail",
                "--silent",
                "--show-error",
                "-o",
                &model_path.to_string_lossy(),
                MODEL_DOWNLOAD_URL,
            ]);
            #[cfg(target_os = "windows")]
            curl.creation_flags(CREATE_NO_WINDOW);

            let mut child = curl
                .spawn()
                .map_err(|e| format!("Error iniciando descarga del modelo: {}", e))?;

            loop {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        if !status.success() {
                            return Err("La descarga del modelo fue interrumpida. Verifica tu conexión e intenta de nuevo.".into());
                        }
                        break;
                    }
                    Ok(None) => {
                        let cur_bytes = fs::metadata(&model_path).map(|m| m.len()).unwrap_or(0);
                        let expected: f64 = 1_117_000_000.0;
                        let frac = (cur_bytes as f64 / expected).clamp(0.0, 0.99);
                        let pct = 35u8 + (frac * 62.0) as u8;
                        let mb = cur_bytes / (1024 * 1024);
                        emit_progress(
                            &format!("Descargando modelo único ({} MB / ~1065 MB)...", mb),
                            pct.min(98),
                        );
                        std::thread::sleep(std::time::Duration::from_millis(800));
                    }
                    Err(e) => return Err(format!("Error monitoreando descarga: {}", e)),
                }
            }
        }

        emit_progress("¡Asistente IA listo en esta PC!", 100);
        Ok("Modelo Qwen 2.5 1.5B instalado correctamente.".into())
    })
    .await
    .map_err(|e| format!("Error en tarea de instalación: {}", e))?
}

#[tauri::command]
fn start_voice_ai_engine(state: State<'_, VoiceAiState>) -> Result<String, String> {
    let ai_dir = get_ai_dir();
    let model_path = ai_dir.join(MODEL_FILENAME);
    let server_bin = find_llama_server(&ai_dir)
        .ok_or_else(|| "El motor local aún no está instalado.".to_string())?;

    let size_mb = fs::metadata(&model_path)
        .map(|m| m.len() / (1024 * 1024))
        .unwrap_or(0);
    if size_mb < 900 {
        return Err("El modelo Qwen 2.5 1.5B aún no se ha descargado por completo.".into());
    }

    let mut guard = state
        .child
        .lock()
        .map_err(|_| "No se pudo acceder al estado del motor IA.".to_string())?;

    if let Some(existing) = guard.as_mut() {
        if matches!(existing.try_wait(), Ok(None)) {
            return Ok("Motor IA ya está activo.".into());
        }
    }

    let threads = std::thread::available_parallelism()
        .map(|n| n.get().saturating_sub(1).clamp(2, 6))
        .unwrap_or(3)
        .to_string();

    let mut cmd = Command::new(server_bin);
    cmd.args(&[
        "-m",
        &model_path.to_string_lossy(),
        "--host",
        "127.0.0.1",
        "--port",
        "11435",
        "--ctx-size",
        "2048",
        "--parallel",
        "1",
        "--threads",
        &threads,
    ]);

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let child = cmd
        .spawn()
        .map_err(|e| format!("No se pudo arrancar el motor IA local: {}", e))?;

    *guard = Some(child);
    Ok("Motor local Qwen 2.5 1.5B activo en segundo plano.".into())
}

#[tauri::command]
fn stop_voice_ai_engine(state: State<'_, VoiceAiState>) -> Result<String, String> {
    kill_managed_engine(&state);
    Ok("Motor IA detenido y memoria RAM liberada.".into())
}

#[tauri::command]
fn uninstall_voice_ai_model(state: State<'_, VoiceAiState>) -> Result<String, String> {
    kill_managed_engine(&state);
    let ai_dir = get_ai_dir();
    if ai_dir.exists() {
        fs::remove_dir_all(&ai_dir)
            .map_err(|e| format!("No se pudo eliminar carpeta de IA: {}", e))?;
    }
    Ok("Asistente IA desinstalado y espacio en disco liberado.".into())
}

#[tauri::command]
fn open_cash_drawer(printer_name: String) -> Result<String, String> {
    if printer_name.trim().is_empty() {
        return Err("Nombre de impresora vacío".into());
    }

    let drawer_kick: [u8; 5] = [0x1B, 0x70, 0x00, 0x19, 0xFA];
    let temp_dir = env::temp_dir();
    let temp_file_path = temp_dir.join("drawer.bin");

    if let Ok(mut file) = File::create(&temp_file_path) {
        if let Err(e) = file.write_all(&drawer_kick) {
            return Err(format!("Error al escribir comando: {}", e));
        }
    } else {
        return Err("No se pudo crear archivo temporal".into());
    }

    let computer_name = env::var("COMPUTERNAME").unwrap_or_else(|_| "127.0.0.1".into());
    let printer_path = format!("\\\\{}\\{}", computer_name, printer_name);

    let mut cmd = Command::new("cmd");
    cmd.args(&[
        "/C",
        "copy",
        "/B",
        temp_file_path.to_str().unwrap(),
        &printer_path,
    ]);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd
        .output()
        .map_err(|e| format!("Error de ejecución: {}", e))?;

    if output.status.success() {
        Ok("Caja abierta correctamente".into())
    } else {
        let err_msg = String::from_utf8_lossy(&output.stderr);
        Err(format!("Error al enviar a impresora: {}", err_msg))
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Crear carpeta visible Documentos\SchopyPOS desde el arranque del programa
    let _ = ensure_data_subfolders();

    let app = tauri::Builder::default()
        .manage(VoiceAiState {
            child: Mutex::new(None),
        })
        .manage(LanServerState {
            running: Arc::new(AtomicBool::new(false)),
            port: Mutex::new(DEFAULT_LAN_PORT),
            file_lock: Arc::new(Mutex::new(())),
            version: Arc::new(AtomicU64::new(1)),
        })
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            greet,
            open_cash_drawer,
            get_system_hardware_info,
            get_voice_ai_status,
            install_voice_ai_model,
            start_voice_ai_engine,
            stop_voice_ai_engine,
            uninstall_voice_ai_model,
            get_data_paths,
            write_collection_file,
            read_collection_file,
            save_exported_file,
            open_data_folder,
            reveal_file_in_explorer,
            start_lan_server,
            stop_lan_server,
            get_lan_server_status,
            lan_http_request
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<VoiceAiState>() {
                kill_managed_engine(&state);
            }
            if let Some(lan) = app_handle.try_state::<LanServerState>() {
                lan.running.store(false, Ordering::SeqCst);
            }
        }
    });
}
