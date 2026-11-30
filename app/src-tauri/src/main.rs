//! Facet, l'application graphique : une fenêtre Tauri qui appelle le cœur du launcher.
//! Les fonctions marquées #[tauri::command] sont appelables depuis le JavaScript de ui/.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use launcher::PlayOptions;
use std::path::PathBuf;
use tauri::{Emitter, Manager};

/// Les erreurs Rust deviennent du texte pour l'interface.
fn err(e: anyhow::Error) -> String {
    format!("{e:#}")
}

#[tauri::command]
async fn versions() -> Result<launcher::VersionList, String> {
    launcher::versions().await.map_err(err)
}

#[tauri::command]
fn account() -> Option<String> {
    launcher::saved_account()
}

#[tauri::command]
async fn login() -> Result<String, String> {
    launcher::login().await.map_err(err)
}

#[tauri::command]
fn logout() {
    launcher::logout()
}

#[tauri::command]
async fn skin() -> Result<Option<launcher::Skin>, String> {
    launcher::skin().await.map_err(err)
}

#[tauri::command]
async fn play(opts: PlayOptions) -> Result<(), String> {
    launcher::play(opts).await.map_err(err)
}

#[tauri::command]
async fn search_mods(
    query: String,
    game: String,
    category: Option<String>,
    sort: String,
    offset: u32,
) -> Result<launcher::SearchResult, String> {
    launcher::search_mods(&query, &game, category.as_deref(), &sort, offset)
        .await
        .map_err(err)
}

#[tauri::command]
async fn mod_details(slugs: Vec<String>) -> Result<Vec<launcher::ModInfo>, String> {
    launcher::mod_details(&slugs).await.map_err(err)
}

#[tauri::command]
fn list_instances() -> Result<Vec<launcher::Instance>, String> {
    launcher::list_instances().map_err(err)
}

#[tauri::command]
fn save_instance(instance: launcher::Instance) -> Result<launcher::Instance, String> {
    launcher::save_instance(instance).map_err(err)
}

#[tauri::command]
fn delete_instance(id: String) -> Result<String, String> {
    launcher::delete_instance(&id).map(|p| p.display().to_string()).map_err(err)
}

/// Mémoire totale de la machine en Mo, pour borner le curseur de RAM.
#[tauri::command]
fn system_ram_mb() -> u64 {
    #[cfg(target_os = "macos")]
    if let Ok(out) = std::process::Command::new("sysctl").args(["-n", "hw.memsize"]).output() {
        if let Ok(bytes) = String::from_utf8_lossy(&out.stdout).trim().parse::<u64>() {
            return bytes / 1024 / 1024;
        }
    }
    8192
}

#[tauri::command]
async fn news() -> Result<Vec<launcher::NewsItem>, String> {
    launcher::news(24).await.map_err(err)
}

#[tauri::command]
async fn news_body(content_path: String) -> Result<String, String> {
    launcher::news_body(&content_path).await.map_err(err)
}

/// Ouvre un lien https dans le navigateur (« Lire sur minecraft.net »…).
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") || url.chars().any(|c| c.is_whitespace() || c == '"') {
        return Err("link refused".into());
    }
    let opener = if cfg!(target_os = "macos") {
        "open"
    } else if cfg!(windows) {
        "explorer"
    } else {
        "xdg-open"
    };
    std::process::Command::new(opener).arg(&url).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// Ouvre le dossier d'une instance (mondes, mods…) dans le Finder / l'explorateur.
#[tauri::command]
fn open_folder(sub: String) -> Result<(), String> {
    let dir = launcher::data_dir().join(sub);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let opener = if cfg!(target_os = "macos") {
        "open"
    } else if cfg!(windows) {
        "explorer"
    } else {
        "xdg-open"
    };
    std::process::Command::new(opener).arg(&dir).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            // En développement, on réutilise le dossier data/ du projet (déjà téléchargé).
            // Dans l'app finale, les données vont dans le dossier d'application du système.
            let data: PathBuf = if cfg!(debug_assertions) {
                PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../data")
            } else {
                app.path().app_data_dir()?
            };
            std::fs::create_dir_all(&data)?;
            launcher::set_data_dir(data.canonicalize()?);

            // Chaque message du launcher part vers la fenêtre sous forme d'événement « launcher ».
            let handle = app.handle().clone();
            launcher::report::set_reporter(move |event| {
                let _ = handle.emit("launcher", event);
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            versions,
            account,
            login,
            logout,
            play,
            skin,
            system_ram_mb,
            search_mods,
            mod_details,
            list_instances,
            save_instance,
            delete_instance,
            open_folder,
            news,
            news_body,
            open_url
        ])
        .run(tauri::generate_context!())
        .expect("failed to start the app");
}
