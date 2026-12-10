mod db;

use db::{sanitize_collection_name, SqliteStore};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::env;
use std::fs::{self, File};
use std::io::Write;
use std::net::UdpSocket;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};
use tiny_http::{Header, Method, Response, Server, StatusCode};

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

struct DbState {
    store: Arc<SqliteStore>,
}

struct LanServerState {
    running: Arc<AtomicBool>,
    port: Mutex<u16>,
    server: Mutex<Option<Arc<Server>>>,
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
    db_file: String,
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DbUpsertResult {
    id: String,
    version: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DbMergeResult {
    inserted: usize,
    version: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DbStockAdjustResult {
    stock: f64,
    version: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DbInfoResult {
    db_path: String,
    size_bytes: u64,
    version: u64,
    counts: serde_json::Map<String, Value>,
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

/// Escritura atómica resistente a apagones para exportaciones (Excel, PDF, Respaldos JSON).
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
    if fs::rename(&tmp_path, target).is_err() {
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
// SERVIDOR HTTP/1.1 LAN REAL CON tiny_http + SQLITE WAL (PC PRINCIPAL)
// ============================================================================

fn build_json_response(status: u16, body: String) -> Response<std::io::Cursor<Vec<u8>>> {
    let mut resp = Response::from_string(body).with_status_code(StatusCode(status));
    for (k, v) in [
        ("Content-Type", "application/json; charset=utf-8"),
        ("Access-Control-Allow-Origin", "*"),
        (
            "Access-Control-Allow-Methods",
            "GET, POST, PUT, DELETE, OPTIONS",
        ),
        ("Access-Control-Allow-Headers", "Content-Type"),
    ] {
        if let Ok(h) = Header::from_bytes(k.as_bytes(), v.as_bytes()) {
            resp.add_header(h);
        }
    }
    resp
}

fn handle_lan_request(
    mut request: tiny_http::Request,
    port: u16,
    store: Arc<SqliteStore>,
    app_handle: AppHandle,
) {
    let method = request.method().clone();
    let full_url = request.url().to_string();
    let path = full_url.split('?').next().unwrap_or("/");

    if method == Method::Options {
        let _ = request.respond(build_json_response(200, "{}".into()));
        return;
    }

    if path == "/api/ping" && method == Method::Get {
        let payload = serde_json::json!({
            "ok": true,
            "app": "SchopyPOS",
            "engine": "sqlite-wal",
            "role": "principal",
            "hostName": get_host_name(),
            "port": port,
            "version": store.version(),
            "lanIps": detect_lan_ips()
        })
        .to_string();
        let _ = request.respond(build_json_response(200, payload));
        return;
    }

    if path == "/api/version" && method == Method::Get {
        let payload = serde_json::json!({ "version": store.version() }).to_string();
        let _ = request.respond(build_json_response(200, payload));
        return;
    }

    if path == "/api/snapshot" && method == Method::Get {
        match store.snapshot_all() {
            Ok(map) => {
                let _ = request.respond(build_json_response(200, Value::Object(map).to_string()));
            }
            Err(e) => {
                let _ = request.respond(build_json_response(
                    500,
                    serde_json::json!({ "error": e }).to_string(),
                ));
            }
        }
        return;
    }

    // Leer cuerpo HTTP con límite de seguridad
    if let Some(len) = request.body_length() {
        if len > MAX_LAN_BODY_BYTES {
            let _ = request.respond(build_json_response(
                413,
                r#"{"error":"payload_too_large"}"#.into(),
            ));
            return;
        }
    }

    let mut body_str = String::new();
    if matches!(method, Method::Post | Method::Put) {
        if request.as_reader().read_to_string(&mut body_str).is_err() {
            let _ = request.respond(build_json_response(400, r#"{"error":"read_error"}"#.into()));
            return;
        }
        if body_str.len() > MAX_LAN_BODY_BYTES {
            let _ = request.respond(build_json_response(
                413,
                r#"{"error":"payload_too_large"}"#.into(),
            ));
            return;
        }
    }

    if let Some(rest) = path.strip_prefix("/api/collections/") {
        let segs: Vec<&str> = rest.split('/').filter(|s| !s.is_empty()).collect();
        if segs.is_empty() {
            let _ = request.respond(build_json_response(
                400,
                r#"{"error":"missing_collection"}"#.into(),
            ));
            return;
        }
        let col_name = sanitize_collection_name(segs[0]);

        // GET /api/collections/:name
        if segs.len() == 1 && method == Method::Get {
            match store.list_collection(&col_name) {
                Ok(items) => {
                    let json = serde_json::to_string(&items).unwrap_or_else(|_| "[]".into());
                    let _ = request.respond(build_json_response(200, json));
                }
                Err(e) => {
                    let _ = request.respond(build_json_response(
                        500,
                        serde_json::json!({ "error": e }).to_string(),
                    ));
                }
            }
            return;
        }

        // PUT /api/collections/:name
        if segs.len() == 1 && method == Method::Put {
            match serde_json::from_str::<Vec<Value>>(&body_str) {
                Ok(items) => match store.replace_collection(&col_name, &items) {
                    Ok(ver) => {
                        let _ = app_handle.emit("lan-data-changed", col_name.clone());
                        let _ = request.respond(build_json_response(
                            200,
                            serde_json::json!({ "ok": true, "version": ver }).to_string(),
                        ));
                    }
                    Err(e) => {
                        let _ = request.respond(build_json_response(
                            500,
                            serde_json::json!({ "error": e }).to_string(),
                        ));
                    }
                },
                Err(_) => {
                    let _ = request.respond(build_json_response(
                        400,
                        r#"{"error":"invalid_json_array"}"#.into(),
                    ));
                }
            }
            return;
        }

        // POST /api/collections/:name/upsert
        if segs.len() == 2 && segs[1] == "upsert" && method == Method::Post {
            match serde_json::from_str::<Value>(&body_str) {
                Ok(incoming) => match store.upsert_record(&col_name, &incoming) {
                    Ok((id, ver)) => {
                        let _ = app_handle.emit("lan-data-changed", col_name.clone());
                        let _ = request.respond(build_json_response(
                            200,
                            serde_json::json!({ "ok": true, "id": id, "version": ver }).to_string(),
                        ));
                    }
                    Err(e) => {
                        let _ = request.respond(build_json_response(
                            400,
                            serde_json::json!({ "error": e }).to_string(),
                        ));
                    }
                },
                Err(_) => {
                    let _ = request.respond(build_json_response(
                        400,
                        r#"{"error":"invalid_json"}"#.into(),
                    ));
                }
            }
            return;
        }

        // POST /api/collections/:name/adjust-stock
        if segs.len() == 2 && segs[1] == "adjust-stock" && method == Method::Post {
            match serde_json::from_str::<StockAdjustPayload>(&body_str) {
                Ok(req) => match store.adjust_inventory_stock(&req.id, req.delta) {
                    Ok((next_stock, ver)) => {
                        let _ = app_handle.emit("lan-data-changed", "inventory".to_string());
                        let _ = request.respond(build_json_response(
                            200,
                            serde_json::json!({
                                "ok": true,
                                "id": req.id,
                                "stock": next_stock,
                                "version": ver
                            })
                            .to_string(),
                        ));
                    }
                    Err(e) => {
                        let _ = request.respond(build_json_response(
                            500,
                            serde_json::json!({ "error": e }).to_string(),
                        ));
                    }
                },
                Err(_) => {
                    let _ = request.respond(build_json_response(
                        400,
                        r#"{"error":"invalid_payload"}"#.into(),
                    ));
                }
            }
            return;
        }

        // DELETE /api/collections/:name/:id
        if segs.len() == 2 && method == Method::Delete {
            let decoded_id = urlencoding::decode(segs[1])
                .map(|c| c.into_owned())
                .unwrap_or_else(|_| segs[1].to_string());
            match store.delete_record(&col_name, &decoded_id) {
                Ok(ver) => {
                    let _ = app_handle.emit("lan-data-changed", col_name.clone());
                    let _ = request.respond(build_json_response(
                        200,
                        serde_json::json!({ "ok": true, "version": ver }).to_string(),
                    ));
                }
                Err(e) => {
                    let _ = request.respond(build_json_response(
                        500,
                        serde_json::json!({ "error": e }).to_string(),
                    ));
                }
            }
            return;
        }
    }

    let _ = request.respond(build_json_response(404, r#"{"error":"not_found"}"#.into()));
}

// ============================================================================
// COMANDOS TAURI — BASE DE DATOS SQLITE WAL, EXPORTACIONES Y RED LAN
// ============================================================================

#[tauri::command]
fn get_data_paths(db_state: State<'_, DbState>) -> Result<DataPathsInfo, String> {
    let root = ensure_data_subfolders()?;
    Ok(DataPathsInfo {
        root_dir: root.to_string_lossy().to_string(),
        datos_dir: root.join("Datos").to_string_lossy().to_string(),
        backups_dir: root.join("Respaldos").to_string_lossy().to_string(),
        excel_dir: root.join("Reportes_Excel").to_string_lossy().to_string(),
        pdf_dir: root.join("Reportes_PDF").to_string_lossy().to_string(),
        db_file: db_state.store.db_path().to_string_lossy().to_string(),
        lan_ips: detect_lan_ips(),
        host_name: get_host_name(),
    })
}

#[tauri::command]
fn db_list_records(collection: String, db_state: State<'_, DbState>) -> Result<Vec<Value>, String> {
    db_state.store.list_collection(&collection)
}

#[tauri::command]
fn db_upsert_record(
    collection: String,
    item: Value,
    db_state: State<'_, DbState>,
) -> Result<DbUpsertResult, String> {
    let (id, version) = db_state.store.upsert_record(&collection, &item)?;
    Ok(DbUpsertResult { id, version })
}

#[tauri::command]
fn db_merge_records(
    collection: String,
    items: Vec<Value>,
    db_state: State<'_, DbState>,
) -> Result<DbMergeResult, String> {
    let (inserted, version) = db_state.store.merge_records(&collection, &items)?;
    Ok(DbMergeResult { inserted, version })
}

#[tauri::command]
fn db_replace_collection(
    collection: String,
    items: Vec<Value>,
    db_state: State<'_, DbState>,
) -> Result<u64, String> {
    db_state.store.replace_collection(&collection, &items)
}

#[tauri::command]
fn db_delete_record(
    collection: String,
    id: String,
    db_state: State<'_, DbState>,
) -> Result<u64, String> {
    db_state.store.delete_record(&collection, &id)
}

#[tauri::command]
fn db_adjust_stock(
    id: String,
    delta: f64,
    db_state: State<'_, DbState>,
) -> Result<DbStockAdjustResult, String> {
    let (stock, version) = db_state.store.adjust_inventory_stock(&id, delta)?;
    Ok(DbStockAdjustResult { stock, version })
}

#[tauri::command]
fn db_get_meta(key: String, db_state: State<'_, DbState>) -> Result<Option<String>, String> {
    db_state.store.get_meta(&key)
}

#[tauri::command]
fn db_set_meta(key: String, value: String, db_state: State<'_, DbState>) -> Result<(), String> {
    db_state.store.set_meta(&key, &value)
}

#[tauri::command]
fn db_get_info(db_state: State<'_, DbState>) -> Result<DbInfoResult, String> {
    let path = db_state.store.db_path();
    let size_bytes = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let counts = db_state.store.collection_counts()?;
    Ok(DbInfoResult {
        db_path: path.to_string_lossy().to_string(),
        size_bytes,
        version: db_state.store.version(),
        counts,
    })
}

/// Compatibilidad hacia atrás: redirige lecturas/escrituras de colecciones directamente a SQLite WAL.
#[tauri::command]
fn write_collection_file(
    collection: String,
    json_content: String,
    db_state: State<'_, DbState>,
) -> Result<String, String> {
    let items: Vec<Value> = serde_json::from_str(&json_content)
        .map_err(|e| format!("JSON de colección inválido: {}", e))?;
    db_state.store.replace_collection(&collection, &items)?;
    Ok(db_state.store.db_path().to_string_lossy().to_string())
}

#[tauri::command]
fn read_collection_file(
    collection: String,
    db_state: State<'_, DbState>,
) -> Result<Option<String>, String> {
    let items = db_state.store.list_collection(&collection)?;
    let raw = serde_json::to_string(&items)
        .map_err(|e| format!("Error serializando colección {}: {}", collection, e))?;
    Ok(Some(raw))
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
    db_state: State<'_, DbState>,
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

    let bind_addr = format!("0.0.0.0:{}", target_port);
    let server = Arc::new(
        Server::http(&bind_addr)
            .map_err(|e| format!("No se pudo iniciar servidor LAN en puerto {}: {}", target_port, e))?,
    );

    lan_state.running.store(true, Ordering::SeqCst);
    *lan_state.port.lock().unwrap_or_else(|e| e.into_inner()) = target_port;
    *lan_state.server.lock().unwrap_or_else(|e| e.into_inner()) = Some(Arc::clone(&server));

    let running_flag = Arc::clone(&lan_state.running);
    let store = Arc::clone(&db_state.store);

    std::thread::spawn(move || {
        while running_flag.load(Ordering::SeqCst) {
            match server.recv_timeout(Duration::from_millis(250)) {
                Ok(Some(request)) => {
                    let store_clone = Arc::clone(&store);
                    let app_clone = app.clone();
                    std::thread::spawn(move || {
                        handle_lan_request(request, target_port, store_clone, app_clone);
                    });
                }
                Ok(None) => continue,
                Err(_) => break,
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
    if let Ok(mut guard) = lan_state.server.lock() {
        if let Some(srv) = guard.take() {
            srv.unblock();
        }
    }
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

/// Cliente HTTP/1.1 real con `ureq` (timeouts reales, chunked encoding, manejo completo de status).
#[tauri::command]
async fn lan_http_request(
    method: String,
    url: String,
    body: Option<String>,
) -> Result<LanHttpResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed_url = url.trim().to_string();
        if !trimmed_url.starts_with("http://") {
            return Err("URL LAN debe comenzar con http://".to_string());
        }

        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(3))
            .timeout_read(Duration::from_secs(12))
            .timeout_write(Duration::from_secs(12))
            .build();

        let method_upper = method.to_uppercase();
        let req = agent
            .request(&method_upper, &trimmed_url)
            .set("Content-Type", "application/json; charset=utf-8");

        let outcome = if let Some(payload) = body {
            req.send_string(&payload)
        } else {
            req.call()
        };

        match outcome {
            Ok(resp) => {
                let status = resp.status();
                let text = resp.into_string().unwrap_or_default();
                Ok(LanHttpResponse { status, body: text })
            }
            Err(ureq::Error::Status(code, resp)) => {
                let text = resp.into_string().unwrap_or_default();
                Ok(LanHttpResponse {
                    status: code,
                    body: text,
                })
            }
            Err(ureq::Error::Transport(t)) => {
                Err(format!("Sin conexión con la PC Principal LAN: {}", t))
            }
        }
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
        model_name: "Qwen 2.5 - 1.5B (Optimizado 8GB RAM)".into(),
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
            emit_progress("Descargando Qwen 2.5 1.5B (986 MB - optimizado 8GB RAM)...", 35);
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

        emit_progress("Asistente IA listo en esta PC", 100);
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
    let root = ensure_data_subfolders().unwrap_or_else(|_| get_schopy_root_dir());
    let sqlite_store = Arc::new(
        SqliteStore::open(&root.join("Datos"))
            .expect("error opening local SQLite database in Documentos\\SchopyPOS\\Datos"),
    );

    let app = tauri::Builder::default()
        .manage(VoiceAiState {
            child: Mutex::new(None),
        })
        .manage(DbState {
            store: Arc::clone(&sqlite_store),
        })
        .manage(LanServerState {
            running: Arc::new(AtomicBool::new(false)),
            port: Mutex::new(DEFAULT_LAN_PORT),
            server: Mutex::new(None),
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
            db_list_records,
            db_upsert_record,
            db_merge_records,
            db_replace_collection,
            db_delete_record,
            db_adjust_stock,
            db_get_meta,
            db_set_meta,
            db_get_info,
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
                if let Ok(mut guard) = lan.server.lock() {
                    if let Some(srv) = guard.take() {
                        srv.unblock();
                    }
                }
            }
            if let Some(db_state) = app_handle.try_state::<DbState>() {
                db_state.store.checkpoint_wal();
            }
        }
    });
}
