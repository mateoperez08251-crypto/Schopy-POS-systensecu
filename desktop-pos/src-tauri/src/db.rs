use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub const ALL_COLLECTIONS: [&str; 12] = [
    "inventory",
    "customers",
    "sales",
    "mechanics",
    "staff",
    "suppliers",
    "receivings",
    "quotes",
    "repairs",
    "returns",
    "cash_registers",
    "audit_logs",
];

pub struct SqliteStore {
    conn: Mutex<Connection>,
    db_path: PathBuf,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BatchPrecondition {
    RecordFieldNe {
        collection: String,
        id: String,
        field: String,
        value: Value,
        code: String,
        #[serde(default)]
        message: Option<String>,
    },
    RecordFieldEq {
        collection: String,
        id: String,
        field: String,
        value: Value,
        code: String,
        #[serde(default)]
        message: Option<String>,
    },
    RecordExists {
        collection: String,
        id: String,
        code: String,
        #[serde(default)]
        message: Option<String>,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BatchOp {
    Upsert {
        collection: String,
        record: Value,
        #[serde(default, rename = "isPartialUpdate")]
        is_partial_update: bool,
        #[serde(default, rename = "skipIfMissing")]
        skip_if_missing: bool,
    },
    Delete {
        collection: String,
        id: String,
    },
    AdjustStock {
        id: String,
        delta: f64,
    },
}

#[derive(Debug, Clone, Deserialize)]
pub struct BatchRequest {
    #[serde(default)]
    pub preconditions: Vec<BatchPrecondition>,
    pub ops: Vec<BatchOp>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BatchAppliedEffect {
    Upsert {
        collection: String,
        id: String,
        record: Value,
    },
    Delete {
        collection: String,
        id: String,
    },
    AdjustStock {
        collection: String,
        id: String,
        stock: f64,
        existed: bool,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchResult {
    pub version: u64,
    pub affected_collections: Vec<String>,
    pub applied: Vec<BatchAppliedEffect>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "errorKind", rename_all = "snake_case")]
pub enum BatchError {
    PreconditionFailed { code: String, message: String },
    Validation { code: String, message: String },
    Internal { code: String, message: String },
}

fn now_iso_approx() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    secs.to_string()
}

pub fn sanitize_collection_name(raw: &str) -> String {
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

/// Fuente única de verdad para el redondeo a 4 decimales y piso estricto >= 0 en stock/minStock.
pub fn clamp_stock(raw: f64) -> f64 {
    if !raw.is_finite() || raw <= 0.0 {
        0.0
    } else {
        (raw * 10000.0).round() / 10000.0
    }
}

pub fn extract_item_id(col: &str, item: &Value) -> Option<String> {
    let keys: [&str; 2] = if col == "sales" {
        ["docId", "id"]
    } else {
        ["id", "docId"]
    };
    for k in keys {
        if let Some(v) = item.get(k) {
            if let Some(s) = v.as_str() {
                if !s.trim().is_empty() {
                    return Some(s.trim().to_string());
                }
            } else if v.is_number() {
                return Some(v.to_string());
            }
        }
    }
    None
}

fn extract_company_id(item: &Value) -> String {
    item.get("companyId")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

/// Garantiza invariante de negocio: el inventario jamás puede almacenar stock o stock mínimo negativos.
fn sanitize_record_value(col: &str, item: &Value) -> Value {
    if col != "inventory" {
        return item.clone();
    }
    let mut cloned = item.clone();
    if let Some(obj) = cloned.as_object_mut() {
        if let Some(st) = obj.get("stock").and_then(|v| v.as_f64()) {
            obj.insert("stock".into(), serde_json::json!(clamp_stock(st)));
        }
        if let Some(ms) = obj.get("minStock").and_then(|v| v.as_f64()) {
            obj.insert("minStock".into(), serde_json::json!(clamp_stock(ms)));
        }
    }
    cloned
}

fn read_version_tx(tx: &rusqlite::Transaction<'_>) -> u64 {
    tx.query_row(
        "SELECT value FROM meta WHERE key = 'db_version'",
        [],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .ok()
    .flatten()
    .and_then(|s| s.parse::<u64>().ok())
    .unwrap_or(1)
}

fn bump_version_tx(tx: &rusqlite::Transaction<'_>) -> Result<u64, String> {
    let current = read_version_tx(tx);
    let next = current.saturating_add(1);
    tx.execute(
        "INSERT INTO meta (key, value) VALUES ('db_version', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![next.to_string()],
    )
    .map_err(|e| format!("Error actualizando versión SQLite: {}", e))?;
    Ok(next)
}

fn read_record_tx(
    tx: &rusqlite::Transaction<'_>,
    col: &str,
    id: &str,
) -> Result<Option<Value>, String> {
    let raw: Option<String> = tx
        .query_row(
            "SELECT data FROM records WHERE collection = ?1 AND id = ?2",
            params![col, id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| format!("Error leyendo registro '{}' en '{}': {}", id, col, e))?;

    match raw {
        Some(s) => serde_json::from_str::<Value>(&s)
            .map(Some)
            .map_err(|e| format!("Error parseando registro '{}' en '{}': {}", id, col, e)),
        None => Ok(None),
    }
}

fn upsert_in_tx(
    tx: &rusqlite::Transaction<'_>,
    collection: &str,
    incoming: &Value,
    is_partial_update: bool,
    skip_if_missing: bool,
    ts: &str,
) -> Result<Option<(String, Value)>, BatchError> {
    let col = sanitize_collection_name(collection);
    let id = extract_item_id(&col, incoming).ok_or_else(|| BatchError::Validation {
        code: "MISSING_RECORD_ID".into(),
        message: format!("Registro sin identificador válido en '{}'", col),
    })?;

    let existing = read_record_tx(tx, &col, &id).map_err(|e| BatchError::Internal {
        code: "SQLITE_READ_ERROR".into(),
        message: e,
    })?;

    if existing.is_none() && skip_if_missing {
        return Ok(None);
    }

    let merged_val = if is_partial_update {
        match existing {
            Some(mut dest) => {
                if let (Some(dest_obj), Some(src_obj)) = (dest.as_object_mut(), incoming.as_object()) {
                    for (k, v) in src_obj {
                        // Protege la invariante: actualizaciones parciales de inventario nunca pisan stock directamente
                        if col == "inventory" && k == "stock" {
                            continue;
                        }
                        dest_obj.insert(k.clone(), v.clone());
                    }
                    dest
                } else {
                    incoming.clone()
                }
            }
            None => incoming.clone(),
        }
    } else {
        incoming.clone()
    };

    let final_val = sanitize_record_value(&col, &merged_val);
    let cid = extract_company_id(&final_val);
    let serialized = serde_json::to_string(&final_val).map_err(|e| BatchError::Internal {
        code: "SERIALIZATION_ERROR".into(),
        message: format!("Error serializando registro JSON: {}", e),
    })?;

    tx.execute(
        "INSERT INTO records (collection, id, company_id, data, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(collection, id) DO UPDATE SET
           company_id = excluded.company_id,
           data = excluded.data,
           updated_at = excluded.updated_at",
        params![col, id, cid, serialized, ts],
    )
    .map_err(|e| BatchError::Internal {
        code: "SQLITE_WRITE_ERROR".into(),
        message: format!("Error guardando registro en SQLite: {}", e),
    })?;

    Ok(Some((id, final_val)))
}

fn delete_in_tx(
    tx: &rusqlite::Transaction<'_>,
    collection: &str,
    id: &str,
) -> Result<(), BatchError> {
    if id.trim().is_empty() {
        return Err(BatchError::Validation {
            code: "MISSING_RECORD_ID".into(),
            message: format!("ID vacío al eliminar en '{}'", collection),
        });
    }
    let col = sanitize_collection_name(collection);
    tx.execute(
        "DELETE FROM records WHERE collection = ?1 AND id = ?2",
        params![col, id],
    )
    .map_err(|e| BatchError::Internal {
        code: "SQLITE_WRITE_ERROR".into(),
        message: format!("Error eliminando registro: {}", e),
    })?;
    Ok(())
}

fn adjust_stock_in_tx(
    tx: &rusqlite::Transaction<'_>,
    id: &str,
    delta: f64,
    ts: &str,
) -> Result<(f64, bool), BatchError> {
    if id.trim().is_empty() || !delta.is_finite() {
        return Err(BatchError::Validation {
            code: "INVALID_STOCK_ADJUSTMENT".into(),
            message: format!("Ajuste de stock inválido para '{}'", id),
        });
    }

    let existing = read_record_tx(tx, "inventory", id).map_err(|e| BatchError::Internal {
        code: "SQLITE_READ_ERROR".into(),
        message: e,
    })?;

    let mut item = match existing {
        Some(v) => v,
        None => return Ok((0.0, false)),
    };

    let curr = clamp_stock(item.get("stock").and_then(|v| v.as_f64()).unwrap_or(0.0));
    let next_stock = clamp_stock(curr + delta);
    if let Some(obj) = item.as_object_mut() {
        obj.insert("stock".into(), serde_json::json!(next_stock));
    }

    let cid = extract_company_id(&item);
    let serialized = serde_json::to_string(&item).map_err(|e| BatchError::Internal {
        code: "SERIALIZATION_ERROR".into(),
        message: format!("Error serializando stock actualizado: {}", e),
    })?;

    tx.execute(
        "UPDATE records SET company_id = ?1, data = ?2, updated_at = ?3
         WHERE collection = 'inventory' AND id = ?4",
        params![cid, serialized, ts, id],
    )
    .map_err(|e| BatchError::Internal {
        code: "SQLITE_WRITE_ERROR".into(),
        message: format!("Error actualizando stock SQLite: {}", e),
    })?;

    Ok((next_stock, true))
}

fn evaluate_preconditions_tx(
    tx: &rusqlite::Transaction<'_>,
    preconditions: &[BatchPrecondition],
) -> Result<(), BatchError> {
    for pre in preconditions {
        match pre {
            BatchPrecondition::RecordFieldNe {
                collection,
                id,
                field,
                value,
                code,
                message,
            } => {
                let col = sanitize_collection_name(collection);
                let existing = read_record_tx(tx, &col, id).map_err(|e| BatchError::Internal {
                    code: "SQLITE_READ_ERROR".into(),
                    message: e,
                })?;
                if let Some(record) = existing {
                    if record.get(field) == Some(value) {
                        return Err(BatchError::PreconditionFailed {
                            code: code.clone(),
                            message: message.clone().unwrap_or_else(|| {
                                format!(
                                    "Precondición '{}' rechazada en '{}' ({}): el campo '{}' coincide con el valor prohibido.",
                                    code, col, id, field
                                )
                            }),
                        });
                    }
                }
            }
            BatchPrecondition::RecordFieldEq {
                collection,
                id,
                field,
                value,
                code,
                message,
            } => {
                let col = sanitize_collection_name(collection);
                let existing = read_record_tx(tx, &col, id).map_err(|e| BatchError::Internal {
                    code: "SQLITE_READ_ERROR".into(),
                    message: e,
                })?;
                let matches = existing
                    .as_ref()
                    .and_then(|record| record.get(field))
                    .map(|actual| actual == value)
                    .unwrap_or(false);
                if !matches {
                    return Err(BatchError::PreconditionFailed {
                        code: code.clone(),
                        message: message.clone().unwrap_or_else(|| {
                            format!(
                                "Precondición '{}' rechazada en '{}' ({}): el campo '{}' no tiene el valor esperado.",
                                code, col, id, field
                            )
                        }),
                    });
                }
            }
            BatchPrecondition::RecordExists {
                collection,
                id,
                code,
                message,
            } => {
                let col = sanitize_collection_name(collection);
                let existing = read_record_tx(tx, &col, id).map_err(|e| BatchError::Internal {
                    code: "SQLITE_READ_ERROR".into(),
                    message: e,
                })?;
                if existing.is_none() {
                    return Err(BatchError::PreconditionFailed {
                        code: code.clone(),
                        message: message.clone().unwrap_or_else(|| {
                            format!(
                                "Precondición '{}' rechazada: el registro '{}' no existe en '{}'.",
                                code, id, col
                            )
                        }),
                    });
                }
            }
        }
    }
    Ok(())
}

impl SqliteStore {
    pub fn open(datos_dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(datos_dir)
            .map_err(|e| format!("No se pudo crear carpeta de datos: {}", e))?;

        let db_path = datos_dir.join("schopy_pos.db");
        let conn = Connection::open(&db_path)
            .map_err(|e| format!("No se pudo abrir base de datos SQLite: {}", e))?;

        // Configuración ACID duradera resistente a apagones (WAL + synchronous=FULL)
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = FULL;
             PRAGMA busy_timeout = 5000;
             PRAGMA foreign_keys = ON;
             PRAGMA temp_store = MEMORY;

             CREATE TABLE IF NOT EXISTS records (
               collection TEXT NOT NULL,
               id TEXT NOT NULL,
               company_id TEXT NOT NULL DEFAULT '',
               data TEXT NOT NULL,
               updated_at TEXT NOT NULL,
               PRIMARY KEY (collection, id)
             );

             CREATE INDEX IF NOT EXISTS idx_records_col_company
               ON records (collection, company_id);

             CREATE TABLE IF NOT EXISTS meta (
               key TEXT PRIMARY KEY,
               value TEXT NOT NULL
             );

             INSERT OR IGNORE INTO meta (key, value) VALUES ('db_version', '1');",
        )
        .map_err(|e| format!("Error inicializando esquema SQLite: {}", e))?;

        let store = Self {
            conn: Mutex::new(conn),
            db_path,
        };

        // Migración única no destructiva desde archivos .json heredados en Documentos\SchopyPOS\Datos\
        store.migrate_legacy_json_files(datos_dir)?;
        // Saneamiento automático: corrige cualquier producto histórico con stock negativo a 0
        let _ = store.sanitize_negative_inventory_stocks();
        Ok(store)
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    fn migrate_legacy_json_files(&self, datos_dir: &Path) -> Result<(), String> {
        let mut conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let already: Option<String> = conn
            .query_row(
                "SELECT value FROM meta WHERE key = 'legacy_json_migrated_v1'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("Error consultando bandera de migración: {}", e))?;

        if already.as_deref() == Some("1") {
            return Ok(());
        }

        let tx = conn
            .transaction()
            .map_err(|e| format!("Error iniciando transacción de migración: {}", e))?;
        let ts = now_iso_approx();
        let mut migrated_any = false;

        for col in ALL_COLLECTIONS {
            let json_path = datos_dir.join(format!("{}.json", col));
            if !json_path.exists() {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&json_path) {
                if let Ok(items) = serde_json::from_str::<Vec<Value>>(&raw) {
                    for item in items {
                        let clean_item = sanitize_record_value(col, &item);
                        if let Some(id) = extract_item_id(col, &clean_item) {
                            let cid = extract_company_id(&clean_item);
                            if let Ok(serialized) = serde_json::to_string(&clean_item) {
                                let changed = tx
                                    .execute(
                                        "INSERT OR IGNORE INTO records (collection, id, company_id, data, updated_at)
                                         VALUES (?1, ?2, ?3, ?4, ?5)",
                                        params![col, id, cid, serialized, ts],
                                    )
                                    .unwrap_or(0);
                                if changed > 0 {
                                    migrated_any = true;
                                }
                            }
                        }
                    }
                }
            }
        }

        if migrated_any {
            let _ = bump_version_tx(&tx);
        }

        tx.execute(
            "INSERT INTO meta (key, value) VALUES ('legacy_json_migrated_v1', '1')
             ON CONFLICT(key) DO UPDATE SET value = '1'",
            [],
        )
        .map_err(|e| format!("Error guardando estado de migración: {}", e))?;

        tx.commit()
            .map_err(|e| format!("Error confirmando migración SQLite: {}", e))?;
        Ok(())
    }

    /// Corrige a 0 cualquier producto del inventario que haya quedado con stock negativo.
    pub fn sanitize_negative_inventory_stocks(&self) -> Result<usize, String> {
        let mut conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let rows_to_fix: Vec<(String, String)> = {
            let mut stmt = conn
                .prepare("SELECT id, data FROM records WHERE collection = 'inventory'")
                .map_err(|e| format!("Error leyendo inventario para saneamiento: {}", e))?;
            let mapped = stmt
                .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
                .map_err(|e| format!("Error iterando inventario: {}", e))?;
            let mut out = Vec::new();
            for row in mapped.flatten() {
                if let Ok(mut val) = serde_json::from_str::<Value>(&row.1) {
                    let st = val.get("stock").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    let clamped = clamp_stock(st);
                    if st < 0.0 || !st.is_finite() {
                        if let Some(obj) = val.as_object_mut() {
                            obj.insert("stock".into(), serde_json::json!(clamped));
                        }
                        if let Ok(serialized) = serde_json::to_string(&val) {
                            out.push((row.0, serialized));
                        }
                    }
                }
            }
            out
        };

        if rows_to_fix.is_empty() {
            return Ok(0);
        }

        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| format!("Error iniciando saneamiento de stock negativo: {}", e))?;
        let ts = now_iso_approx();
        for (id, serialized) in &rows_to_fix {
            tx.execute(
                "UPDATE records SET data = ?1, updated_at = ?2 WHERE collection = 'inventory' AND id = ?3",
                params![serialized, ts, id],
            )
            .map_err(|e| format!("Error corrigiendo stock negativo de '{}': {}", id, e))?;
        }
        let _ = bump_version_tx(&tx);
        tx.commit()
            .map_err(|e| format!("Error confirmando saneamiento de stock negativo: {}", e))?;
        Ok(rows_to_fix.len())
    }

    pub fn version(&self) -> u64 {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        conn.query_row(
            "SELECT value FROM meta WHERE key = 'db_version'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .ok()
        .flatten()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(1)
    }

    pub fn get_meta(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        conn.query_row("SELECT value FROM meta WHERE key = ?1", params![key], |r| {
            r.get::<_, String>(0)
        })
        .optional()
        .map_err(|e| format!("Error leyendo meta '{}': {}", key, e))
    }

    pub fn set_meta(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        conn.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map_err(|e| format!("Error escribiendo meta '{}': {}", key, e))?;
        Ok(())
    }

    pub fn list_collection(&self, collection: &str) -> Result<Vec<Value>, String> {
        let col = sanitize_collection_name(collection);
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let mut stmt = conn
            .prepare("SELECT data FROM records WHERE collection = ?1 ORDER BY rowid ASC")
            .map_err(|e| format!("Error preparando consulta {}: {}", col, e))?;

        let rows = stmt
            .query_map(params![col], |row| row.get::<_, String>(0))
            .map_err(|e| format!("Error ejecutando consulta {}: {}", col, e))?;

        let mut items = Vec::new();
        for row in rows {
            if let Ok(raw) = row {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    items.push(val);
                }
            }
        }
        Ok(items)
    }

    /// Ejecuta un lote multi-registro ACID en UNA sola transacción `BEGIN IMMEDIATE`.
    /// Evalúa todas las precondiciones antes de mutar y revierte por completo ante cualquier fallo.
    pub fn execute_batch(&self, req: &BatchRequest) -> Result<BatchResult, BatchError> {
        let mut conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| BatchError::Internal {
                code: "SQLITE_TX_ERROR".into(),
                message: format!("Error iniciando transacción de lote SQLite: {}", e),
            })?;

        evaluate_preconditions_tx(&tx, &req.preconditions)?;

        if req.ops.is_empty() {
            let ver = read_version_tx(&tx);
            tx.commit().map_err(|e| BatchError::Internal {
                code: "SQLITE_COMMIT_ERROR".into(),
                message: format!("Error confirmando lote vacío: {}", e),
            })?;
            return Ok(BatchResult {
                version: ver,
                affected_collections: Vec::new(),
                applied: Vec::new(),
            });
        }

        let ts = now_iso_approx();
        let mut affected = BTreeSet::new();
        let mut applied = Vec::with_capacity(req.ops.len());

        for op in &req.ops {
            match op {
                BatchOp::Upsert {
                    collection,
                    record,
                    is_partial_update,
                    skip_if_missing,
                } => {
                    let col = sanitize_collection_name(collection);
                    if let Some((id, final_val)) =
                        upsert_in_tx(&tx, &col, record, *is_partial_update, *skip_if_missing, &ts)?
                    {
                        affected.insert(col.clone());
                        applied.push(BatchAppliedEffect::Upsert {
                            collection: col,
                            id,
                            record: final_val,
                        });
                    }
                }
                BatchOp::Delete { collection, id } => {
                    let col = sanitize_collection_name(collection);
                    delete_in_tx(&tx, &col, id)?;
                    affected.insert(col.clone());
                    applied.push(BatchAppliedEffect::Delete {
                        collection: col,
                        id: id.clone(),
                    });
                }
                BatchOp::AdjustStock { id, delta } => {
                    let (stock, existed) = adjust_stock_in_tx(&tx, id, *delta, &ts)?;
                    if existed {
                        affected.insert("inventory".to_string());
                    }
                    applied.push(BatchAppliedEffect::AdjustStock {
                        collection: "inventory".to_string(),
                        id: id.clone(),
                        stock,
                        existed,
                    });
                }
            }
        }

        let ver = if applied.is_empty() {
            read_version_tx(&tx)
        } else {
            bump_version_tx(&tx).map_err(|e| BatchError::Internal {
                code: "SQLITE_VERSION_ERROR".into(),
                message: e,
            })?
        };

        tx.commit().map_err(|e| BatchError::Internal {
            code: "SQLITE_COMMIT_ERROR".into(),
            message: format!("Error confirmando transacción de lote SQLite: {}", e),
        })?;

        Ok(BatchResult {
            version: ver,
            affected_collections: affected.into_iter().collect(),
            applied,
        })
    }

    pub fn upsert_record(&self, collection: &str, incoming: &Value) -> Result<(String, u64), String> {
        let col = sanitize_collection_name(collection);
        let id = extract_item_id(&col, incoming)
            .ok_or_else(|| format!("Registro sin identificador válido en '{}'", col))?;

        let mut conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| format!("Error iniciando transacción SQLite: {}", e))?;

        let existing = read_record_tx(&tx, &col, &id)?;
        let merged = match existing {
            Some(mut dest) => {
                if let (Some(dest_obj), Some(src_obj)) = (dest.as_object_mut(), incoming.as_object()) {
                    for (k, v) in src_obj {
                        dest_obj.insert(k.clone(), v.clone());
                    }
                    dest
                } else {
                    incoming.clone()
                }
            }
            None => incoming.clone(),
        };

        let final_val = sanitize_record_value(&col, &merged);
        let cid = extract_company_id(&final_val);
        let serialized = serde_json::to_string(&final_val)
            .map_err(|e| format!("Error serializando registro JSON: {}", e))?;
        let ts = now_iso_approx();

        tx.execute(
            "INSERT INTO records (collection, id, company_id, data, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(collection, id) DO UPDATE SET
               company_id = excluded.company_id,
               data = excluded.data,
               updated_at = excluded.updated_at",
            params![col, id, cid, serialized, ts],
        )
        .map_err(|e| format!("Error guardando registro en SQLite: {}", e))?;

        let ver = bump_version_tx(&tx)?;
        tx.commit()
            .map_err(|e| format!("Error confirmando transacción SQLite: {}", e))?;

        Ok((id, ver))
    }

    pub fn merge_records(&self, collection: &str, items: &[Value]) -> Result<(usize, u64), String> {
        let col = sanitize_collection_name(collection);
        let mut conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| format!("Error iniciando transacción merge: {}", e))?;

        let ts = now_iso_approx();
        let mut inserted = 0usize;

        for item in items {
            let clean_item = sanitize_record_value(&col, item);
            if let Some(id) = extract_item_id(&col, &clean_item) {
                let cid = extract_company_id(&clean_item);
                let serialized = serde_json::to_string(&clean_item)
                    .map_err(|e| format!("Error serializando registro: {}", e))?;
                let changed = tx
                    .execute(
                        "INSERT OR IGNORE INTO records (collection, id, company_id, data, updated_at)
                         VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![col, id, cid, serialized, ts],
                    )
                    .map_err(|e| format!("Error fusionando registro en SQLite: {}", e))?;
                if changed > 0 {
                    inserted += 1;
                }
            }
        }

        let ver = if inserted > 0 {
            bump_version_tx(&tx)?
        } else {
            read_version_tx(&tx)
        };

        tx.commit()
            .map_err(|e| format!("Error confirmando merge SQLite: {}", e))?;
        Ok((inserted, ver))
    }

    pub fn replace_collection(&self, collection: &str, items: &[Value]) -> Result<u64, String> {
        let col = sanitize_collection_name(collection);
        let mut conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| format!("Error iniciando reemplazo de colección: {}", e))?;

        tx.execute("DELETE FROM records WHERE collection = ?1", params![col])
            .map_err(|e| format!("Error limpiando colección {}: {}", col, e))?;

        let ts = now_iso_approx();
        for item in items {
            let clean_item = sanitize_record_value(&col, item);
            if let Some(id) = extract_item_id(&col, &clean_item) {
                let cid = extract_company_id(&clean_item);
                let serialized = serde_json::to_string(&clean_item)
                    .map_err(|e| format!("Error serializando registro: {}", e))?;
                tx.execute(
                    "INSERT INTO records (collection, id, company_id, data, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(collection, id) DO UPDATE SET
                       company_id = excluded.company_id,
                       data = excluded.data,
                       updated_at = excluded.updated_at",
                    params![col, id, cid, serialized, ts],
                )
                .map_err(|e| format!("Error insertando registro en {}: {}", col, e))?;
            }
        }

        let ver = bump_version_tx(&tx)?;
        tx.commit()
            .map_err(|e| format!("Error confirmando reemplazo SQLite: {}", e))?;
        Ok(ver)
    }

    pub fn delete_record(&self, collection: &str, id: &str) -> Result<u64, String> {
        let mut conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| format!("Error iniciando borrado SQLite: {}", e))?;

        delete_in_tx(&tx, collection, id).map_err(|e| match e {
            BatchError::Validation { message, .. }
            | BatchError::Internal { message, .. }
            | BatchError::PreconditionFailed { message, .. } => message,
        })?;

        let ver = bump_version_tx(&tx)?;
        tx.commit()
            .map_err(|e| format!("Error confirmando borrado SQLite: {}", e))?;
        Ok(ver)
    }

    pub fn adjust_inventory_stock(&self, id: &str, delta: f64) -> Result<(f64, u64), String> {
        let mut conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| format!("Error iniciando transacción de stock: {}", e))?;
        let ts = now_iso_approx();

        let (next_stock, _) = adjust_stock_in_tx(&tx, id, delta, &ts).map_err(|e| match e {
            BatchError::Validation { message, .. }
            | BatchError::Internal { message, .. }
            | BatchError::PreconditionFailed { message, .. } => message,
        })?;

        let ver = bump_version_tx(&tx)?;
        tx.commit()
            .map_err(|e| format!("Error confirmando stock SQLite: {}", e))?;

        Ok((next_stock, ver))
    }

    pub fn snapshot_all(&self) -> Result<Map<String, Value>, String> {
        let mut map = Map::new();
        for col in ALL_COLLECTIONS {
            let items = self.list_collection(col)?;
            map.insert(col.to_string(), Value::Array(items));
        }
        Ok(map)
    }

    pub fn collection_counts(&self) -> Result<Map<String, Value>, String> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let mut stmt = conn
            .prepare("SELECT collection, COUNT(*) FROM records GROUP BY collection")
            .map_err(|e| format!("Error contando colecciones: {}", e))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })
            .map_err(|e| format!("Error leyendo conteos: {}", e))?;

        let mut map = Map::new();
        for col in ALL_COLLECTIONS {
            map.insert(col.to_string(), serde_json::json!(0));
        }
        for row in rows.flatten() {
            map.insert(row.0, serde_json::json!(row.1));
        }
        Ok(map)
    }

    pub fn read_ncf_sequences(&self) -> Result<(u64, u64), String> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let read_key = |key: &str| -> Result<u64, String> {
            let raw: Option<String> = conn
                .query_row("SELECT value FROM meta WHERE key = ?1", params![key], |r| r.get(0))
                .optional()
                .map_err(|e| format!("Error leyendo secuencia NCF '{}': {}", key, e))?;
            Ok(raw.and_then(|s| s.parse::<u64>().ok()).filter(|&n| n >= 1).unwrap_or(1))
        };
        let b01 = read_key("ncf_credito_seq")?;
        let b02 = read_key("ncf_consumo_seq")?;
        Ok((b01, b02))
    }

    pub fn update_ncf_sequences(
        &self,
        credito_b01: Option<u64>,
        consumo_b02: Option<u64>,
    ) -> Result<(u64, u64), String> {
        if let Some(v) = credito_b01 {
            if v < 1 {
                return Err("La secuencia NCF B01 debe ser un entero mayor o igual a 1.".into());
            }
        }
        if let Some(v) = consumo_b02 {
            if v < 1 {
                return Err("La secuencia NCF B02 debe ser un entero mayor o igual a 1.".into());
            }
        }
        let mut conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| format!("Error iniciando transacción NCF: {}", e))?;

        if let Some(v) = credito_b01 {
            tx.execute(
                "INSERT INTO meta (key, value) VALUES ('ncf_credito_seq', ?1)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![v.to_string()],
            )
            .map_err(|e| format!("Error actualizando ncf_credito_seq: {}", e))?;
        }
        if let Some(v) = consumo_b02 {
            tx.execute(
                "INSERT INTO meta (key, value) VALUES ('ncf_consumo_seq', ?1)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![v.to_string()],
            )
            .map_err(|e| format!("Error actualizando ncf_consumo_seq: {}", e))?;
        }

        let b01: u64 = tx
            .query_row("SELECT value FROM meta WHERE key = 'ncf_credito_seq'", [], |r| r.get::<_, String>(0))
            .optional()
            .ok()
            .flatten()
            .and_then(|s| s.parse::<u64>().ok())
            .filter(|&n| n >= 1)
            .unwrap_or(1);
        let b02: u64 = tx
            .query_row("SELECT value FROM meta WHERE key = 'ncf_consumo_seq'", [], |r| r.get::<_, String>(0))
            .optional()
            .ok()
            .flatten()
            .and_then(|s| s.parse::<u64>().ok())
            .filter(|&n| n >= 1)
            .unwrap_or(1);

        let _ = bump_version_tx(&tx);
        tx.commit()
            .map_err(|e| format!("Error confirmando secuencias NCF: {}", e))?;
        Ok((b01, b02))
    }

    /// Asigna e incrementa atómicamente la secuencia fiscal B01 o B02 dentro de BEGIN IMMEDIATE (ADR-0001).
    pub fn allocate_ncf_sequence(&self, kind: &str) -> Result<(u64, String, u64), String> {
        let (meta_key, prefix) = match kind {
            "B01" => ("ncf_credito_seq", "B01"),
            "B02" => ("ncf_consumo_seq", "B02"),
            other => return Err(format!("Tipo de Comprobante Fiscal inválido: '{}'", other)),
        };

        let mut conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| format!("Error iniciando asignación atómica NCF: {}", e))?;

        let current: u64 = tx
            .query_row("SELECT value FROM meta WHERE key = ?1", params![meta_key], |r| r.get::<_, String>(0))
            .optional()
            .map_err(|e| format!("Error leyendo secuencia NCF: {}", e))?
            .and_then(|s| s.parse::<u64>().ok())
            .filter(|&n| n >= 1)
            .unwrap_or(1);

        let next = current.saturating_add(1);
        tx.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![meta_key, next.to_string()],
        )
        .map_err(|e| format!("Error incrementando secuencia NCF: {}", e))?;

        let ver = bump_version_tx(&tx)?;
        tx.commit()
            .map_err(|e| format!("Error confirmando asignación NCF: {}", e))?;

        let formatted = format!("{}{:08}", prefix, current);
        Ok((current, formatted, ver))
    }

    pub fn checkpoint_wal(&self) {
        if let Ok(conn) = self.conn.lock() {
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn open_temp_store(tag: &str) -> (SqliteStore, PathBuf) {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("schopy_db_test_{}_{}", tag, nonce));
        let store = SqliteStore::open(&dir).expect("open temp SqliteStore");
        (store, dir)
    }

    #[test]
    fn allocate_ncf_increments_atomically_without_duplicates() {
        let (store, dir) = open_temp_store("ncf");
        assert_eq!(store.read_ncf_sequences().unwrap(), (1, 1));

        let (seq1, ncf1, _) = store.allocate_ncf_sequence("B01").unwrap();
        let (seq2, ncf2, _) = store.allocate_ncf_sequence("B01").unwrap();
        let (c1, ncf_c1, _) = store.allocate_ncf_sequence("B02").unwrap();

        assert_eq!((seq1, ncf1.as_str()), (1, "B0100000001"));
        assert_eq!((seq2, ncf2.as_str()), (2, "B0100000002"));
        assert_eq!((c1, ncf_c1.as_str()), (1, "B0200000001"));
        assert_eq!(store.read_ncf_sequences().unwrap(), (3, 2));

        assert_eq!(store.update_ncf_sequences(None, Some(50)).unwrap(), (3, 50));
        let (c2, ncf_c2, _) = store.allocate_ncf_sequence("B02").unwrap();
        assert_eq!((c2, ncf_c2.as_str()), (50, "B0200000050"));

        drop(store);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn inventory_stock_never_goes_negative() {
        let (store, dir) = open_temp_store("stock");
        store
            .upsert_record(
                "inventory",
                &serde_json::json!({ "id": "p1", "name": "Aceite", "stock": -4 }),
            )
            .unwrap();
        let list = store.list_collection("inventory").unwrap();
        assert_eq!(list[0].get("stock").and_then(|v| v.as_f64()), Some(0.0));

        let (after_add, _) = store.adjust_inventory_stock("p1", 2.0).unwrap();
        assert_eq!(after_add, 2.0);

        let (after_oversell, _) = store.adjust_inventory_stock("p1", -5.0).unwrap();
        assert_eq!(after_oversell, 0.0);

        drop(store);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn execute_batch_commits_multi_collection_atomically_and_skips_missing_repairs() {
        let (store, dir) = open_temp_store("batch_ok");
        store
            .upsert_record(
                "inventory",
                &serde_json::json!({ "id": "p1", "name": "Filtro", "stock": 10, "costPrice": 100 }),
            )
            .unwrap();
        store
            .upsert_record(
                "repairs",
                &serde_json::json!({ "id": "rep1", "status": "listo", "paid": false }),
            )
            .unwrap();

        let res = store
            .execute_batch(&BatchRequest {
                preconditions: vec![],
                ops: vec![
                    BatchOp::Upsert {
                        collection: "sales".into(),
                        record: serde_json::json!({ "id": "TRX-1", "docId": "TRX-1", "total": 250, "status": "completed" }),
                        is_partial_update: false,
                        skip_if_missing: false,
                    },
                    BatchOp::AdjustStock { id: "p1".into(), delta: -3.0 },
                    BatchOp::Upsert {
                        collection: "repairs".into(),
                        record: serde_json::json!({ "id": "rep1", "status": "entregado", "paid": true, "saleId": "TRX-1" }),
                        is_partial_update: true,
                        skip_if_missing: true,
                    },
                    // Reparación inexistente con skipIfMissing no crea registro fantasma
                    BatchOp::Upsert {
                        collection: "repairs".into(),
                        record: serde_json::json!({ "id": "rep_ghost", "status": "entregado" }),
                        is_partial_update: true,
                        skip_if_missing: true,
                    },
                ],
            })
            .expect("batch should commit");

        assert_eq!(res.affected_collections, vec!["inventory", "repairs", "sales"]);
        assert_eq!(res.applied.len(), 3);
        assert_eq!(store.list_collection("sales").unwrap().len(), 1);
        assert_eq!(store.list_collection("repairs").unwrap().len(), 1);
        assert_eq!(
            store.list_collection("inventory").unwrap()[0].get("stock").and_then(|v| v.as_f64()),
            Some(7.0)
        );
        assert_eq!(
            store.list_collection("repairs").unwrap()[0].get("status").and_then(|v| v.as_str()),
            Some("entregado")
        );

        drop(store);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn execute_batch_rolls_back_on_precondition_conflict_and_validation_error() {
        let (store, dir) = open_temp_store("batch_rollback");
        store
            .upsert_record(
                "inventory",
                &serde_json::json!({ "id": "p1", "name": "Bujía", "stock": 5 }),
            )
            .unwrap();
        store
            .upsert_record(
                "sales",
                &serde_json::json!({ "id": "TRX-9", "docId": "TRX-9", "status": "returned" }),
            )
            .unwrap();
        let ver_before = store.version();

        // 1. Conflicto anti-doble devolución: cero mutaciones y misma db_version
        let err = store
            .execute_batch(&BatchRequest {
                preconditions: vec![BatchPrecondition::RecordFieldNe {
                    collection: "sales".into(),
                    id: "TRX-9".into(),
                    field: "status".into(),
                    value: serde_json::json!("returned"),
                    code: "CONFLICT_ALREADY_RETURNED".into(),
                    message: Some("Venta ya devuelta".into()),
                }],
                ops: vec![BatchOp::AdjustStock { id: "p1".into(), delta: 5.0 }],
            })
            .unwrap_err();

        match err {
            BatchError::PreconditionFailed { code, .. } => assert_eq!(code, "CONFLICT_ALREADY_RETURNED"),
            other => panic!("expected PreconditionFailed, got {:?}", other),
        }
        assert_eq!(store.version(), ver_before);
        assert_eq!(
            store.list_collection("inventory").unwrap()[0].get("stock").and_then(|v| v.as_f64()),
            Some(5.0)
        );

        // 2. Fallo a mitad del lote revierte el ajuste previo de stock
        let mid_err = store
            .execute_batch(&BatchRequest {
                preconditions: vec![],
                ops: vec![
                    BatchOp::AdjustStock { id: "p1".into(), delta: 4.0 },
                    BatchOp::Upsert {
                        collection: "sales".into(),
                        record: serde_json::json!({ "total": 100 }), // sin ID -> falla
                        is_partial_update: false,
                        skip_if_missing: false,
                    },
                ],
            })
            .unwrap_err();
        assert!(matches!(mid_err, BatchError::Validation { .. }));
        assert_eq!(store.version(), ver_before);
        assert_eq!(
            store.list_collection("inventory").unwrap()[0].get("stock").and_then(|v| v.as_f64()),
            Some(5.0)
        );

        drop(store);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn audit_logs_included_in_collections_and_snapshot() {
        let (store, dir) = open_temp_store("audit");
        store
            .upsert_record(
                "audit_logs",
                &serde_json::json!({
                    "id": "aud-1",
                    "companyId": "c1",
                    "action": "Venta Completada",
                    "timestamp": "2026-12-10T18:00:00.000Z"
                }),
            )
            .unwrap();
        let snap = store.snapshot_all().unwrap();
        assert!(snap.contains_key("audit_logs"));
        assert_eq!(snap["audit_logs"].as_array().unwrap().len(), 1);

        drop(store);
        let _ = fs::remove_dir_all(dir);
    }
}
