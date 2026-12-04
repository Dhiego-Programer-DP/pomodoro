//! Biblioteca de música: varredura de pastas, metadados, capas e fila.
//!
//! A varredura é incremental: só relê arquivos novos ou cuja data de
//! modificação mudou. Com milhares de músicas, a segunda abertura é rápida.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use lofty::prelude::*;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{Emitter, Manager};

use crate::AppState;

pub const AUDIO_EXTS: &[&str] = &["mp3", "m4a", "aac", "flac", "wav", "ogg", "oga", "opus", "wma"];

pub struct TrackMeta {
    pub path: String,
    pub mtime: i64,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration: f64,
    pub has_cover: bool,
}

/// Percorre a pasta (e subpastas) e devolve (caminho, data de modificação)
/// de cada arquivo de áudio.
pub fn walk_audio(root: &Path) -> Vec<(PathBuf, i64)> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(ft) = entry.file_type() else { continue };
            if ft.is_dir() {
                stack.push(path);
            } else if ft.is_file() && is_audio(&path) {
                let mtime = entry
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0);
                out.push((path, mtime));
            }
        }
    }
    out
}

fn is_audio(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| AUDIO_EXTS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// Lê título, artista, álbum, duração e se há capa. Se as tags estiverem
/// ausentes ou o arquivo for estranho, usa o nome do arquivo como título.
pub fn read_meta(path: &Path, mtime: i64) -> TrackMeta {
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let mut meta = TrackMeta {
        path: path.to_string_lossy().to_string(),
        mtime,
        title: stem,
        artist: None,
        album: None,
        duration: 0.0,
        has_cover: false,
    };
    if let Ok(file) = lofty::read_from_path(path) {
        meta.duration = file.properties().duration().as_secs_f64();
        if let Some(tag) = file.primary_tag().or_else(|| file.first_tag()) {
            if let Some(t) = tag.title().filter(|t| !t.trim().is_empty()) {
                meta.title = t.trim().to_string();
            }
            meta.artist = tag.artist().map(|a| a.trim().to_string()).filter(|a| !a.is_empty());
            meta.album = tag.album().map(|a| a.trim().to_string()).filter(|a| !a.is_empty());
            meta.has_cover = !tag.pictures().is_empty();
        }
    }
    meta
}

#[derive(Serialize, Clone)]
pub struct ScanResult {
    pub total: usize,
    pub updated: usize,
    pub removed: usize,
}

/// Varre uma pasta já cadastrada e sincroniza a tabela `tracks`.
///
/// - O banco fica travado só por instantes (lotes de 200 músicas), nunca
///   durante a leitura dos arquivos: a tela continua respondendo.
/// - O progresso é avisado SEMPRE com o banco já liberado.
/// - Músicas guardadas só na nuvem (OneDrive) não são baixadas para ler as
///   tags: entram com o nome do arquivo e o resto é lido quando tocar.
pub fn scan_folder(app: &tauri::AppHandle, folder_id: i64, root: &str) -> Result<ScanResult, String> {
    let state = app.state::<AppState>();
    let progress = |done: usize, total: usize| {
        let _ = app.emit("scan-progress", json!({ "folderId": folder_id, "done": done, "total": total }));
    };

    let existing: HashMap<String, i64> = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT path, mtime FROM tracks WHERE folder_id = ?")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([folder_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?.unwrap_or(-1))))
            .map_err(|e| e.to_string())?;
        rows.flatten().collect()
    }; // banco liberado aqui

    progress(0, 0); // "procurando arquivos…"
    let files = walk_audio(Path::new(root));
    let total = files.len();
    let seen: HashSet<String> = files.iter().map(|(p, _)| p.to_string_lossy().to_string()).collect();

    let to_read: Vec<&(PathBuf, i64)> = files
        .iter()
        .filter(|(p, m)| existing.get(&*p.to_string_lossy()) != Some(m))
        .collect();
    let n = to_read.len();
    progress(0, n);

    const BATCH: usize = 200;
    let mut done = 0;
    for chunk in to_read.chunks(BATCH) {
        let metas: Vec<TrackMeta> = chunk
            .iter()
            .map(|(path, mtime)| {
                if is_cloud_only(path) { meta_from_name(path) } else { read_meta(path, *mtime) }
            })
            .collect();
        {
            let mut conn = state.db.lock().map_err(|e| e.to_string())?;
            write_scan(&mut conn, folder_id, &metas, &[]).map_err(|e| e.to_string())?;
        } // banco liberado antes de avisar a tela
        done += metas.len();
        progress(done, n);
    }

    let removed: Vec<&String> = existing.keys().filter(|p| !seen.contains(*p)).collect();
    if !removed.is_empty() {
        let mut conn = state.db.lock().map_err(|e| e.to_string())?;
        write_scan(&mut conn, folder_id, &[], &removed).map_err(|e| e.to_string())?;
    }

    Ok(ScanResult { total, updated: n, removed: removed.len() })
}

/// Arquivo do OneDrive (ou similar) que existe só na nuvem?
#[cfg(windows)]
fn is_cloud_only(path: &Path) -> bool {
    use std::os::windows::fs::MetadataExt;
    const OFFLINE: u32 = 0x1000;
    const RECALL_ON_OPEN: u32 = 0x40000;
    const RECALL_ON_DATA_ACCESS: u32 = 0x400000;
    std::fs::metadata(path)
        .map(|m| m.file_attributes() & (OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS) != 0)
        .unwrap_or(false)
}

#[cfg(not(windows))]
fn is_cloud_only(_path: &Path) -> bool {
    false
}

/// Dados mínimos sem abrir o arquivo (título = nome do arquivo).
fn meta_from_name(path: &Path) -> TrackMeta {
    TrackMeta {
        path: path.to_string_lossy().to_string(),
        // mtime -1 nunca bate com o real: na próxima atualização, se o arquivo
        // já tiver sido baixado, as tags são lidas
        mtime: -1,
        title: path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(),
        artist: None,
        album: None,
        duration: 0.0,
        has_cover: false,
    }
}

pub fn write_scan(conn: &mut Connection, folder_id: i64, metas: &[TrackMeta], removed: &[&String]) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    {
        let mut up = tx.prepare(
            "INSERT INTO tracks(folder_id, path, title, artist, album, duration, mtime, has_cover)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(path) DO UPDATE SET folder_id = ?1, title = ?3, artist = ?4, album = ?5,
                 duration = ?6, mtime = ?7, has_cover = ?8",
        )?;
        for m in metas {
            up.execute(params![folder_id, m.path, m.title, m.artist, m.album, m.duration, m.mtime, m.has_cover as i64])?;
        }
        let mut del = tx.prepare("DELETE FROM tracks WHERE path = ?")?;
        for p in removed {
            del.execute([p])?;
        }
    }
    tx.commit()
}

/// Extrai a capa para um arquivo em cache (pasta do app) e devolve o caminho.
/// Fica em disco, não na memória: só a capa visível é carregada.
pub fn cover_path(app: &tauri::AppHandle, track_id: i64, track_path: &str) -> Result<Option<String>, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("covers");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    for ext in ["jpg", "png", "img"] {
        let p = dir.join(format!("{track_id}.{ext}"));
        if p.exists() {
            return Ok(Some(p.to_string_lossy().to_string()));
        }
    }
    let Ok(file) = lofty::read_from_path(track_path) else { return Ok(None) };
    let Some(tag) = file.primary_tag().or_else(|| file.first_tag()) else { return Ok(None) };
    let Some(pic) = tag.pictures().first() else { return Ok(None) };
    let ext = match pic.mime_type().map(|m| m.as_str()) {
        Some("image/png") => "png",
        Some("image/jpeg") | Some("image/jpg") => "jpg",
        _ => "img",
    };
    let p = dir.join(format!("{track_id}.{ext}"));
    std::fs::write(&p, pic.data()).map_err(|e| e.to_string())?;
    Ok(Some(p.to_string_lossy().to_string()))
}

// ------------------------------------------------------------------ fila

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueState {
    pub track_ids: Vec<i64>,
    pub current_index: i64,
    pub position_sec: f64,
    pub shuffle: bool,
    pub repeat: String,
    /// Ordem original (posições na fila atual) para desligar o aleatório.
    pub original_order: Option<Vec<i64>>,
}

pub fn save_queue(conn: &mut Connection, name: &str, q: &QueueState) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM queue_items WHERE queue_name = ?", [name])?;
    {
        let mut ins = tx.prepare("INSERT INTO queue_items(queue_name, position, track_id) VALUES (?, ?, ?)")?;
        for (i, id) in q.track_ids.iter().enumerate() {
            ins.execute(params![name, i as i64, id])?;
        }
    }
    let original = q.original_order.as_ref().map(|o| serde_json::to_string(o).unwrap_or_default());
    tx.execute(
        "UPDATE queues SET current_index = ?, position_sec = ?, shuffle = ?, repeat = ?, original_order = ? WHERE name = ?",
        params![q.current_index, q.position_sec, q.shuffle as i64, q.repeat, original, name],
    )?;
    tx.commit()
}

pub fn load_queue(conn: &Connection, name: &str) -> rusqlite::Result<QueueState> {
    let mut stmt = conn.prepare(
        "SELECT qi.track_id FROM queue_items qi JOIN tracks t ON t.id = qi.track_id
          WHERE qi.queue_name = ? ORDER BY qi.position",
    )?;
    let track_ids: Vec<i64> = stmt.query_map([name], |r| r.get(0))?.flatten().collect();
    let (current_index, position_sec, shuffle, repeat, original): (i64, f64, i64, String, Option<String>) = conn.query_row(
        "SELECT current_index, position_sec, shuffle, repeat, original_order FROM queues WHERE name = ?",
        [name],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )?;
    let original_order = original.and_then(|s| serde_json::from_str::<Vec<i64>>(&s).ok());
    Ok(QueueState { track_ids, current_index, position_sec, shuffle: shuffle != 0, repeat, original_order })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_wav(path: &Path, secs: u32) {
        let sr = 8000u32;
        let n = sr * secs;
        let mut b = Vec::new();
        b.extend_from_slice(b"RIFF");
        b.extend_from_slice(&(36 + n * 2).to_le_bytes());
        b.extend_from_slice(b"WAVEfmt ");
        b.extend_from_slice(&16u32.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes());
        b.extend_from_slice(&sr.to_le_bytes());
        b.extend_from_slice(&(sr * 2).to_le_bytes());
        b.extend_from_slice(&2u16.to_le_bytes());
        b.extend_from_slice(&16u16.to_le_bytes());
        b.extend_from_slice(b"data");
        b.extend_from_slice(&(n * 2).to_le_bytes());
        b.resize(b.len() + (n * 2) as usize, 0);
        std::fs::write(path, b).unwrap();
    }

    #[test]
    fn scan_and_queue_roundtrip() {
        let dir = std::env::temp_dir().join(format!("pomo_test_{}", std::process::id()));
        let sub = dir.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        write_wav(&dir.join("Primeira.wav"), 2);
        write_wav(&sub.join("Segunda.wav"), 3);
        std::fs::write(dir.join("capa.txt"), "não é áudio").unwrap();

        let files = walk_audio(&dir);
        assert_eq!(files.len(), 2);
        let metas: Vec<TrackMeta> = files.iter().map(|(p, m)| read_meta(p, *m)).collect();
        let seg = metas.iter().find(|m| m.title == "Segunda").unwrap();
        assert!((seg.duration - 3.0).abs() < 0.1, "duração {}", seg.duration);

        let mut conn = crate::db::open(&dir.join("t.db")).unwrap();
        conn.execute("INSERT INTO music_folders(path, added_at) VALUES (?, 0)", [dir.to_string_lossy()]).unwrap();
        write_scan(&mut conn, 1, &metas, &[]).unwrap();
        write_scan(&mut conn, 1, &metas, &[]).unwrap(); // reescanear não duplica
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 2);

        let q = QueueState {
            track_ids: vec![2, 1, 2],
            current_index: 1,
            position_sec: 12.5,
            shuffle: true,
            repeat: "one".into(),
            original_order: Some(vec![1, 0, 2]),
        };
        save_queue(&mut conn, "focus", &q).unwrap();
        let back = load_queue(&conn, "focus").unwrap();
        assert_eq!(back.track_ids, vec![2, 1, 2]);
        assert_eq!(back.repeat, "one");
        assert_eq!(back.original_order, Some(vec![1, 0, 2]));

        // música apagada some da fila sozinha (cascade)
        let removed = metas[0].path.clone();
        write_scan(&mut conn, 1, &[], &[&removed]).unwrap();
        assert_eq!(load_queue(&conn, "focus").unwrap().track_ids.len() < 3, true);

        std::fs::remove_dir_all(&dir).ok();
    }
}
