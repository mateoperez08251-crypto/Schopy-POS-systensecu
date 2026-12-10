use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub const ALL_COLLECTIONS: [&str; 11] = [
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
];

pub struct SqliteStore {
    conn: Mutex<Connection>,
    db_path: PathBuf,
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
            if st < 0.0 || !st.is_finite() {
                obj.insert("stock".into(), serde_json::json!(0.0));
            }
        }
        if let Some(ms) = obj.get("minStock").and_then(|v| v.as_f64()) {
            if ms < 0.0 || !ms.is_finite() {
                obj.insert("minStock".into(), serde_json::json!(0.0));
            }
        }
    }
    cloned
}

fn bump_version_tx(tx: &rusqlite::Transaction<'_>) -> Result<u64, String> {
    let current: u64 = tx
        .query_row(
            "SELECT value FROM meta WHERE key = 'db_version'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| format!("Error leyendo versión SQLite: {}", e))?
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(1);
    let next = current.saturating_add(1);
    tx.execute(
        "INSERT INTO meta (key, value) VALUES ('db_version', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![next.to_string()],
    )
    .map_err(|e| format!("Error actualizando versión SQLite: {}", e))?;
    Ok(next)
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
                        if let Some(id) = extract_item_id(col, &item) {
                            let cid = extract_company_id(&item);
                            if let Ok(serialized) = serde_json::to_string(&item) {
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
                    if st < 0.0 || !st.is_finite() {
                        if let Some(obj) = val.as_object_mut() {
                            obj.insert("stock".into(), serde_json::json!(0.0));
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

    pub fn upsert_record(&self, collection: &str, incoming: &Value) -> Result<(String, u64), String> {
        let col = sanitize_collection_name(collection);
        let id = extract_item_id(&col, incoming)
            .ok_or_else(|| format!("Registro sin identificador válido en '{}'", col))?;

        let mut conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| format!("Error iniciando transacción SQLite: {}", e))?;

        let existing_raw: Option<String> = tx
            .query_row(
                "SELECT data FROM records WHERE collection = ?1 AND id = ?2",
                params![col, id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| format!("Error leyendo registro existente: {}", e))?;

        let final_val = sanitize_record_value(
            &col,
            &match existing_raw.and_then(|s| serde_json::from_str::<Value>(&s).ok()) {
                Some(mut dest) => {
                    if let (Some(dest_obj), Some(src_obj)) = (dest.as_object_mut(), incoming.as_object())
                    {
                        for (k, v) in src_obj {
                            dest_obj.insert(k.clone(), v.clone());
                        }
                        dest
                    } else {
                        incoming.clone()
                    }
                }
                None => incoming.clone(),
            },
        );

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
        let col = sanitize_collection_name(collection);
        let mut conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| format!("Error iniciando borrado SQLite: {}", e))?;

        tx.execute(
            "DELETE FROM records WHERE collection = ?1 AND id = ?2",
            params![col, id],
        )
        .map_err(|e| format!("Error eliminando registro: {}", e))?;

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

        let existing_raw: Option<String> = tx
            .query_row(
                "SELECT data FROM records WHERE collection = 'inventory' AND id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| format!("Error buscando producto '{}': {}", id, e))?;

        let raw = match existing_raw {
            Some(r) => r,
            None => {
                let ver = bump_version_tx(&tx)?;
                tx.commit().map_err(|e| format!("Error commit: {}", e))?;
                return Ok((0.0, ver));
            }
        };

        let mut item: Value = serde_json::from_str(&raw)
            .map_err(|e| format!("Error parseando producto '{}': {}", id, e))?;

        let curr = item
            .get("stock")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0)
            .max(0.0);
        // Redondeo a 4 decimales y piso estricto en 0: el stock jamás puede quedar negativo (-1, -2, etc.)
        let next_stock = (((curr + delta) * 10000.0).round() / 10000.0).max(0.0);
        if let Some(obj) = item.as_object_mut() {
            obj.insert("stock".into(), serde_json::json!(next_stock));
        }

        let cid = extract_company_id(&item);
        let serialized = serde_json::to_string(&item)
            .map_err(|e| format!("Error serializando stock actualizado: {}", e))?;
        let ts = now_iso_approx();

        tx.execute(
            "UPDATE records SET company_id = ?1, data = ?2, updated_at = ?3
             WHERE collection = 'inventory' AND id = ?4",
            params![cid, serialized, ts, id],
        )
        .map_err(|e| format!("Error actualizando stock SQLite: {}", e))?;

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

    pub fn checkpoint_wal(&self) {
        if let Ok(conn) = self.conn.lock() {
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
    }
}
