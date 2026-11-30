//! Le cœur du launcher, utilisé à la fois par la ligne de commande (src/main.rs)
//! et par l'interface graphique (app/src-tauri).

pub mod auth;
mod download;
mod fabric;
pub mod instances;
mod launch;
mod mods;
mod mojang;
mod news;
pub mod report;
mod runtime;

use anyhow::{Context, Result};
use download::{Job, download_all, fetch_json_cached};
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

fn account_path() -> PathBuf {
    data_dir().join("account.json")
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

/// Télécharge tout ce qu'il faut pour une version. Renvoie le JSON et le classpath.
async fn install(client: &reqwest::Client, entry: &ManifestEntry, with_fabric: bool) -> Result<(VersionJson, Vec<PathBuf>)> {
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
    if with_fabric {
        version = fabric::apply(client, &root, version).await?;
    }

    // 1) Client + librairies
    let client_jar = version_dir.join(format!("{}.jar", version.id));
    let mut jobs = vec![Job {
        url: version.downloads.client.url.clone(),
        path: client_jar.clone(),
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
    classpath.push(client_jar);
    download_all(client, "Client + libraries", jobs).await?;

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
    let account = auth::login(&http()?, &client_id()?, &account_path()).await?;
    Ok(account.name)
}

pub fn logout() {
    let _ = std::fs::remove_file(account_path());
    let _ = std::fs::remove_file(data_dir().join("skin.png"));
    let _ = std::fs::remove_file(data_dir().join("skin.json"));
}

/// Le skin du joueur connecté (image PNG 64×64), pour l'aperçu 3D de l'accueil.
#[derive(Serialize)]
pub struct Skin {
    pub png: Vec<u8>,
    pub slim: bool,
}

/// Skin du compte Microsoft enregistré. `None` sans compte (l'interface met alors le skin de Facet).
/// Gardé dans data/skin.png pour s'afficher aussi hors connexion.
pub async fn skin() -> Result<Option<Skin>> {
    if saved_account().is_none() {
        return Ok(None);
    }
    let (png_path, meta_path) = (data_dir().join("skin.png"), data_dir().join("skin.json"));
    let fresh = async {
        let client = http()?;
        let Some(account) = auth::current(&client, &client_id()?, &account_path()).await? else {
            return Ok(None);
        };
        let Some((url, slim)) = auth::active_skin(&client, &account.access_token).await? else {
            return Ok(None);
        };
        let png = client.get(&url).send().await?.error_for_status()?.bytes().await?.to_vec();
        Ok::<_, anyhow::Error>(Some(Skin { png, slim }))
    }
    .await;
    match fresh {
        Ok(Some(skin)) => {
            let _ = std::fs::write(&png_path, &skin.png);
            let _ = std::fs::write(&meta_path, serde_json::json!({ "slim": skin.slim }).to_string());
            Ok(Some(skin))
        }
        Ok(None) => Ok(None),
        // hors connexion : le dernier skin connu
        Err(e) => match std::fs::read(&png_path) {
            Ok(png) => {
                let meta: serde_json::Value =
                    serde_json::from_slice(&std::fs::read(&meta_path).unwrap_or_default()).unwrap_or_default();
                Ok(Some(Skin { png, slim: meta["slim"].as_bool().unwrap_or(false) }))
            }
            Err(_) => Err(e),
        },
    }
}

/// Pseudo du compte Microsoft enregistré, s'il y en a un.
pub fn saved_account() -> Option<String> {
    auth::saved_name(&account_path())
}

pub use mods::{ModInfo, SearchResult};
pub use news::NewsItem;

/// Dernières notes de version de Minecraft Java Edition (cache hors connexion).
pub async fn news(limit: usize) -> Result<Vec<NewsItem>> {
    news::list(&http()?, limit).await
}

/// Contenu complet d'une note de version (HTML de Mojang, à nettoyer avant affichage).
pub async fn news_body(content_path: &str) -> Result<String> {
    news::body(&http()?, content_path).await
}

/// Recherche de mods Fabric pour une version du jeu.
pub async fn search_mods(
    query: &str,
    game: &str,
    category: Option<&str>,
    sort: &str,
    offset: u32,
) -> Result<SearchResult> {
    mods::search(&http()?, query, game, category, sort, offset).await
}

/// Infos (titre, icône…) d'une liste de mods.
pub async fn mod_details(slugs: &[String]) -> Result<Vec<ModInfo>> {
    mods::details(&http()?, slugs).await
}

#[derive(Deserialize, Clone)]
pub struct PlayOptions {
    /// None = dernière release
    pub version: Option<String>,
    pub fabric: bool,
    /// Mods Modrinth à installer (si Fabric). None = aucun
    pub mods: Option<Vec<String>>,
    pub ram_mb: u32,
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

    let start = std::time::Instant::now();
    let (version, classpath) = install(&client, entry, opts.fabric).await?;

    // Chaque instance a son propre dossier (mondes, réglages, mods).
    let game_dir = match &opts.instance {
        Some(id) => instances::dir(id)?,
        None => {
            let loader = if opts.fabric { "fabric" } else { "vanilla" };
            data_dir().join("instances").join(format!("{}-{loader}", version.id))
        }
    };
    if opts.fabric {
        // seulement les mods choisis : aucun mod n'est ajouté d'office
        let wanted = opts.mods.clone().unwrap_or_default();
        mods::install(&client, &game_dir.join("mods"), &version.id, &wanted).await?;
    }
    let java = match std::env::var("JAVA") {
        Ok(j) => PathBuf::from(j),
        Err(_) => {
            let component = version
                .java_version
                .as_ref()
                .and_then(|j| j.component.clone())
                .unwrap_or("java-runtime-delta".into());
            runtime::ensure(&client, &data_dir(), &component).await?
        }
    };
    report::log(format!("Ready in {:.1}s, launching…", start.elapsed().as_secs_f32()));
    report::started();
    let ram = opts.ram_mb;
    let played = std::time::Instant::now();
    // Le jeu tourne longtemps : on attend sa fermeture hors du thread async.
    let result = tokio::task::spawn_blocking(move || {
        launch::run(&data_dir(), &game_dir, &java, &version, &classpath, &account, ram)
    })
    .await?;
    if let Some(id) = &opts.instance {
        if let Err(e) = instances::record_play(id, played.elapsed().as_secs()) {
            report::log(format!("playtime not saved: {e:#}"));
        }
    }
    result
}
