//! Núcleo do Pomodoro.
//!
//! Responsabilidades do lado Rust:
//! - Banco SQLite local (arquivo na pasta de dados do app, 100% offline)
//! - Agendador de fim de ciclo: o WebView2 desacelera timers quando a janela
//!   está minimizada; aqui uma thread nativa dorme até o horário exato e
//!   avisa a interface, então o alarme toca na hora certa.
//! - Importação de sons personalizados (cópia para a pasta do app)

mod db;

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::Value;
use tauri::{Emitter, Manager, State};

pub struct AppState {
    pub db: Mutex<rusqlite::Connection>,
}

// ---------------------------------------------------------------- banco

#[tauri::command]
fn db_execute(state: State<AppState>, sql: String, params: Vec<Value>) -> Result<Value, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    db::execute(&conn, &sql, &params)
}

#[tauri::command]
fn db_select(state: State<AppState>, sql: String, params: Vec<Value>) -> Result<Vec<Value>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    db::select(&conn, &sql, &params)
}

// ---------------------------------------------------------------- agendador

/// Dorme até `ms` milissegundos e emite "timer-due" com o id do ciclo.
/// A interface ignora ids antigos (ciclo pausado/reiniciado), então não é
/// preciso cancelar threads: uma thread obsoleta só acorda e é ignorada.
#[tauri::command]
fn schedule_timer(app: tauri::AppHandle, id: u64, ms: u64) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(ms));
        let _ = app.emit("timer-due", id);
    });
}

// ---------------------------------------------------------------- sons

fn sounds_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("sounds");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Copia o arquivo escolhido para a pasta do app. Se o original for
/// apagado ou movido depois, o alarme continua funcionando.
#[tauri::command]
fn import_sound(app: tauri::AppHandle, src: String) -> Result<String, String> {
    let src = PathBuf::from(&src);
    let name = src
        .file_name()
        .ok_or("Arquivo inválido")?
        .to_string_lossy()
        .to_string();
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dest = sounds_dir(&app)?.join(format!("{stamp}_{name}"));
    std::fs::copy(&src, &dest).map_err(|e| format!("Não foi possível copiar o som: {e}"))?;
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
fn delete_custom_sound(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let dir = sounds_dir(&app)?;
    let target = PathBuf::from(&path);
    // Segurança: só apaga arquivos dentro da pasta de sons do próprio app
    let canon_dir = dir.canonicalize().map_err(|e| e.to_string())?;
    match target.canonicalize() {
        Ok(canon) if canon.starts_with(&canon_dir) => {
            std::fs::remove_file(canon).map_err(|e| e.to_string())
        }
        Ok(_) => Err("Caminho fora da pasta de sons".into()),
        Err(_) => Ok(()), // já não existe
    }
}

// ---------------------------------------------------------------- app

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let conn = db::open(&data_dir.join("pomodoro.db"))
                .map_err(|e| Box::<dyn std::error::Error>::from(e))?;
            app.manage(AppState { db: Mutex::new(conn) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            db_execute,
            db_select,
            schedule_timer,
            import_sound,
            delete_custom_sound
        ])
        .run(tauri::generate_context!())
        .expect("erro ao iniciar o Pomodoro");
}
