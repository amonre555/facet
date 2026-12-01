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
fn accounts() -> Vec<launcher::SavedAccount> {
    launcher::accounts()
}

#[tauri::command]
fn switch_account(uuid: String) -> Result<String, String> {
    launcher::switch_account(&uuid).map_err(err)
}

#[tauri::command]
async fn login() -> Result<String, String> {
    launcher::login().await.map_err(err)
}

#[tauri::command]
fn logout() {
    launcher::logout()
}

/// Choisit un .mrpack (fenêtre du système) et en fait une instance. None : annulé.
#[tauri::command]
async fn import_mrpack(app: tauri::AppHandle) -> Result<Option<launcher::Instance>, String> {
    use tauri_plugin_dialog::DialogExt;
    let Some(file) = app.dialog().file().add_filter("Modrinth modpack", &["mrpack"]).blocking_pick_file() else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    launcher::import_mrpack(&path).await.map(Some).map_err(err)
}

/// Exporte une instance en .mrpack, à l'endroit choisi. None : annulé, sinon le chemin.
#[tauri::command]
async fn export_mrpack(app: tauri::AppHandle, id: String, name: String) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let file_name: String = name.chars().filter(|c| !"/\\:*?\"<>|".contains(*c)).collect();
    let Some(file) = app
        .dialog()
        .file()
        .add_filter("Modrinth modpack", &["mrpack"])
        .set_file_name(format!("{file_name}.mrpack"))
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    launcher::export_mrpack(&id, &path).await.map_err(err)?;
    Ok(Some(path.display().to_string()))
}

#[tauri::command]
async fn capes() -> Result<Vec<launcher::auth::Cape>, String> {
    launcher::capes().await.map_err(err)
}

#[tauri::command]
async fn set_cape(id: Option<String>) -> Result<(), String> {
    launcher::set_cape(id).await.map_err(err)
}

#[tauri::command]
async fn set_skin(png: Option<Vec<u8>>, slim: bool) -> Result<(), String> {
    launcher::set_skin(png, slim).await.map_err(err)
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
async fn project_page(slug: String, game: String, kind: Option<launcher::Kind>, loader: Option<String>) -> Result<launcher::ProjectPage, String> {
    let loader = loader.unwrap_or_else(|| "fabric".into());
    launcher::project_page(&slug, &game, kind.unwrap_or(launcher::Kind::Mod), &loader).await.map_err(err)
}

#[tauri::command]
async fn instance_files(instance: String, kind: launcher::Kind, game: String) -> Result<Vec<launcher::InstalledFile>, String> {
    launcher::instance_files(&instance, kind, &game).await.map_err(err)
}

#[tauri::command]
fn set_file_enabled(instance: String, kind: launcher::Kind, file: String, enabled: bool) -> Result<(), String> {
    launcher::set_file_enabled(&instance, kind, &file, enabled).map_err(err)
}

#[tauri::command]
fn trash_file(instance: String, kind: launcher::Kind, file: String) -> Result<(), String> {
    launcher::trash_file(&instance, kind, &file).map_err(err)
}

#[tauri::command]
async fn update_file(instance: String, kind: launcher::Kind, file: String, game: String) -> Result<String, String> {
    launcher::update_file(&instance, kind, &file, &game).await.map_err(err)
}

#[tauri::command]
async fn update_mods(instance: String, game: String, mods: Vec<String>) -> Result<(), String> {
    launcher::update_mods(&instance, &game, &mods).await.map_err(err)
}

#[tauri::command]
async fn install_pack(instance: String, kind: launcher::Kind, slug: String, game: String) -> Result<String, String> {
    launcher::install_pack(&instance, kind, &slug, &game).await.map_err(err)
}

#[tauri::command]
fn worlds(instance: String) -> Result<Vec<launcher::World>, String> {
    launcher::worlds(&instance).map_err(err)
}

#[tauri::command]
async fn backup_world(instance: String, folder: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || launcher::backup_world(&instance, &folder))
        .await
        .map_err(|e| e.to_string())?
        .map(|p| p.display().to_string())
        .map_err(err)
}

#[tauri::command]
fn screenshots(instance: String) -> Result<Vec<launcher::Screenshot>, String> {
    launcher::screenshots(&instance).map_err(err)
}

#[tauri::command]
fn trash_screenshot(instance: String, file: String) -> Result<(), String> {
    launcher::trash_screenshot(&instance, &file).map_err(err)
}

/// Ouvre une capture d'écran dans le visualiseur du système.
#[tauri::command]
fn open_screenshot(instance: String, file: String) -> Result<(), String> {
    if file.contains(['/', '\\']) || file.starts_with('.') || instance.contains(['/', '\\', '.']) {
        return Err("invalid file".into());
    }
    let path = launcher::data_dir().join("instances").join(&instance).join("screenshots").join(&file);
    let opener = if cfg!(target_os = "macos") {
        "open"
    } else if cfg!(windows) {
        "explorer"
    } else {
        "xdg-open"
    };
    std::process::Command::new(opener).arg(&path).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn stop_game() -> bool {
    launcher::stop_game()
}

#[tauri::command]
async fn search_mods(
    query: String,
    game: String,
    kind: Option<launcher::Kind>,
    loader: Option<String>,
    filters: launcher::ModFilters,
    sort: String,
    offset: u32,
) -> Result<launcher::SearchResult, String> {
    let loader = loader.unwrap_or_else(|| "fabric".into());
    launcher::search_mods(&query, &game, kind.unwrap_or(launcher::Kind::Mod), &loader, &filters, &sort, offset)
        .await
        .map_err(err)
}

#[tauri::command]
async fn unavailable_mods(slugs: Vec<String>, game: String, loader: Option<String>) -> Result<Vec<String>, String> {
    let loader = loader.unwrap_or_else(|| "fabric".into());
    launcher::unavailable_mods(&slugs, &game, &loader).await.map_err(err)
}

#[tauri::command]
async fn mod_details(slugs: Vec<String>) -> Result<Vec<launcher::ModInfo>, String> {
    launcher::mod_details(&slugs).await.map_err(err)
}

/// Le pack de performance proposé par défaut aux nouvelles instances Fabric.
#[tauri::command]
fn perf_pack() -> Vec<String> {
    launcher::PERF_PACK.iter().map(|s| s.to_string()).collect()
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
    // mémoire physique totale, sur macOS, Windows et Linux ; 8 Go si on ne sait pas la lire
    let Ok(mut sys) = sysinfo::System::new() else { return 8192 };
    sys.refresh_memory();
    match sys.total_memory() / 1024 / 1024 {
        0 => 8192,
        mb => mb,
    }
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
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // En développement, on réutilise le dossier data/ du projet (déjà téléchargé).
            // Dans l'app finale, les données vont dans le dossier d'application du système.
            let data: PathBuf = if cfg!(debug_assertions) {
                PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../data")
            } else {
                app.path().app_data_dir()?
            };
            std::fs::create_dir_all(&data)?;
            let data = data.canonicalize()?;
            // les captures d'écran s'affichent directement depuis le disque (protocole asset), seulement depuis ce dossier
            let _ = app.asset_protocol_scope().allow_directory(data.join("instances"), true);
            launcher::set_data_dir(data);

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
            perf_pack,
            stop_game,
            instance_files,
            project_page,
            set_file_enabled,
            trash_file,
            update_file,
            update_mods,
            install_pack,
            worlds,
            backup_world,
            screenshots,
            trash_screenshot,
            open_screenshot,
            search_mods,
            mod_details,
            accounts,
            switch_account,
            capes,
            set_cape,
            import_mrpack,
            export_mrpack,
            set_skin,
            unavailable_mods,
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
