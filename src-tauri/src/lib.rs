//! Núcleo do Pomodoro.
//!
//! Responsabilidades do lado Rust:
//! - Banco SQLite local (arquivo na pasta de dados do app, 100% offline)
//! - Agendador de fim de ciclo: o WebView2 desacelera timers quando a janela
//!   está minimizada; aqui uma thread nativa dorme até o horário exato e
//!   avisa a interface, então o alarme toca na hora certa.
//! - Importação de sons personalizados (cópia para a pasta do app)

mod db;
mod export;
mod music;

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::Value;
use tauri::{Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Shortcut, ShortcutState};

pub struct AppState {
    pub db: Mutex<rusqlite::Connection>,
}

// ---------------------------------------------------------------- banco

#[tauri::command(async)]
fn db_execute(state: State<AppState>, sql: String, params: Vec<Value>) -> Result<Value, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    db::execute(&conn, &sql, &params)
}

#[tauri::command(async)]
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

// ---------------------------------------------------------------- música

fn allow_folder(app: &tauri::AppHandle, path: &str) {
    // Libera o protocolo de arquivos locais só para as pastas que você escolheu
    let _ = app.asset_protocol_scope().allow_directory(path, true);
}

async fn run_blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|_| "falha interna".to_string())?
}

/// Só uma leitura de pastas por vez (adicionar pasta + atualização da abertura
/// não disputam o disco nem o banco).
static SCAN_LOCK: Mutex<()> = Mutex::new(());

#[tauri::command]
async fn add_music_folder(app: tauri::AppHandle, path: String) -> Result<i64, String> {
    let id = {
        let state = app.state::<AppState>();
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO music_folders(path, added_at) VALUES (?, ?)",
            rusqlite::params![path, now_ms()],
        )
        .map_err(|_| "Essa pasta já está na biblioteca".to_string())?;
        conn.last_insert_rowid()
    };
    allow_folder(&app, &path);
    // A leitura roda em segundo plano: a tela continua livre e vai mostrando
    // o progresso. No fim chega o evento "scan-done".
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = SCAN_LOCK.lock();
        let result = music::scan_folder(&handle, id, &path);
        let _ = handle.emit(
            "scan-done",
            match result {
                Ok(r) => serde_json::json!({ "folderId": id, "result": r }),
                Err(e) => serde_json::json!({ "folderId": id, "error": e }),
            },
        );
    });
    Ok(id)
}

#[tauri::command]
async fn rescan_folders(app: tauri::AppHandle) -> Result<Value, String> {
    run_blocking(move || {
        let _guard = SCAN_LOCK.lock();
        let folders: Vec<(i64, String)> = {
            let state = app.state::<AppState>();
            let conn = state.db.lock().map_err(|e| e.to_string())?;
            let mut stmt = conn.prepare("SELECT id, path FROM music_folders").map_err(|e| e.to_string())?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(|e| e.to_string())?;
            rows.flatten().collect()
        };
        let (mut updated, mut removed) = (0, 0);
        for (id, path) in folders {
            // Pasta desconectada (pendrive, HD externo): não apaga nada
            if !std::path::Path::new(&path).is_dir() {
                continue;
            }
            let r = music::scan_folder(&app, id, &path)?;
            updated += r.updated;
            removed += r.removed;
        }
        Ok(serde_json::json!({ "updated": updated, "removed": removed }))
    })
    .await
}

#[tauri::command(async)]
fn remove_music_folder(state: State<AppState>, id: i64) -> Result<(), String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM music_folders WHERE id = ?", [id]).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn get_cover(app: tauri::AppHandle, track_id: i64) -> Result<Option<String>, String> {
    run_blocking(move || {
        let path: Option<String> = {
            let state = app.state::<AppState>();
            let conn = state.db.lock().map_err(|e| e.to_string())?;
            conn.query_row("SELECT path FROM tracks WHERE id = ? AND has_cover = 1", [track_id], |r| r.get(0))
                .ok()
        };
        match path {
            Some(p) => music::cover_path(&app, track_id, &p),
            None => Ok(None),
        }
    })
    .await
    .or(Ok(None)) // capa é enfeite: qualquer falha vira "sem capa"
}

#[tauri::command(async)]
fn save_queue(state: State<AppState>, name: String, queue: music::QueueState) -> Result<(), String> {
    let mut conn = state.db.lock().map_err(|e| e.to_string())?;
    music::save_queue(&mut conn, &name, &queue).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn load_queue(state: State<AppState>, name: String) -> Result<music::QueueState, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    music::load_queue(&conn, &name).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------- teclas de mídia

const MEDIA_KEYS: [Code; 3] = [Code::MediaPlayPause, Code::MediaTrackNext, Code::MediaTrackPrevious];

/// Liga/desliga as teclas de mídia do teclado (funcionam com o app minimizado).
/// Enquanto ligadas, outros players (Spotify etc.) não recebem essas teclas.
///
/// Cada tecla é registrada separadamente: se outro programa já estiver usando
/// uma delas, as outras continuam funcionando. Devolve as que ficaram de fora.
#[tauri::command]
fn set_media_keys(app: tauri::AppHandle, enabled: bool) -> Vec<String> {
    let gs = app.global_shortcut();
    let mut busy = Vec::new();
    for code in MEDIA_KEYS {
        let sc = Shortcut::new(None, code);
        if enabled {
            if !gs.is_registered(sc) && gs.register(sc).is_err() {
                busy.push(
                    match code {
                        Code::MediaPlayPause => "playpause",
                        Code::MediaTrackNext => "next",
                        _ => "prev",
                    }
                    .to_string(),
                );
            }
        } else if gs.is_registered(sc) {
            let _ = gs.unregister(sc);
        }
    }
    busy
}

// ---------------------------------------------------------------- janela mini

#[derive(serde::Deserialize)]
struct MiniGeom {
    x: Option<f64>,
    y: Option<f64>,
    w: Option<f64>,
    h: Option<f64>,
}

/// A posição salva ainda cabe em algum monitor? (monitor desconectado,
/// resolução trocada…). Se não, a janela volta ao canto padrão.
fn position_visible(app: &tauri::AppHandle, x: f64, y: f64) -> bool {
    app.available_monitors()
        .map(|ms| {
            ms.iter().any(|m| {
                let s = m.scale_factor();
                let (px, py) = (m.position().x as f64 / s, m.position().y as f64 / s);
                let (w, h) = (m.size().width as f64 / s, m.size().height as f64 / s);
                x >= px - 50.0 && x < px + w - 60.0 && y >= py - 10.0 && y < py + h - 40.0
            })
        })
        .unwrap_or(false)
}

/// Abre a janela mini: sem bordas, sempre por cima das outras.
/// Ela não guarda estado nenhum: só mostra o que a janela principal manda
/// e devolve os cliques. Assim as duas nunca discordam.
// `async`: no Windows, criar uma janela a partir de um comando que roda na
// thread principal trava o WebView2 (a mini só aparecia ao fechar o app).
#[tauri::command]
async fn open_mini(app: tauri::AppHandle, geom: MiniGeom, minimize_main: bool) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("mini") {
        let _ = win.show();
        let _ = win.set_focus();
    } else {
        let (w, h) = (geom.w.unwrap_or(340.0).max(240.0), geom.h.unwrap_or(116.0).max(84.0));
        let mut b = WebviewWindowBuilder::new(&app, "mini", WebviewUrl::App("mini.html".into()))
            .title("Pomodoro — mini")
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(true)
            .inner_size(w, h)
            .min_inner_size(240.0, 84.0)
            .theme(*THEME.lock().unwrap_or_else(|e| e.into_inner()));
        match (geom.x, geom.y) {
            (Some(x), Some(y)) if position_visible(&app, x, y) => b = b.position(x, y),
            _ => {
                // canto inferior direito do monitor principal, acima da barra de tarefas
                if let Ok(Some(m)) = app.primary_monitor() {
                    let s = m.scale_factor();
                    let mw = m.size().width as f64 / s;
                    let mh = m.size().height as f64 / s;
                    b = b.position(mw - w - 24.0, mh - h - 72.0);
                }
            }
        }
        let win = b.build().map_err(|e| e.to_string())?;
        let handle = app.clone();
        let w2 = win.clone();
        win.on_window_event(move |e| match e {
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                let s = w2.scale_factor().unwrap_or(1.0);
                if let (Ok(p), Ok(sz)) = (w2.outer_position(), w2.inner_size()) {
                    let _ = handle.emit_to(
                        "main",
                        "mini-geometry",
                        serde_json::json!({
                            "x": p.x as f64 / s, "y": p.y as f64 / s,
                            "w": sz.width as f64 / s, "h": sz.height as f64 / s
                        }),
                    );
                }
            }
            WindowEvent::Destroyed => {
                let _ = handle.emit_to("main", "mini-closed", ());
            }
            _ => {}
        });
    }
    if minimize_main {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.minimize();
        }
    }
    Ok(())
}

#[tauri::command]
fn close_mini(app: tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("mini") {
        let _ = win.close();
    }
}

/// Traz a janela principal de volta (botão "expandir" da mini).
#[tauri::command]
fn show_main(app: tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
}

// ---------------------------------------------------------------- aparência

static THEME: Mutex<Option<tauri::Theme>> = Mutex::new(None);

/// Claro, escuro ou seguir o Windows (None). Muda também a barra de título.
#[tauri::command]
fn set_theme(app: tauri::AppHandle, theme: String) {
    let t = match theme.as_str() {
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        _ => None,
    };
    *THEME.lock().unwrap_or_else(|e| e.into_inner()) = t;
    for (_, w) in app.webview_windows() {
        let _ = w.set_theme(t);
    }
}

// ---------------------------------------------------------------- relatórios

#[tauri::command(async)]
fn export_xlsx(path: String, sheets: Vec<export::Sheet>) -> Result<(), String> {
    export::write_xlsx(&path, &sheets)
}

#[tauri::command]
async fn export_pdf(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let win = app.get_webview_window("main").ok_or("janela principal não encontrada")?;
    run_blocking(move || export::print_to_pdf(&win, path)).await
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

// ---------------------------------------------------------------- app

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Uma instância só: abrir o app de novo traz a janela que já está aberta.
        // Duas cópias abertas brigariam pelas teclas de mídia e pelo banco.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.unminimize();
                let _ = main.show();
                let _ = main.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    let key = match shortcut.key {
                        Code::MediaPlayPause => "playpause",
                        Code::MediaTrackNext => "next",
                        Code::MediaTrackPrevious => "prev",
                        _ => return,
                    };
                    let _ = app.emit("media-key", key);
                })
                .build(),
        )
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let conn = db::open(&data_dir.join("pomodoro.db"))
                .map_err(|e| Box::<dyn std::error::Error>::from(e))?;
            // Libera de novo as pastas de música já cadastradas
            let folders: Vec<String> = {
                let mut stmt = conn.prepare("SELECT path FROM music_folders")?;
                let rows = stmt.query_map([], |r| r.get(0))?;
                rows.flatten().collect()
            };
            for f in folders {
                allow_folder(app.handle(), &f);
            }
            app.manage(AppState { db: Mutex::new(conn) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            db_execute,
            db_select,
            schedule_timer,
            import_sound,
            delete_custom_sound,
            add_music_folder,
            rescan_folders,
            remove_music_folder,
            get_cover,
            save_queue,
            load_queue,
            set_media_keys,
            open_mini,
            close_mini,
            show_main,
            set_theme,
            export_xlsx,
            export_pdf
        ])
        // Fechar a janela principal encerra o programa (a mini junto)
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { .. } = event {
                    if let Some(mini) = window.app_handle().get_webview_window("mini") {
                        let _ = mini.destroy();
                    }
                }
                if let WindowEvent::Destroyed = event {
                    window.app_handle().exit(0);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("erro ao iniciar o Pomodoro");
}
