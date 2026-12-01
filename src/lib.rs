//! Le cœur du launcher, utilisé à la fois par la ligne de commande (src/main.rs)
//! et par l'interface graphique (app/src-tauri).

pub mod auth;
mod download;
mod fabric;
mod forge;
pub mod instances;
mod launch;
mod content;
mod mods;
pub mod loader;
mod mojang;
mod mrpack;
mod news;
pub mod report;
mod runtime;

use anyhow::{Context, Result};
use download::{Job, download_all, fetch_json_cached};
use loader::Loader;
use mojang::*;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// ID de l'application Azure officielle de Facet, validée pour l'API Minecraft.
/// Ce n'est pas un secret : il identifie l'application auprès de Microsoft, rien de plus.
///
/// Tu fais un fork ou ta propre version de Facet ? Crée ta propre application Azure
/// (voir docs/AZURE.md) et utilise son ID via `MS_CLIENT_ID` ou `client_id.txt`,
/// pour ne pas utiliser celle de Facet.
pub const DEFAULT_CLIENT_ID: &str = "d8afb5cc-24c2-40e4-81da-59284de570fe";

/// L'ID utilisé pour la connexion : variable MS_CLIENT_ID, sinon fichier client_id.txt
/// (à la racine du projet), sinon l'ID officiel de Facet.
fn client_id() -> Result<String> {
    if let Ok(id) = std::env::var("MS_CLIENT_ID") {
        if !id.trim().is_empty() {
            return Ok(id.trim().to_string());
        }
    }
    let file = data_dir().parent().unwrap_or(Path::new(".")).join("client_id.txt");
    if let Ok(id) = std::fs::read_to_string(file) {
        if !id.trim().is_empty() {
            return Ok(id.trim().to_string());
        }
    }
    Ok(DEFAULT_CLIENT_ID.to_string())
}

// ---------- Comptes : un dossier par compte (session + skin en cache), et le compte actif ----------

fn accounts_dir() -> PathBuf {
    data_dir().join("accounts")
}

/// UUID du compte actif (data/accounts/active), après migration de l'ancien data/account.json.
fn active_uuid() -> Option<String> {
    let legacy = data_dir().join("account.json");
    if legacy.exists() {
        if let Some((_, uuid)) = auth::saved_identity(&legacy) {
            let dir = accounts_dir().join(&uuid);
            if std::fs::create_dir_all(&dir).is_ok() && std::fs::rename(&legacy, dir.join("account.json")).is_ok() {
                for f in ["skin.png", "skin.json", "cape.png"] {
                    let _ = std::fs::rename(data_dir().join(f), dir.join(f));
                }
                let _ = std::fs::write(accounts_dir().join("active"), &uuid);
            }
        }
    }
    let uuid = std::fs::read_to_string(accounts_dir().join("active")).ok()?.trim().to_string();
    accounts_dir().join(&uuid).join("account.json").exists().then_some(uuid)
}

/// Dossier du compte actif (pas forcément existant : aucun compte connecté).
fn account_dir() -> PathBuf {
    accounts_dir().join(active_uuid().unwrap_or_else(|| "none".into()))
}

fn account_path() -> PathBuf {
    account_dir().join("account.json")
}

/// Un compte Microsoft enregistré.
#[derive(Serialize)]
pub struct SavedAccount {
    pub name: String,
    pub uuid: String,
    pub active: bool,
}

/// Tous les comptes enregistrés, l'actif en premier puis par pseudo.
pub fn accounts() -> Vec<SavedAccount> {
    let active = active_uuid();
    let mut list: Vec<SavedAccount> = std::fs::read_dir(accounts_dir())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| auth::saved_identity(&e.path().join("account.json")))
        .map(|(name, uuid)| SavedAccount { active: active.as_deref() == Some(uuid.as_str()), name, uuid })
        .collect();
    list.sort_by(|a, b| b.active.cmp(&a.active).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    list
}

/// Change de compte actif.
pub fn switch_account(uuid: &str) -> Result<String> {
    anyhow::ensure!(!uuid.is_empty() && uuid.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'), "invalid account id");
    let path = accounts_dir().join(uuid).join("account.json");
    let (name, _) = auth::saved_identity(&path).context("unknown account")?;
    std::fs::write(accounts_dir().join("active"), uuid)?;
    Ok(name)
}

static DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Choisit le dossier de données (à appeler une fois au démarrage). Par défaut : ./data
pub fn set_data_dir(dir: PathBuf) {
    let _ = DATA_DIR.set(dir);
}

/// Dossier de données du launcher (équivalent du « .minecraft »).
pub fn data_dir() -> PathBuf {
    DATA_DIR.get().cloned().unwrap_or_else(|| PathBuf::from("data"))
}

fn http() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder().user_agent("facet-launcher/0.1").build()?)
}

async fn get_manifest(client: &reqwest::Client) -> Result<Manifest> {
    // Toujours retélécharger le manifeste (nouvelles versions), cache en secours hors connexion.
    let path = data_dir().join("version_manifest_v2.json");
    match client.get(MANIFEST_URL).send().await {
        Ok(resp) => {
            let bytes = resp.error_for_status()?.bytes().await?;
            std::fs::create_dir_all(data_dir())?;
            std::fs::write(&path, &bytes)?;
            Ok(serde_json::from_slice(&bytes)?)
        }
        Err(_) => Ok(serde_json::from_slice(
            &std::fs::read(&path).context("offline and no cached version manifest")?,
        )?),
    }
}

/// Convertit "org.lwjgl:lwjgl:3.3.3:natives-macos" en chemin Maven.
fn maven_path(name: &str) -> String {
    let parts: Vec<&str> = name.split(':').collect();
    let (group, artifact, version) = (parts[0].replace('.', "/"), parts[1], parts[2]);
    let classifier = parts.get(3).map(|c| format!("-{c}")).unwrap_or_default();
    format!("{group}/{artifact}/{version}/{artifact}-{version}{classifier}.jar")
}

/// Télécharge le jar du client et les librairies d'une version (et extrait les natives des
/// anciennes versions). Renvoie le classpath.
async fn install_libraries(
    client: &reqwest::Client,
    version: &VersionJson,
    client_jar: &Path,
    natives_dir: &Path,
) -> Result<Vec<PathBuf>> {
    let root = data_dir();
    let mut jobs = vec![Job {
        url: version.downloads.client.url.clone(),
        path: client_jar.to_path_buf(),
        sha1: version.downloads.client.sha1.clone(),
        size: version.downloads.client.size,
    }];
    let mut classpath = Vec::new();
    for lib in &version.libraries {
        if !rules_allow(lib.rules.as_deref()) {
            continue;
        }
        let Some(artifact) = lib.downloads.as_ref().and_then(|d| d.artifact.as_ref()) else {
            continue;
        };
        let rel = artifact.path.clone().unwrap_or_else(|| maven_path(&lib.name));
        let path = root.join("libraries").join(rel);
        classpath.push(path.clone());
        jobs.push(Job {
            url: artifact.url.clone(),
            path,
            sha1: artifact.sha1.clone(),
            size: artifact.size,
        });
    }
    classpath.push(client_jar.to_path_buf());

    // Natives des anciennes versions (avant 1.19) : des jars à part, à extraire avant le lancement.
    let mut native_jars: Vec<(PathBuf, Vec<String>)> = Vec::new();
    for lib in &version.libraries {
        if !rules_allow(lib.rules.as_deref()) {
            continue;
        }
        let Some(classifier) = lib.natives.as_ref().and_then(|n| n.get(current_os())) else {
            continue;
        };
        let classifier = classifier.replace("${arch}", if cfg!(target_pointer_width = "64") { "64" } else { "32" });
        let Some(artifact) = lib
            .downloads
            .as_ref()
            .and_then(|d| d.classifiers.as_ref())
            .and_then(|c| c.get(&classifier))
        else {
            continue;
        };
        let rel = artifact.path.clone().unwrap_or_else(|| maven_path(&format!("{}:{classifier}", lib.name)));
        let path = root.join("libraries").join(rel);
        if native_jars.iter().any(|(p, _)| p == &path) {
            continue; // certaines versions listent deux fois le même jar
        }
        native_jars.push((path.clone(), lib.extract.as_ref().map(|e| e.exclude.clone()).unwrap_or_default()));
        jobs.push(Job {
            url: artifact.url.clone(),
            path,
            sha1: artifact.sha1.clone(),
            size: artifact.size,
        });
    }
    download_all(client, "Client + libraries", jobs).await?;
    if !native_jars.is_empty() {
        extract_natives(&native_jars, natives_dir)?;
    }
    Ok(classpath)
}

/// Télécharge tout ce qu'il faut pour une version. Renvoie le JSON et le classpath.
async fn install(client: &reqwest::Client, entry: &ManifestEntry, loader: Loader) -> Result<(VersionJson, Vec<PathBuf>)> {
    let root = data_dir();
    let version_dir = root.join("versions").join(&entry.id);

    report::log(format!("Installing {} ({})", entry.id, entry.kind));
    let mut version: VersionJson = fetch_json_cached(
        client,
        &entry.url,
        &version_dir.join(format!("{}.json", entry.id)),
        Some(&entry.sha1),
    )
    .await?;
    match loader {
        Loader::Fabric => version = fabric::apply(client, &root, version, fabric::Flavor::Fabric).await?,
        Loader::Quilt => version = fabric::apply(client, &root, version, fabric::Flavor::Quilt).await?,
        // Forge / NeoForge : leur installateur a besoin de Java, il passe après (voir play)
        Loader::Vanilla | Loader::Forge | Loader::NeoForge => {}
    }

    // 1) Client + librairies (+ natives des anciennes versions)
    let client_jar = version_dir.join(format!("{}.jar", entry.id));
    let classpath = install_libraries(client, &version, &client_jar, &version_dir.join("natives")).await?;

    // 2) Assets (partagés entre toutes les versions, rangés par hash)
    let index_id = version.asset_index.id.clone().unwrap_or(version.assets.clone());
    let index: AssetIndex = fetch_json_cached(
        client,
        &version.asset_index.url,
        &root.join("assets/indexes").join(format!("{index_id}.json")),
        Some(&version.asset_index.sha1),
    )
    .await?;
    let objects = root.join("assets/objects");
    let mut jobs: Vec<Job> = index
        .objects
        .values()
        .map(|o| {
            let prefix = &o.hash[..2];
            Job {
                url: format!("{RESOURCES_URL}/{prefix}/{}", o.hash),
                path: objects.join(prefix).join(&o.hash),
                sha1: o.hash.clone(),
                size: Some(o.size),
            }
        })
        .collect();
    jobs.sort_by(|a, b| a.path.cmp(&b.path));
    jobs.dedup_by(|a, b| a.path == b.path); // plusieurs assets peuvent partager le même fichier
    download_all(client, "Assets", jobs).await?;

    Ok((version, classpath))
}

/// LegacyFix (BetaCraft, GPL-3.0) : un « Java agent » qui corrige les très vieilles versions.
/// On s'en sert pour son correctif `deawt` : avant 13w16a, le jeu dessine dans une applet AWT,
/// que les Mac Apple Silicon affichent avec le rouge et le bleu échangés.
/// https://github.com/betacraftuk/legacyfix
const LEGACYFIX_VERSION: &str = "26.11.2";
const LEGACYFIX_SHA1: &str = "9697c267a6fd900d73e6017cfc920b52681b55a2";
const LEGACYFIX_SIZE: u64 = 1084666;
/// Sortie de 13w16a, le premier snapshot sans applet.
const APPLET_UNTIL: &str = "2013-04-18";

fn needs_legacyfix(version: &VersionJson) -> bool {
    cfg!(all(target_os = "macos", target_arch = "aarch64"))
        && version.release_time.as_deref().is_some_and(|t| t < APPLET_UNTIL)
}

async fn legacyfix(client: &reqwest::Client) -> Result<PathBuf> {
    let v = LEGACYFIX_VERSION;
    let path = data_dir().join(format!("libraries/uk/betacraft/legacyfix/{v}/legacyfix-{v}.jar"));
    download_all(
        client,
        "LegacyFix",
        vec![Job {
            url: format!("https://github.com/betacraftuk/legacyfix/releases/download/{v}/legacyfix-{v}.jar"),
            path: path.clone(),
            sha1: LEGACYFIX_SHA1.into(),
            size: Some(LEGACYFIX_SIZE),
        }],
    )
    .await?;
    Ok(std::fs::canonicalize(path)?)
}

/** Extrait les .dylib / .dll / .so des jars de natives (sauf les dossiers exclus, souvent META-INF/). */
fn extract_natives(jars: &[(PathBuf, Vec<String>)], dir: &Path) -> Result<()> {
    std::fs::create_dir_all(dir)?;
    for (jar, exclude) in jars {
        let file = std::fs::File::open(jar).with_context(|| format!("cannot open {}", jar.display()))?;
        let mut archive = zip::ZipArchive::new(file).with_context(|| format!("bad natives jar {}", jar.display()))?;
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i)?;
            if entry.is_dir() || exclude.iter().any(|e| entry.name().is_ok_and(|n| n.starts_with(e.as_str()))) {
                continue;
            }
            let Some(rel) = entry.enclosed_name() else { continue };
            let out = dir.join(rel);
            if out.metadata().map(|m| m.len() == entry.size()).unwrap_or(false) {
                continue;
            }
            if let Some(parent) = out.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::io::copy(&mut entry, &mut std::fs::File::create(&out)?)?;
        }
    }
    Ok(())
}

/// Les très vieilles versions lisent leurs sons et textures à un endroit précis :
/// `<jeu>/resources/` (jusqu'à 1.5.2) ou `assets/virtual/legacy/` (1.6 à 1.7.2).
/// On y place les fichiers (liens physiques, sinon copies). Renvoie le dossier `${game_assets}`.
fn place_legacy_assets(root: &Path, version: &VersionJson, game_dir: &Path) -> Result<PathBuf> {
    let index_id = version.asset_index.id.clone().unwrap_or(version.assets.clone());
    let index: AssetIndex =
        serde_json::from_slice(&std::fs::read(root.join("assets/indexes").join(format!("{index_id}.json")))?)?;
    let target = if index.map_to_resources {
        game_dir.join("resources")
    } else if index.is_virtual {
        root.join("assets/virtual").join(&index_id)
    } else {
        return Ok(std::fs::canonicalize(root.join("assets"))?);
    };
    let mut placed = 0;
    for (name, o) in &index.objects {
        if name.split(['/', '\\']).any(|part| part == "..") {
            continue;
        }
        let dest = target.join(name);
        if dest.metadata().map(|m| m.len() == o.size).unwrap_or(false) {
            continue;
        }
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let src = root.join("assets/objects").join(&o.hash[..2]).join(&o.hash);
        let _ = std::fs::remove_file(&dest);
        if std::fs::hard_link(&src, &dest).is_err() {
            std::fs::copy(&src, &dest)?;
        }
        placed += 1;
    }
    if placed > 0 {
        report::log(format!("Assets: {placed} files placed for {index_id}"));
    }
    std::fs::create_dir_all(&target)?;
    Ok(std::fs::canonicalize(target)?)
}

// ---------- API publique (CLI et interface) ----------

#[derive(Serialize)]
pub struct VersionInfo {
    pub id: String,
    pub kind: String,
}

#[derive(Serialize)]
pub struct VersionList {
    pub latest_release: String,
    pub latest_snapshot: String,
    pub versions: Vec<VersionInfo>,
}

pub async fn versions() -> Result<VersionList> {
    let m = get_manifest(&http()?).await?;
    Ok(VersionList {
        latest_release: m.latest.release,
        latest_snapshot: m.latest.snapshot,
        versions: m
            .versions
            .into_iter()
            .map(|v| VersionInfo { id: v.id, kind: v.kind })
            .collect(),
    })
}

pub async fn login() -> Result<String> {
    // on ne connaît l'UUID qu'après la connexion : fichier temporaire, puis dossier du compte
    std::fs::create_dir_all(accounts_dir())?;
    let tmp = accounts_dir().join("new-account.json");
    let account = auth::login(&http()?, &client_id()?, &tmp).await?;
    let dir = accounts_dir().join(&account.uuid);
    std::fs::create_dir_all(&dir)?;
    std::fs::rename(&tmp, dir.join("account.json"))?;
    std::fs::write(accounts_dir().join("active"), &account.uuid)?;
    Ok(account.name)
}

/// Déconnecte le compte actif ; le suivant de la liste devient actif s'il y en a un.
pub fn logout() {
    if let Some(uuid) = active_uuid() {
        let _ = std::fs::remove_dir_all(accounts_dir().join(&uuid));
    }
    match accounts().first() {
        Some(next) => drop(std::fs::write(accounts_dir().join("active"), &next.uuid)),
        None => drop(std::fs::remove_file(accounts_dir().join("active"))),
    }
}

/// Le skin du joueur connecté (image PNG 64×64), pour l'aperçu 3D de l'accueil.
#[derive(Serialize)]
pub struct Skin {
    pub png: Vec<u8>,
    pub slim: bool,
    /// Cape Minecraft active (image PNG), si le joueur en a une
    pub cape: Option<Vec<u8>>,
    /// La session Microsoft n'est plus valable (skin venant du cache) : il faut se reconnecter.
    pub session_expired: bool,
}

/// Skin du compte Microsoft enregistré. `None` sans compte (l'interface met alors le skin de Facet).
/// Gardé dans data/skin.png pour s'afficher aussi hors connexion.
pub async fn skin() -> Result<Option<Skin>> {
    if saved_account().is_none() {
        return Ok(None);
    }
    let (png_path, meta_path, cape_path) =
        (account_dir().join("skin.png"), account_dir().join("skin.json"), account_dir().join("cape.png"));
    let fresh = async {
        let client = http()?;
        let Some(account) = auth::current(&client, &client_id()?, &account_path()).await? else {
            return Ok(None);
        };
        let Some((url, slim, cape_url)) = auth::active_skin(&client, &account.access_token).await? else {
            return Ok(None);
        };
        let png = client.get(&url).send().await?.error_for_status()?.bytes().await?.to_vec();
        let cape = match cape_url {
            Some(u) => Some(client.get(&u).send().await?.error_for_status()?.bytes().await?.to_vec()),
            None => None,
        };
        Ok::<_, anyhow::Error>(Some(Skin { png, slim, cape, session_expired: false }))
    }
    .await;
    match fresh {
        Ok(Some(skin)) => {
            let _ = std::fs::write(&png_path, &skin.png);
            let _ = std::fs::write(&meta_path, serde_json::json!({ "slim": skin.slim }).to_string());
            match &skin.cape {
                Some(cape) => drop(std::fs::write(&cape_path, cape)),
                None => drop(std::fs::remove_file(&cape_path)),
            }
            Ok(Some(skin))
        }
        Ok(None) => Ok(None),
        // hors connexion : le dernier skin connu
        Err(e) => match std::fs::read(&png_path) {
            Ok(png) => {
                let meta: serde_json::Value =
                    serde_json::from_slice(&std::fs::read(&meta_path).unwrap_or_default()).unwrap_or_default();
                Ok(Some(Skin {
                    png,
                    slim: meta["slim"].as_bool().unwrap_or(false),
                    cape: std::fs::read(&cape_path).ok(),
                    session_expired: format!("{e:#}").contains(auth::SESSION_EXPIRED),
                }))
            }
            Err(_) => Err(e),
        },
    }
}

/// Jeton Minecraft du compte actif (rafraîchi si besoin), pour les appels au profil.
async fn active_token(client: &reqwest::Client) -> Result<String> {
    let account = auth::current(client, &client_id()?, &account_path()).await?.context("no account signed in")?;
    Ok(account.access_token)
}

/// Capes du compte actif.
pub async fn capes() -> Result<Vec<auth::Cape>> {
    let client = http()?;
    auth::capes(&client, &active_token(&client).await?).await
}

/// Porte une cape (None : aucune).
pub async fn set_cape(id: Option<String>) -> Result<()> {
    let client = http()?;
    auth::set_cape(&client, &active_token(&client).await?, id.as_deref()).await
}

/// Change le skin du compte actif (None : skin par défaut).
pub async fn set_skin(png: Option<Vec<u8>>, slim: bool) -> Result<()> {
    let client = http()?;
    let token = active_token(&client).await?;
    match png {
        Some(png) => auth::upload_skin(&client, &token, png, slim).await,
        None => auth::reset_skin(&client, &token).await,
    }
}

/// Pseudo du compte Microsoft enregistré, s'il y en a un.
pub fn saved_account() -> Option<String> {
    auth::saved_name(&account_path())
}

pub use content::{InstalledFile, Kind, Screenshot, World};
pub use mods::{ModFilters, ModInfo, PERF_PACK, ProjectPage, SearchResult};
pub use news::NewsItem;

/// Dernières notes de version de Minecraft Java Edition (cache hors connexion).
pub async fn news(limit: usize) -> Result<Vec<NewsItem>> {
    news::list(&http()?, limit).await
}

/// Contenu complet d'une note de version (HTML de Mojang, à nettoyer avant affichage).
pub async fn news_body(content_path: &str) -> Result<String> {
    news::body(&http()?, content_path).await
}

// ---------- Contenu d'une instance (mods sur le disque, packs, shaders, mondes, captures) ----------

/// Fichiers d'un dossier de l'instance (mods, resourcepacks, shaderpacks), reconnus sur Modrinth.
pub async fn instance_files(instance: &str, kind: Kind, game: &str) -> Result<Vec<InstalledFile>> {
    content::scan(&http()?, instance, kind, game).await
}
pub fn set_file_enabled(instance: &str, kind: Kind, file: &str, enabled: bool) -> Result<()> {
    content::set_enabled(instance, kind, file, enabled)
}
pub fn trash_file(instance: &str, kind: Kind, file: &str) -> Result<()> {
    content::trash_file(instance, kind, file)
}
pub async fn update_file(instance: &str, kind: Kind, file: &str, game: &str) -> Result<String> {
    content::update_file(&http()?, instance, kind, file, game).await
}
/// Télécharge tout de suite les mods de la liste (dernières versions) sans lancer le jeu.
pub async fn update_mods(instance: &str, game: &str, wanted: &[String]) -> Result<()> {
    let mods_dir = instances::dir(instance)?.join("mods");
    let loader = Loader::parse(&instances::get(instance)?.loader)?;
    mods::install(&http()?, &mods_dir, game, loader, wanted).await
}
pub async fn install_pack(instance: &str, kind: Kind, slug: &str, game: &str) -> Result<String> {
    content::install_pack(&http()?, instance, kind, slug, game).await
}
pub fn worlds(instance: &str) -> Result<Vec<World>> {
    content::worlds(instance)
}
pub fn backup_world(instance: &str, folder: &str) -> Result<PathBuf> {
    content::backup_world(instance, folder)
}
pub fn screenshots(instance: &str) -> Result<Vec<Screenshot>> {
    content::screenshots(instance)
}
pub fn trash_screenshot(instance: &str, file: &str) -> Result<()> {
    content::trash_screenshot(instance, file)
}

/// Arrête le jeu lancé par Facet. Renvoie false s'il ne tournait pas.
pub fn stop_game() -> bool {
    launch::stop()
}

/// Recherche de mods pour une version du jeu et un loader.
pub async fn search_mods(
    query: &str,
    game: &str,
    kind: Kind,
    loader: &str,
    filters: &ModFilters,
    sort: &str,
    offset: u32,
) -> Result<SearchResult> {
    mods::search(&http()?, query, game, kind, Loader::parse(loader)?, filters, sort, offset).await
}

/// Page de détail d'un mod, d'un pack de ressources ou d'un shader.
pub async fn project_page(slug: &str, game: &str, kind: Kind, loader: &str) -> Result<ProjectPage> {
    mods::project(&http()?, slug, game, kind, Loader::parse(loader)?).await
}

/// Infos (titre, icône…) d'une liste de mods.
/// Crée une instance à partir d'un modpack Modrinth (.mrpack).
pub async fn import_mrpack(path: &Path) -> Result<Instance> {
    mrpack::import(&http()?, path).await
}

/// Exporte une instance en modpack Modrinth (.mrpack).
pub async fn export_mrpack(id: &str, out: &Path) -> Result<()> {
    mrpack::export(&http()?, id, out).await
}

/// Mods de la liste sans version pour ce loader et `game`.
pub async fn unavailable_mods(slugs: &[String], game: &str, loader: &str) -> Result<Vec<String>> {
    mods::unavailable(&http()?, slugs, game, Loader::parse(loader)?).await
}

pub async fn mod_details(slugs: &[String]) -> Result<Vec<ModInfo>> {
    mods::details(&http()?, slugs).await
}

#[derive(Deserialize, Clone)]
pub struct PlayOptions {
    /// None = dernière release
    pub version: Option<String>,
    /// Ancienne option : Fabric (remplacée par `loader`)
    #[serde(default)]
    pub fabric: bool,
    /// "vanilla", "fabric", "quilt", "forge" ou "neoforge" (sinon : `fabric`)
    #[serde(default)]
    pub loader: Option<String>,
    /// Mods Modrinth à installer (si Fabric). None = pack de performance
    pub mods: Option<Vec<String>>,
    pub ram_mb: u32,
    /// Dossier d'un monde (saves/…) à ouvrir directement (Minecraft 1.20 et plus)
    #[serde(default)]
    pub quick_play: Option<String>,
    /// Some(pseudo) = mode hors-ligne, None = compte Microsoft
    pub offline_name: Option<String>,
    /// Instance à lancer (son dossier de jeu). None = ancien dossier « version-loader ».
    #[serde(default)]
    pub instance: Option<String>,
}

pub use instances::Instance;

pub fn list_instances() -> Result<Vec<Instance>> {
    instances::list()
}

pub fn save_instance(inst: Instance) -> Result<Instance> {
    instances::save(inst)
}

/// Déplace l'instance dans data/trash/ et renvoie où elle est partie.
pub fn delete_instance(id: &str) -> Result<PathBuf> {
    instances::delete(id)
}

/// Prépare tout (téléchargements, Fabric, mods, Java) puis lance le jeu et attend sa fermeture.
pub async fn play(opts: PlayOptions) -> Result<()> {
    let client = http()?;
    let account = match &opts.offline_name {
        Some(name) => auth::Account::offline(name),
        None if !account_path().exists() => {
            anyhow::bail!("no account signed in: sign in first (or use offline mode)")
        }
        None => auth::current(&client, &client_id()?, &account_path())
            .await?
            .context("no account signed in")?,
    };
    report::log(format!(
        "Account: {} ({})",
        account.name,
        if opts.offline_name.is_some() { "offline" } else { "Microsoft" }
    ));

    let manifest = get_manifest(&client).await?;
    let id = opts.version.clone().unwrap_or(manifest.latest.release.clone());
    let entry = manifest
        .versions
        .iter()
        .find(|v| v.id == id)
        .with_context(|| format!("unknown version: {id}"))?;

    let loader = match &opts.loader {
        Some(l) => Loader::parse(l)?,
        None if opts.fabric => Loader::Fabric,
        None => Loader::Vanilla,
    };
    let start = std::time::Instant::now();
    let (version, classpath) = install(&client, entry, loader).await?;

    // Chaque instance a son propre dossier (mondes, réglages, mods).
    let game_dir = match &opts.instance {
        Some(id) => instances::dir(id)?,
        None => {
            data_dir().join("instances").join(format!("{}-{}", version.id, loader.id()))
        }
    };
    std::fs::create_dir_all(&game_dir)?;
    let game_assets = place_legacy_assets(&data_dir(), &version, &game_dir)?;
    if loader.has_mods() {
        let wanted = opts.mods.clone().unwrap_or_else(|| {
            if loader.uses_perf_pack() { mods::PERF_PACK.iter().map(|s| s.to_string()).collect() } else { vec![] }
        });
        mods::install(&client, &game_dir.join("mods"), &entry.id, loader, &wanted).await?;
    }
    // réglages avancés de l'instance (Java, arguments, fenêtre)
    let inst = opts.instance.as_deref().and_then(|id| instances::get(id).ok());
    let custom_java = inst.as_ref().and_then(|i| i.java_path.clone()).map(PathBuf::from);
    let java = match std::env::var("JAVA") {
        Ok(j) => PathBuf::from(j),
        Err(_) if custom_java.is_some() => {
            let path = custom_java.unwrap();
            anyhow::ensure!(path.is_file(), "Java not found: {} (check the instance settings)", path.display());
            report::log(format!("Custom Java: {}", path.display()));
            path
        }
        Err(_) => {
            let component = version
                .java_version
                .as_ref()
                .and_then(|j| j.component.clone())
                .unwrap_or("java-runtime-delta".into());
            runtime::ensure(&client, &data_dir(), &component).await?
        }
    };
    // Forge / NeoForge : leur installateur tourne avec ce Java, puis on refait le classpath
    let (version, classpath) = if matches!(loader, Loader::Forge | Loader::NeoForge) {
        let root = data_dir();
        let version = forge::apply(&client, &root, &java, version, loader).await?;
        let vanilla_dir = root.join("versions").join(&entry.id);
        let classpath =
            install_libraries(&client, &version, &vanilla_dir.join(format!("{}.jar", entry.id)), &vanilla_dir.join("natives")).await?;
        (version, classpath)
    } else {
        (version, classpath)
    };
    let mut jvm_extra = Vec::new();
    if needs_legacyfix(&version) {
        let agent = legacyfix(&client).await?;
        report::log(format!("LegacyFix {LEGACYFIX_VERSION}: fixes colors of pre-1.6 versions on Apple Silicon"));
        jvm_extra.push(format!("-javaagent:{}", agent.display()));
    }
    report::log(format!("Ready in {:.1}s, launching…", start.elapsed().as_secs_f32()));
    report::started();
    let ram = opts.ram_mb;
    let mut extra: Vec<String> = match &opts.quick_play {
        Some(world) if !world.is_empty() && !world.contains(['/', '\\']) => {
            vec!["--quickPlaySingleplayer".into(), world.clone()]
        }
        _ => vec![],
    };
    if let Some(inst) = &inst {
        jvm_extra.extend(inst.jvm_args.split_whitespace().map(String::from));
        if let (Some(w), Some(h)) = (inst.width, inst.height) {
            extra.extend(["--width".into(), w.to_string(), "--height".into(), h.to_string()]);
        }
        if inst.fullscreen {
            extra.push("--fullscreen".into());
        }
    }
    let played = std::time::Instant::now();
    // Le jeu tourne longtemps : on attend sa fermeture hors du thread async.
    let result = tokio::task::spawn_blocking(move || {
        launch::run(&data_dir(), &game_dir, &game_assets, &java, &version, &classpath, &account, ram, &jvm_extra, &extra)
    })
    .await?;
    if let Some(id) = &opts.instance {
        if let Err(e) = instances::record_play(id, played.elapsed().as_secs()) {
            report::log(format!("playtime not saved: {e:#}"));
        }
    }
    result
}
