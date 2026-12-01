//! Ce qu'il y a dans le dossier d'une instance : mods (y compris ceux ajoutés à la main),
//! packs de ressources, shaders, mondes et captures d'écran.
//!
//! Les fichiers sont reconnus par leur empreinte SHA-1 grâce à l'API de Modrinth :
//! on sait ainsi de quel projet vient un `.jar` posé à la main, et s'il existe une version plus récente.

use crate::download::{Job, download_all, sha1_hex};
use crate::{data_dir, instances};
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const API: &str = "https://api.modrinth.com/v2";
const DISABLED: &str = ".disabled";

/// Les trois sortes de contenu téléchargeables depuis Modrinth.
#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Mod,
    ResourcePack,
    Shader,
}

impl Kind {
    pub fn folder(self) -> &'static str {
        match self {
            Kind::Mod => "mods",
            Kind::ResourcePack => "resourcepacks",
            Kind::Shader => "shaderpacks",
        }
    }
    /// Valeur `project_type` de Modrinth
    pub fn project_type(self) -> &'static str {
        match self {
            Kind::Mod => "mod",
            Kind::ResourcePack => "resourcepack",
            Kind::Shader => "shader",
        }
    }
    /// Loaders à demander à Modrinth pour ce type de contenu
    pub fn loaders(self, loader: crate::loader::Loader) -> Vec<&'static str> {
        match self {
            Kind::Mod if loader.has_mods() => loader.modrinth().to_vec(),
            Kind::Mod => vec!["fabric"],
            Kind::ResourcePack => vec!["minecraft"],
            Kind::Shader => vec!["iris", "optifine"],
        }
    }
    fn accepts(self, name: &str) -> bool {
        let name = name.strip_suffix(DISABLED).unwrap_or(name);
        match self {
            Kind::Mod => name.ends_with(".jar"),
            Kind::ResourcePack | Kind::Shader => name.ends_with(".zip"),
        }
    }
}

/// Un fichier de l'instance, tel que l'interface l'affiche.
#[derive(Serialize, Clone, Debug)]
pub struct InstalledFile {
    /// Nom sur le disque, sans le « .disabled » éventuel
    pub file: String,
    pub enabled: bool,
    /// Posé par Facet (sinon : ajouté à la main)
    pub managed: bool,
    pub size: u64,
    pub slug: Option<String>,
    pub title: Option<String>,
    pub icon_url: Option<String>,
    pub version: Option<String>,
    /// Version plus récente disponible pour cette version du jeu
    pub latest: Option<String>,
}

#[derive(Deserialize)]
struct Version {
    id: String,
    project_id: String,
    version_number: String,
    #[serde(default)]
    version_type: String,
    files: Vec<VFile>,
}

/// Une version plus récente vaut la peine d'être proposée : pas une bêta si on est sur une version stable
/// (Facet installe les versions stables en priorité).
fn worth_updating(current: Option<&Version>, latest: &Version) -> bool {
    match current {
        Some(c) => c.id != latest.id && (latest.version_type == "release" || c.version_type != "release"),
        None => true,
    }
}

#[derive(Deserialize)]
struct VFile {
    url: String,
    filename: String,
    primary: bool,
    size: u64,
    hashes: VHashes,
}

#[derive(Deserialize)]
struct VHashes {
    sha1: String,
}

#[derive(Deserialize)]
struct Project {
    id: String,
    slug: String,
    title: String,
    icon_url: Option<String>,
}

/// Un nom de fichier venu de l'interface : jamais de chemin, jamais de fichier caché.
fn check_name(name: &str) -> Result<()> {
    if name.is_empty() || name.starts_with('.') || name.contains(['/', '\\']) || name.contains("..") {
        bail!("invalid file name: {name}");
    }
    Ok(())
}

fn folder(instance: &str, kind: Kind) -> Result<PathBuf> {
    Ok(instances::dir(instance)?.join(kind.folder()))
}

/// Fichiers posés par Facet dans le dossier mods (liste tenue par `mods::install`).
fn managed_mods(dir: &Path) -> Vec<String> {
    std::fs::read(dir.join(crate::mods::MANAGED))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Liste les fichiers d'un dossier de l'instance et les reconnaît sur Modrinth.
/// Sans connexion, on renvoie quand même la liste, sans titres ni mises à jour.
/// Le loader de l'instance (Fabric si on ne sait pas le lire).
fn instance_loader(instance: &str) -> crate::loader::Loader {
    crate::instances::get(instance)
        .ok()
        .and_then(|i| crate::loader::Loader::parse(&i.loader).ok())
        .unwrap_or(crate::loader::Loader::Fabric)
}

pub async fn scan(client: &reqwest::Client, instance: &str, kind: Kind, game: &str) -> Result<Vec<InstalledFile>> {
    let dir = folder(instance, kind)?;
    let managed = if kind == Kind::Mod { managed_mods(&dir) } else { vec![] };
    let mut files = Vec::new(); // (fichier, activé, taille, sha1)
    for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || !kind.accepts(&name) || !entry.path().is_file() {
            continue;
        }
        let bytes = std::fs::read(entry.path())?;
        let enabled = !name.ends_with(DISABLED);
        let file = name.strip_suffix(DISABLED).unwrap_or(&name).to_string();
        files.push((file, enabled, bytes.len() as u64, sha1_hex(&bytes)));
    }
    files.sort_by_key(|f| f.0.to_lowercase());

    let hashes: Vec<&str> = files.iter().map(|f| f.3.as_str()).collect();
    let (current, latest) = if hashes.is_empty() {
        (HashMap::new(), HashMap::new())
    } else {
        let current = client
            .post(format!("{API}/version_files"))
            .json(&serde_json::json!({ "hashes": hashes, "algorithm": "sha1" }))
            .send()
            .await
            .and_then(|r| r.error_for_status());
        let latest = client
            .post(format!("{API}/version_files/update"))
            .json(&serde_json::json!({
                "hashes": hashes, "algorithm": "sha1",
                "loaders": kind.loaders(instance_loader(instance)), "game_versions": [game],
            }))
            .send()
            .await
            .and_then(|r| r.error_for_status());
        let current: HashMap<String, Version> = match current {
            Ok(r) => r.json().await.unwrap_or_default(),
            Err(e) => {
                crate::report::log(format!("Modrinth unreachable, showing files only: {e}"));
                HashMap::new()
            }
        };
        let latest: HashMap<String, Version> = match latest {
            Ok(r) => r.json().await.unwrap_or_default(),
            Err(_) => HashMap::new(),
        };
        (current, latest)
    };

    let mut ids: Vec<&str> = current.values().map(|v| v.project_id.as_str()).collect();
    ids.sort();
    ids.dedup();
    let projects: HashMap<String, Project> = if ids.is_empty() {
        HashMap::new()
    } else {
        match client.get(format!("{API}/projects")).query(&[("ids", serde_json::to_string(&ids)?)]).send().await {
            Ok(r) => r
                .json::<Vec<Project>>()
                .await
                .unwrap_or_default()
                .into_iter()
                .map(|p| (p.id.clone(), p))
                .collect(),
            Err(_) => HashMap::new(),
        }
    };

    Ok(files
        .into_iter()
        .map(|(file, enabled, size, hash)| {
            let v = current.get(&hash);
            let p = v.and_then(|v| projects.get(&v.project_id));
            let newer = latest.get(&hash).filter(|l| worth_updating(v, l));
            InstalledFile {
                managed: managed.contains(&file),
                file,
                enabled,
                size,
                slug: p.map(|p| p.slug.clone()),
                title: p.map(|p| p.title.clone()),
                icon_url: p.and_then(|p| p.icon_url.clone()),
                version: v.map(|v| v.version_number.clone()),
                latest: newer.map(|l| l.version_number.clone()),
            }
        })
        .collect())
}

/// Active ou désactive un fichier (« x.jar » ⇄ « x.jar.disabled ») : Minecraft ignore les fichiers désactivés.
pub fn set_enabled(instance: &str, kind: Kind, file: &str, enabled: bool) -> Result<()> {
    check_name(file)?;
    let dir = folder(instance, kind)?;
    let (on, off) = (dir.join(file), dir.join(format!("{file}{DISABLED}")));
    let (from, to) = if enabled { (off, on) } else { (on, off) };
    if from.exists() {
        std::fs::rename(&from, &to).with_context(|| format!("cannot rename {}", from.display()))?;
    }
    Ok(())
}

/// Met un fichier de l'instance dans la corbeille de Facet (data/trash), pour pouvoir le récupérer.
pub fn trash_file(instance: &str, kind: Kind, file: &str) -> Result<()> {
    check_name(file)?;
    let dir = folder(instance, kind)?;
    let path = [dir.join(file), dir.join(format!("{file}{DISABLED}"))].into_iter().find(|p| p.exists());
    let Some(path) = path else { return Ok(()) };
    let trash = data_dir().join("trash");
    std::fs::create_dir_all(&trash)?;
    let name = format!("{instance}-{}-{}", now(), path.file_name().unwrap().to_string_lossy());
    std::fs::rename(&path, trash.join(name))?;
    Ok(())
}

/// Remplace un fichier par sa dernière version Modrinth pour ce jeu (mods ajoutés à la main, packs, shaders).
pub async fn update_file(client: &reqwest::Client, instance: &str, kind: Kind, file: &str, game: &str) -> Result<String> {
    check_name(file)?;
    let dir = folder(instance, kind)?;
    let (on, off) = (dir.join(file), dir.join(format!("{file}{DISABLED}")));
    let (path, enabled) = if on.exists() { (on, true) } else { (off, false) };
    let hash = sha1_hex(&std::fs::read(&path)?);
    let v: Version = client
        .post(format!("{API}/version_file/{hash}/update"))
        .query(&[("algorithm", "sha1")])
        .json(&serde_json::json!({ "loaders": kind.loaders(instance_loader(instance)), "game_versions": [game] }))
        .send()
        .await?
        .error_for_status()
        .context("no newer version on Modrinth")?
        .json()
        .await?;
    let new = download_version(client, &dir, v).await?;
    if new != file {
        std::fs::remove_file(&path)?;
    }
    if !enabled {
        set_enabled(instance, kind, &new, false)?;
    }
    Ok(new)
}

/// Télécharge le fichier principal d'une version dans `dir` et renvoie son nom.
async fn download_version(client: &reqwest::Client, dir: &Path, v: Version) -> Result<String> {
    let f = v.files.into_iter().find(|f| f.primary).context("Modrinth version has no file")?;
    check_name(&f.filename)?;
    crate::report::log(format!("{} ({})", f.filename, v.version_number));
    let name = f.filename.clone();
    download_all(client, "Download", vec![Job { path: dir.join(&f.filename), url: f.url, sha1: f.hashes.sha1, size: Some(f.size) }]).await?;
    Ok(name)
}

/// Installe un pack de ressources ou un shader (dernière version pour ce jeu).
pub async fn install_pack(client: &reqwest::Client, instance: &str, kind: Kind, slug: &str, game: &str) -> Result<String> {
    if kind == Kind::Mod {
        bail!("mods are installed when the game launches");
    }
    let versions: Vec<Version> = client
        .get(format!("{API}/project/{slug}/version"))
        .query(&[
            ("loaders", serde_json::to_string(&kind.loaders(instance_loader(instance)))?),
            ("game_versions", serde_json::to_string(&[game])?),
        ])
        .send()
        .await?
        .error_for_status()
        .with_context(|| format!("not found on Modrinth: {slug}"))?
        .json()
        .await?;
    let v = versions.into_iter().next().with_context(|| format!("\"{slug}\" is not available for {game}"))?;
    let dir = folder(instance, kind)?;
    std::fs::create_dir_all(&dir)?;
    download_version(client, &dir, v).await
}

// ---------- Mondes ----------

#[derive(Serialize)]
pub struct World {
    /// Nom du dossier dans saves/
    pub folder: String,
    /// Nom affiché dans Minecraft (lu dans level.dat)
    pub name: String,
    pub last_played: Option<u64>,
    pub size: u64,
    pub icon: Option<Vec<u8>>,
}

fn dir_size(path: &Path) -> u64 {
    std::fs::read_dir(path)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| match e.file_type() {
            Ok(t) if t.is_dir() => dir_size(&e.path()),
            _ => e.metadata().map(|m| m.len()).unwrap_or(0),
        })
        .sum()
}

/// Le nom du monde, rangé dans level.dat (NBT compressé) sous la clé « LevelName ».
fn level_name(level_dat: &Path) -> Option<String> {
    let mut raw = Vec::new();
    flate2::read::GzDecoder::new(std::fs::File::open(level_dat).ok()?).read_to_end(&mut raw).ok()?;
    let key = b"\x08\x00\x09LevelName";
    let at = raw.windows(key.len()).position(|w| w == key)? + key.len();
    let len = u16::from_be_bytes([*raw.get(at)?, *raw.get(at + 1)?]) as usize;
    String::from_utf8(raw.get(at + 2..at + 2 + len)?.to_vec()).ok()
}

fn mtime(path: &Path) -> Option<u64> {
    path.metadata().ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok().map(|d| d.as_secs())
}

pub fn worlds(instance: &str) -> Result<Vec<World>> {
    let saves = instances::dir(instance)?.join("saves");
    let mut out: Vec<World> = std::fs::read_dir(&saves)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().join("level.dat").exists())
        .map(|e| {
            let path = e.path();
            let folder = e.file_name().to_string_lossy().into_owned();
            World {
                name: level_name(&path.join("level.dat")).unwrap_or_else(|| folder.clone()),
                last_played: mtime(&path.join("level.dat")),
                size: dir_size(&path),
                icon: std::fs::read(path.join("icon.png")).ok(),
                folder,
            }
        })
        .collect();
    out.sort_by(|a, b| b.last_played.cmp(&a.last_played));
    Ok(out)
}

fn zip_dir(zip: &mut zip::ZipWriter<std::fs::File>, root: &Path, dir: &Path, prefix: &str) -> Result<()> {
    let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for entry in std::fs::read_dir(dir)?.flatten() {
        let path = entry.path();
        let rel = path.strip_prefix(root)?.to_string_lossy().replace('\\', "/");
        let name = format!("{prefix}/{rel}");
        if entry.file_type()?.is_dir() {
            zip.add_directory(format!("{name}/"), options)?;
            zip_dir(zip, root, &path, prefix)?;
        } else if entry.file_name() != "session.lock" {
            zip.start_file(name, options)?;
            zip.write_all(&std::fs::read(&path)?)?;
        }
    }
    Ok(())
}

/// Sauvegarde un monde en .zip dans le dossier backups/ de l'instance. Renvoie le chemin du fichier.
pub fn backup_world(instance: &str, folder: &str) -> Result<PathBuf> {
    check_name(folder)?;
    let base = instances::dir(instance)?;
    let world = base.join("saves").join(folder);
    if !world.join("level.dat").exists() {
        bail!("world not found: {folder}");
    }
    let backups = base.join("backups");
    std::fs::create_dir_all(&backups)?;
    let out = backups.join(format!("{folder}-{}.zip", stamp()));
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&out)?);
    zip_dir(&mut zip, &world, &world, folder)?;
    zip.finish()?;
    crate::report::log(format!("World saved to {}", out.display()));
    Ok(out)
}

// ---------- Captures d'écran ----------

#[derive(Serialize)]
pub struct Screenshot {
    pub file: String,
    /// Chemin complet, que l'interface affiche par le protocole asset de Tauri
    pub path: String,
    pub taken: Option<u64>,
}

pub fn screenshots(instance: &str) -> Result<Vec<Screenshot>> {
    let dir = instances::dir(instance)?.join("screenshots");
    let mut out: Vec<Screenshot> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "png"))
        .map(|e| Screenshot {
            file: e.file_name().to_string_lossy().into_owned(),
            taken: mtime(&e.path()),
            path: e.path().display().to_string(),
        })
        .collect();
    out.sort_by(|a, b| b.taken.cmp(&a.taken));
    Ok(out)
}

/// Met une capture d'écran dans la corbeille de Facet.
pub fn trash_screenshot(instance: &str, file: &str) -> Result<()> {
    check_name(file)?;
    let path = instances::dir(instance)?.join("screenshots").join(file);
    let trash = data_dir().join("trash");
    std::fs::create_dir_all(&trash)?;
    std::fs::rename(&path, trash.join(format!("{instance}-{}-{file}", now())))?;
    Ok(())
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Date lisible pour un nom de fichier : 2026-11-30_04-12
fn stamp() -> String {
    let secs = now() as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // jour -> date (algorithme de Howard Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}_{:02}-{:02}", rem / 3600, rem % 3600 / 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_stay_inside_the_folder() {
        assert!(check_name("sodium.jar").is_ok());
        for bad in ["", ".hidden", "../x.jar", "a/b.jar", "a\\b.jar"] {
            assert!(check_name(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn kinds_pick_their_files() {
        assert!(Kind::Mod.accepts("a.jar") && Kind::Mod.accepts("a.jar.disabled"));
        assert!(!Kind::Mod.accepts("a.zip"));
        assert!(Kind::Shader.accepts("b.zip") && !Kind::Shader.accepts("b.jar"));
    }

    #[test]
    fn stamp_looks_like_a_date() {
        let s = stamp();
        assert_eq!(s.len(), 16, "{s}");
        assert!(s.starts_with("20"));
    }
}
