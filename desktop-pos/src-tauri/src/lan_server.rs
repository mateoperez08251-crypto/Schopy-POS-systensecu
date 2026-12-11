use crate::db::{sanitize_collection_name, BatchError, BatchRequest, SqliteStore};
use serde::Deserialize;
use serde_json::Value;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tiny_http::{Header, Method, Response, Server, StatusCode};

const MAX_LAN_BODY_BYTES: usize = 32 * 1024 * 1024; // 32 MB

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StockAdjustPayload {
    id: String,
    delta: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NcfUpdatePayload {
    credito: Option<u64>,
    consumo: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NcfAllocatePayload {
    kind: String,
}

pub type LanChangeCallback = Arc<dyn Fn(&str) + Send + Sync>;

#[derive(Clone)]
pub struct LanServerMeta {
    pub host_name: String,
    pub lan_ips: Vec<String>,
}

pub struct LanServerHandle {
    running: Arc<AtomicBool>,
    server: Arc<Server>,
    addr: SocketAddr,
}

impl LanServerHandle {
    /// Arranca el servidor HTTP/1.1 LAN sobre `bind_addr` (ej. `"0.0.0.0:17420"` o `"127.0.0.1:0"` en tests).
    /// Totalmente desacoplado de `tauri::AppHandle`.
    pub fn start(
        bind_addr: &str,
        store: Arc<SqliteStore>,
        on_change: LanChangeCallback,
        meta: LanServerMeta,
    ) -> Result<Self, String> {
        let server = Arc::new(
            Server::http(bind_addr)
                .map_err(|e| format!("No se pudo iniciar servidor LAN en {}: {}", bind_addr, e))?,
        );
        let addr = server
            .server_addr()
            .to_ip()
            .ok_or_else(|| "Dirección de servidor LAN inválida".to_string())?;
        let port = addr.port();

        let running = Arc::new(AtomicBool::new(true));
        let running_loop = Arc::clone(&running);
        let server_loop = Arc::clone(&server);

        std::thread::spawn(move || {
            while running_loop.load(Ordering::SeqCst) {
                match server_loop.recv_timeout(Duration::from_millis(250)) {
                    Ok(Some(request)) => {
                        let store_clone = Arc::clone(&store);
                        let cb_clone = Arc::clone(&on_change);
                        let meta_clone = meta.clone();
                        std::thread::spawn(move || {
                            handle_lan_request(request, port, store_clone, cb_clone, &meta_clone);
                        });
                    }
                    Ok(None) => continue,
                    Err(_) => break,
                }
            }
        });

        Ok(Self {
            running,
            server,
            addr,
        })
    }

    pub fn port(&self) -> u16 {
        self.addr.port()
    }

    #[allow(dead_code)]
    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    pub fn stop(&self) {
        self.running.store(false, Ordering::SeqCst);
        self.server.unblock();
    }
}

impl Drop for LanServerHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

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

pub fn handle_lan_request(
    mut request: tiny_http::Request,
    port: u16,
    store: Arc<SqliteStore>,
    on_change: LanChangeCallback,
    meta: &LanServerMeta,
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
            "hostName": meta.host_name,
            "port": port,
            "version": store.version(),
            "lanIps": meta.lan_ips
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
                r#"{"ok":false,"errorKind":"validation","code":"PAYLOAD_TOO_LARGE","message":"Payload demasiado grande"}"#.into(),
            ));
            return;
        }
    }

    let mut body_str = String::new();
    if matches!(method, Method::Post | Method::Put) {
        if request.as_reader().read_to_string(&mut body_str).is_err() {
            let _ = request.respond(build_json_response(
                400,
                r#"{"ok":false,"errorKind":"validation","code":"READ_ERROR","message":"No se pudo leer el cuerpo HTTP"}"#.into(),
            ));
            return;
        }
        if body_str.len() > MAX_LAN_BODY_BYTES {
            let _ = request.respond(build_json_response(
                413,
                r#"{"ok":false,"errorKind":"validation","code":"PAYLOAD_TOO_LARGE","message":"Payload demasiado grande"}"#.into(),
            ));
            return;
        }
    }

    // POST /api/batch — transacción ACID multi-registro con precondiciones atómicas
    if path == "/api/batch" && method == Method::Post {
        match serde_json::from_str::<BatchRequest>(&body_str) {
            Ok(batch_req) => match store.execute_batch(&batch_req) {
                Ok(res) => {
                    for col in &res.affected_collections {
                        on_change(col);
                    }
                    let body = serde_json::json!({
                        "ok": true,
                        "version": res.version,
                        "affectedCollections": res.affected_collections,
                        "applied": res.applied,
                    })
                    .to_string();
                    let _ = request.respond(build_json_response(200, body));
                }
                Err(BatchError::PreconditionFailed { code, message }) => {
                    let body = serde_json::json!({
                        "ok": false,
                        "errorKind": "precondition_failed",
                        "code": code,
                        "message": message,
                    })
                    .to_string();
                    let _ = request.respond(build_json_response(409, body));
                }
                Err(BatchError::Validation { code, message }) => {
                    let body = serde_json::json!({
                        "ok": false,
                        "errorKind": "validation",
                        "code": code,
                        "message": message,
                    })
                    .to_string();
                    let _ = request.respond(build_json_response(400, body));
                }
                Err(BatchError::Internal { code, message }) => {
                    let body = serde_json::json!({
                        "ok": false,
                        "errorKind": "internal",
                        "code": code,
                        "message": message,
                    })
                    .to_string();
                    let _ = request.respond(build_json_response(500, body));
                }
            },
            Err(e) => {
                let body = serde_json::json!({
                    "ok": false,
                    "errorKind": "validation",
                    "code": "INVALID_BATCH_PAYLOAD",
                    "message": format!("Payload de lote inválido: {}", e),
                })
                .to_string();
                let _ = request.respond(build_json_response(400, body));
            }
        }
        return;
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
                        on_change(&col_name);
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

        // POST /api/collections/:name/upsert (compatibilidad hacia atrás)
        if segs.len() == 2 && segs[1] == "upsert" && method == Method::Post {
            match serde_json::from_str::<Value>(&body_str) {
                Ok(incoming) => match store.upsert_record(&col_name, &incoming) {
                    Ok((id, ver)) => {
                        on_change(&col_name);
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

        // POST /api/collections/:name/adjust-stock (compatibilidad hacia atrás)
        if segs.len() == 2 && segs[1] == "adjust-stock" && method == Method::Post {
            match serde_json::from_str::<StockAdjustPayload>(&body_str) {
                Ok(req) => match store.adjust_inventory_stock(&req.id, req.delta) {
                    Ok((next_stock, ver)) => {
                        on_change("inventory");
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

        // DELETE /api/collections/:name/:id (compatibilidad hacia atrás)
        if segs.len() == 2 && method == Method::Delete {
            let decoded_id = urlencoding::decode(segs[1])
                .map(|c| c.into_owned())
                .unwrap_or_else(|_| segs[1].to_string());
            match store.delete_record(&col_name, &decoded_id) {
                Ok(ver) => {
                    on_change(&col_name);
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

    // GET /api/ncf/sequences — lectura autoritativa de secuencias B01/B02 (ADR-0001)
    if path == "/api/ncf/sequences" && method == Method::Get {
        match store.read_ncf_sequences() {
            Ok((credito, consumo)) => {
                let _ = request.respond(build_json_response(
                    200,
                    serde_json::json!({ "credito": credito, "consumo": consumo }).to_string(),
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

    // POST /api/ncf/sequences — actualización explícita parcial (solo campos enviados)
    if path == "/api/ncf/sequences" && method == Method::Post {
        match serde_json::from_str::<NcfUpdatePayload>(&body_str) {
            Ok(req) => match store.update_ncf_sequences(req.credito, req.consumo) {
                Ok((credito, consumo)) => {
                    on_change("ncf");
                    let _ = request.respond(build_json_response(
                        200,
                        serde_json::json!({ "credito": credito, "consumo": consumo }).to_string(),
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
                    r#"{"error":"invalid_payload"}"#.into(),
                ));
            }
        }
        return;
    }

    // POST /api/ncf/allocate — asignación atómica de siguiente B01 o B02 en PC Principal
    if path == "/api/ncf/allocate" && method == Method::Post {
        match serde_json::from_str::<NcfAllocatePayload>(&body_str) {
            Ok(req) => match store.allocate_ncf_sequence(&req.kind) {
                Ok((sequence, ncf, version)) => {
                    on_change("ncf");
                    let _ = request.respond(build_json_response(
                        200,
                        serde_json::json!({ "sequence": sequence, "ncf": ncf, "version": version })
                            .to_string(),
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
                    r#"{"error":"invalid_payload"}"#.into(),
                ));
            }
        }
        return;
    }

    let _ = request.respond(build_json_response(404, r#"{"error":"not_found"}"#.into()));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::{Barrier, Mutex};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn start_test_server(tag: &str) -> (LanServerHandle, Arc<SqliteStore>, Arc<Mutex<Vec<String>>>, PathBuf) {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("schopy_lan_test_{}_{}", tag, nonce));
        let store = Arc::new(SqliteStore::open(&dir).expect("open temp store"));
        let events = Arc::new(Mutex::new(Vec::<String>::new()));
        let events_cb = Arc::clone(&events);
        let handle = LanServerHandle::start(
            "127.0.0.1:0",
            Arc::clone(&store),
            Arc::new(move |col: &str| {
                events_cb.lock().unwrap().push(col.to_string());
            }),
            LanServerMeta {
                host_name: "PC-TEST".into(),
                lan_ips: vec!["127.0.0.1".into()],
            },
        )
        .expect("start test LAN server");
        (handle, store, events, dir)
    }

    #[test]
    fn lan_batch_commits_and_notifies_affected_collections() {
        let (server, store, events, dir) = start_test_server("batch_commit");
        store
            .upsert_record(
                "inventory",
                &serde_json::json!({ "id": "p1", "name": "Aceite", "stock": 12 }),
            )
            .unwrap();

        let base = format!("http://{}", server.addr());
        let payload = serde_json::json!({
            "preconditions": [],
            "ops": [
                {
                    "kind": "upsert",
                    "collection": "sales",
                    "record": { "id": "TRX-100", "docId": "TRX-100", "total": 500, "status": "completed" }
                },
                {
                    "kind": "adjust_stock",
                    "id": "p1",
                    "delta": -2
                }
            ]
        });

        let resp = ureq::post(&format!("{}/api/batch", base))
            .set("Content-Type", "application/json")
            .send_string(&payload.to_string())
            .expect("POST /api/batch should return 200");
        assert_eq!(resp.status(), 200);
        let body: Value = serde_json::from_str(&resp.into_string().unwrap()).unwrap();
        assert_eq!(body["ok"], true);
        assert_eq!(body["affectedCollections"], serde_json::json!(["inventory", "sales"]));

        // Verificar notificación de cambios y persistencia real en SQLite WAL
        let fired = events.lock().unwrap().clone();
        assert!(fired.contains(&"inventory".to_string()));
        assert!(fired.contains(&"sales".to_string()));
        assert_eq!(
            store.list_collection("inventory").unwrap()[0]["stock"].as_f64(),
            Some(10.0)
        );

        server.stop();
        drop(store);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn lan_batch_concurrent_double_return_allows_only_one_200_and_second_409() {
        let (server, store, _events, dir) = start_test_server("double_return");
        store
            .upsert_record(
                "inventory",
                &serde_json::json!({ "id": "p1", "name": "Filtro", "stock": 5 }),
            )
            .unwrap();
        store
            .upsert_record(
                "sales",
                &serde_json::json!({ "id": "TRX-55", "docId": "TRX-55", "status": "completed" }),
            )
            .unwrap();

        let url = format!("http://{}/api/batch", server.addr());
        let body_str = serde_json::json!({
            "preconditions": [
                {
                    "kind": "record_field_ne",
                    "collection": "sales",
                    "id": "TRX-55",
                    "field": "status",
                    "value": "returned",
                    "code": "CONFLICT_ALREADY_RETURNED",
                    "message": "Venta ya devuelta"
                }
            ],
            "ops": [
                {
                    "kind": "upsert",
                    "collection": "sales",
                    "record": { "id": "TRX-55", "docId": "TRX-55", "status": "returned" },
                    "isPartialUpdate": true
                },
                {
                    "kind": "adjust_stock",
                    "id": "p1",
                    "delta": 3
                }
            ]
        })
        .to_string();

        let barrier = Arc::new(Barrier::new(2));
        let mut handles = Vec::new();
        for _ in 0..2 {
            let b = Arc::clone(&barrier);
            let u = url.clone();
            let payload = body_str.clone();
            handles.push(std::thread::spawn(move || {
                b.wait();
                match ureq::post(&u)
                    .set("Content-Type", "application/json")
                    .send_string(&payload)
                {
                    Ok(r) => (r.status(), r.into_string().unwrap_or_default()),
                    Err(ureq::Error::Status(code, r)) => (code, r.into_string().unwrap_or_default()),
                    Err(e) => panic!("unexpected transport error: {}", e),
                }
            }));
        }

        let mut statuses: Vec<u16> = handles
            .into_iter()
            .map(|h| {
                let (code, txt) = h.join().unwrap();
                if code == 409 {
                    let parsed: Value = serde_json::from_str(&txt).unwrap();
                    assert_eq!(parsed["code"], "CONFLICT_ALREADY_RETURNED");
                }
                code
            })
            .collect();
        statuses.sort();
        assert_eq!(statuses, vec![200, 409]);

        // El stock se restauró UNA sola vez: 5 + 3 = 8 (jamás 11)
        assert_eq!(
            store.list_collection("inventory").unwrap()[0]["stock"].as_f64(),
            Some(8.0)
        );

        server.stop();
        drop(store);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn lan_audit_logs_and_ncf_allocate_over_http() {
        let (server, store, _events, dir) = start_test_server("audit_ncf");
        let base = format!("http://{}", server.addr());

        // Guardar audit_log vía /api/batch y leer vía /api/collections/audit_logs
        let batch_resp = ureq::post(&format!("{}/api/batch", base))
            .set("Content-Type", "application/json")
            .send_string(
                &serde_json::json!({
                    "ops": [{
                        "kind": "upsert",
                        "collection": "audit_logs",
                        "record": {
                            "id": "aud-99",
                            "companyId": "c1",
                            "userName": "Caja 2",
                            "action": "Venta Completada",
                            "details": "Total $100",
                            "severity": "info",
                            "timestamp": "2026-12-10T18:30:00.000Z"
                        }
                    }]
                })
                .to_string(),
            )
            .unwrap();
        assert_eq!(batch_resp.status(), 200);

        let list_resp = ureq::get(&format!("{}/api/collections/audit_logs", base))
            .call()
            .unwrap();
        let logs: Vec<Value> = serde_json::from_str(&list_resp.into_string().unwrap()).unwrap();
        assert_eq!(logs.len(), 1);
        assert_eq!(logs[0]["id"], "aud-99");

        // Asignar dos NCF B01 por HTTP sin colisión
        let n1: Value = serde_json::from_str(
            &ureq::post(&format!("{}/api/ncf/allocate", base))
                .set("Content-Type", "application/json")
                .send_string(r#"{"kind":"B01"}"#)
                .unwrap()
                .into_string()
                .unwrap(),
        )
        .unwrap();
        let n2: Value = serde_json::from_str(
            &ureq::post(&format!("{}/api/ncf/allocate", base))
                .set("Content-Type", "application/json")
                .send_string(r#"{"kind":"B01"}"#)
                .unwrap()
                .into_string()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(n1["ncf"], "B0100000001");
        assert_eq!(n2["ncf"], "B0100000002");

        server.stop();
        drop(store);
        let _ = fs::remove_dir_all(dir);
    }
}

