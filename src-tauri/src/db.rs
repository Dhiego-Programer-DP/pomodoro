//! Banco SQLite local. O esquema já nasce completo (incluindo música e
//! relatórios) para que as próximas fases encaixem sem reescrever nada.

use std::path::Path;

use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{params_from_iter, Connection};
use serde_json::{Map, Number, Value};

/// Cada item é uma migração. Nunca altere uma já publicada: adicione outra.
const MIGRATIONS: &[&str] = &[
    // v1 — esquema completo
    r#"
    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );

    CREATE TABLE tasks (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        title             TEXT    NOT NULL,
        estimate          INTEGER NOT NULL DEFAULT 1,
        done_pomodoros    INTEGER NOT NULL DEFAULT 0,
        completed         INTEGER NOT NULL DEFAULT 0,
        sort              INTEGER NOT NULL DEFAULT 0,
        created_at        INTEGER NOT NULL,
        completed_at      INTEGER
    );

    -- Uma linha por ciclo (foco ou pausa). É a base dos relatórios.
    CREATE TABLE sessions (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        mode          TEXT    NOT NULL,          -- focus | short | long
        started_at    INTEGER NOT NULL,          -- epoch ms
        ended_at      INTEGER NOT NULL,
        planned_sec   INTEGER NOT NULL,
        actual_sec    INTEGER NOT NULL,          -- tempo realmente corrido
        completed     INTEGER NOT NULL,          -- 1 = chegou ao fim
        task_id       INTEGER REFERENCES tasks(id) ON DELETE SET NULL
    );
    CREATE INDEX idx_sessions_started ON sessions(started_at);

    CREATE TABLE custom_sounds (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        path       TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );

    -- Fase 2: música
    CREATE TABLE music_folders (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        path      TEXT NOT NULL UNIQUE,
        added_at  INTEGER NOT NULL
    );

    CREATE TABLE tracks (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        folder_id  INTEGER NOT NULL REFERENCES music_folders(id) ON DELETE CASCADE,
        path       TEXT    NOT NULL UNIQUE,
        title      TEXT,
        artist     TEXT,
        album      TEXT,
        duration   REAL,
        mtime      INTEGER,
        has_cover  INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX idx_tracks_folder ON tracks(folder_id);

    -- Duas filas independentes: 'focus' e 'break'
    CREATE TABLE queues (
        name            TEXT PRIMARY KEY,
        current_index   INTEGER NOT NULL DEFAULT 0,
        position_sec    REAL    NOT NULL DEFAULT 0,
        shuffle         INTEGER NOT NULL DEFAULT 0,
        repeat          TEXT    NOT NULL DEFAULT 'all',  -- off | all | one
        original_order  TEXT                             -- JSON, para desligar o aleatório
    );
    INSERT INTO queues(name) VALUES ('focus'), ('break');

    CREATE TABLE queue_items (
        queue_name  TEXT    NOT NULL REFERENCES queues(name) ON DELETE CASCADE,
        position    INTEGER NOT NULL,
        track_id    INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        PRIMARY KEY (queue_name, position)
    );
    "#,
    // v2 — título da tarefa guardado na própria sessão
    r#"
    ALTER TABLE sessions ADD COLUMN task_title TEXT;
    UPDATE sessions SET task_title = (SELECT title FROM tasks WHERE tasks.id = sessions.task_id)
     WHERE task_id IS NOT NULL;
    "#,
];

pub fn open(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;")
        .map_err(|e| e.to_string())?;
    migrate(&conn)?;
    Ok(conn)
}

fn migrate(conn: &Connection) -> Result<(), String> {
    let current: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(current as usize) {
        let version = i + 1;
        conn.execute_batch(&format!(
            "BEGIN; {sql} PRAGMA user_version = {version}; COMMIT;"
        ))
        .map_err(|e| format!("Migração v{version} falhou: {e}"))?;
    }
    Ok(())
}

fn to_sql(v: &Value) -> SqlValue {
    match v {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(*b as i64),
        Value::Number(n) => match n.as_i64() {
            Some(i) => SqlValue::Integer(i),
            None => SqlValue::Real(n.as_f64().unwrap_or(0.0)),
        },
        Value::String(s) => SqlValue::Text(s.clone()),
        other => SqlValue::Text(other.to_string()),
    }
}

fn to_json(v: ValueRef) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => Value::Number(i.into()),
        ValueRef::Real(f) => Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null),
        ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(_) => Value::Null,
    }
}

pub fn execute(conn: &Connection, sql: &str, params: &[Value]) -> Result<Value, String> {
    let affected = conn
        .execute(sql, params_from_iter(params.iter().map(to_sql)))
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "rowsAffected": affected,
        "lastInsertId": conn.last_insert_rowid()
    }))
}

pub fn select(conn: &Connection, sql: &str, params: &[Value]) -> Result<Vec<Value>, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut rows = stmt
        .query(params_from_iter(params.iter().map(to_sql)))
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let mut obj = Map::new();
        for (i, name) in names.iter().enumerate() {
            obj.insert(name.clone(), to_json(row.get_ref(i).map_err(|e| e.to_string())?));
        }
        out.push(Value::Object(obj));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_and_queries() {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap(); // idempotente
        execute(&conn, "INSERT INTO tasks(title, estimate, created_at) VALUES (?, ?, ?)",
            &[Value::from("Teste"), Value::from(3), Value::from(1)]).unwrap();
        let rows = select(&conn, "SELECT title, estimate FROM tasks", &[]).unwrap();
        assert_eq!(rows[0]["title"], "Teste");
        assert_eq!(rows[0]["estimate"], 3);
        let q = select(&conn, "SELECT COUNT(*) AS n FROM queues", &[]).unwrap();
        assert_eq!(q[0]["n"], 2);
    }
}
