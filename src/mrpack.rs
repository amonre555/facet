//! Modpacks Modrinth (.mrpack) : import dans une nouvelle instance, et export d'une instance.
//!
//! Un .mrpack est un zip avec un `modrinth.index.json` (version du jeu, loader, et la liste
//! des fichiers à télécharger avec leurs empreintes) et des dossiers `overrides/` et
//! `client-overrides/` copiés tels quels dans le dossier du jeu.
//! Format : https://support.modrinth.com/en/articles/8802351-modrinth-modpack-format-mrpack

use crate::download::{Job, download_all, sha1_hex};
use crate::instances::{self, Instance};
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

const INDEX: &str = "modrinth.index.json";
const API: &str = "https://api.modrinth.com/v2";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Index {
    format_version: u32,
    game: String,
    version_id: String,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    summary: Option<String>,
    files: Vec<PackFile>,
    dependencies: HashMap<String, String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PackFile {
    path: String,
    hashes: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    env: Option<HashMap<String, String>>,
    downloads: Vec<String>,
    file_size: u64,
}

/// Un chemin relatif sûr (pas de "..", pas de chemin absolu), sinon None.
fn safe_rel(path: &str) -> Option<PathBuf> {
    let p = Path::new(path);
    p.components().all(|c| matches!(c, Component::Normal(_))).then(|| p.to_path_buf())
}

// ---------- Import ----------

/// Crée une instance à partir d'un .mrpack. Renvoie l'instance créée.
pub async fn import(client: &reqwest::Client, pack: &Path) -> Result<Instance> {
    let file = std::fs::File::open(pack).with_context(|| format!("cannot open {}", pack.display()))?;
    let mut zip = zip::ZipArchive::new(file).context("this file is not a valid .mrpack")?;
    let index: Index = {
        let mut entry = zip.by_name(INDEX).context("missing modrinth.index.json: not a Modrinth modpack")?;
        let mut text = String::new();
        entry.read_to_string(&mut text)?;
        serde_json::from_str(&text).context("modrinth.index.json is invalid")?
    };
    if index.game != "minecraft" {
        bail!("this modpack is for {}, not Minecraft", index.game);
    }
    let game = index.dependencies.get("minecraft").context("the modpack does not say which Minecraft version it needs")?;
    let deps = &index.dependencies;
    let loader = if deps.contains_key("fabric-loader") {
        "fabric"
    } else if deps.contains_key("quilt-loader") {
        "quilt"
    } else if deps.contains_key("neoforge") {
        "neoforge"
    } else if deps.contains_key("forge") {
        "forge"
    } else {
        "vanilla"
    };
    crate::report::log(format!("Modpack: {} ({game}, {loader})", index.name));

    let inst = instances::save(Instance {
        name: index.name.chars().take(40).collect(),
        version: game.clone(),
        loader: loader.into(),
        ..Default::default()
    })?;
    let dir = instances::dir(&inst.id)?;

    // fichiers à télécharger (ceux marqués « non supportés » côté client sont ignorés)
    let mut jobs = Vec::new();
    for f in &index.files {
        if f.env.as_ref().and_then(|e| e.get("client")).is_some_and(|c| c == "unsupported") {
            continue;
        }
        let rel = safe_rel(&f.path).with_context(|| format!("unsafe path in modpack: {}", f.path))?;
        let url = f.downloads.first().with_context(|| format!("no download for {}", f.path))?;
        let sha1 = f.hashes.get("sha1").with_context(|| format!("no SHA-1 for {}", f.path))?;
        jobs.push(Job { url: url.clone(), path: dir.join(rel), sha1: sha1.clone(), size: Some(f.file_size) });
    }
    download_all(client, "Modpack files", jobs).await?;

    // overrides : copiés tels quels (client-overrides passe après et l'emporte)
    for prefix in ["overrides/", "client-overrides/"] {
        for i in 0..zip.len() {
            let mut entry = zip.by_index(i)?;
            let Some(rel) = entry.name()?.strip_prefix(prefix).map(str::to_string) else { continue };
            if rel.is_empty() || entry.is_dir() {
                continue;
            }
            let Some(rel) = safe_rel(&rel) else { continue };
            let out = dir.join(rel);
            if let Some(parent) = out.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::io::copy(&mut entry, &mut std::fs::File::create(&out)?)?;
        }
    }
    crate::report::log(format!("Modpack imported into \"{}\"", inst.name));
    Ok(inst)
}

// ---------- Export ----------

#[derive(Deserialize)]
struct Version {
    files: Vec<VersionFile>,
}

#[derive(Deserialize)]
struct VersionFile {
    url: String,
    hashes: HashMap<String, String>,
    size: u64,
}

/// Les fichiers .jar / .zip d'un dossier de l'instance (mods, packs de ressources, shaders).
fn files_in(dir: &Path) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && matches!(p.extension().and_then(|e| e.to_str()), Some("jar" | "zip")))
        .collect();
    out.sort();
    out
}

/// Ajoute un dossier entier dans le zip, sous `prefix`.
fn add_dir(zip: &mut zip::ZipWriter<std::fs::File>, dir: &Path, prefix: &str) -> Result<()> {
    let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        let name = format!("{prefix}/{}", entry.file_name().to_string_lossy());
        if path.is_dir() {
            add_dir(zip, &path, &name)?;
        } else {
            zip.start_file(&name, options)?;
            zip.write_all(&std::fs::read(&path)?)?;
        }
    }
    Ok(())
}

/// Exporte une instance en .mrpack : les fichiers connus de Modrinth sont référencés par
/// leur lien, les autres (et le dossier config/) partent dans overrides/.
pub async fn export(client: &reqwest::Client, id: &str, out: &Path) -> Result<()> {
    let inst = instances::get(id)?;
    let dir = instances::dir(id)?;
    let folders = ["mods", "resourcepacks", "shaderpacks"];

    // empreintes de tous les fichiers, puis une seule question à Modrinth
    let mut local: Vec<(String, PathBuf, Vec<u8>)> = Vec::new(); // (chemin dans le pack, fichier, contenu)
    for folder in folders {
        for path in files_in(&dir.join(folder)) {
            let rel = format!("{folder}/{}", path.file_name().unwrap().to_string_lossy());
            local.push((rel, path.clone(), std::fs::read(&path)?));
        }
    }
    let hashes: Vec<String> = local.iter().map(|(_, _, bytes)| sha1_hex(bytes)).collect();
    let known: HashMap<String, Version> = if hashes.is_empty() {
        HashMap::new()
    } else {
        client
            .post(format!("{API}/version_files"))
            .json(&serde_json::json!({ "hashes": hashes, "algorithm": "sha1" }))
            .send()
            .await?
            .error_for_status()
            .context("Modrinth is unreachable, cannot export the modpack")?
            .json()
            .await?
    };

    let mut files = Vec::new();
    let mut overrides = Vec::new();
    for ((rel, path, bytes), sha1) in local.into_iter().zip(hashes) {
        let found = known.get(&sha1).and_then(|v| v.files.iter().find(|f| f.hashes.get("sha1") == Some(&sha1)));
        match found {
            Some(f) => files.push(PackFile {
                path: rel,
                hashes: HashMap::from([
                    ("sha1".to_string(), sha1),
                    ("sha512".to_string(), f.hashes.get("sha512").cloned().unwrap_or_default()),
                ]),
                env: Some(HashMap::from([
                    ("client".to_string(), "required".to_string()),
                    ("server".to_string(), "optional".to_string()),
                ])),
                downloads: vec![f.url.clone()],
                file_size: f.size,
            }),
            None => overrides.push((rel, path, bytes)),
        }
    }

    let mut dependencies = HashMap::from([("minecraft".to_string(), inst.version.clone())]);
    use crate::fabric::{Flavor, latest_loader};
    match inst.loader.as_str() {
        "fabric" => drop(dependencies.insert("fabric-loader".into(), latest_loader(client, &inst.version, Flavor::Fabric).await?)),
        "quilt" => drop(dependencies.insert("quilt-loader".into(), latest_loader(client, &inst.version, Flavor::Quilt).await?)),
        "forge" | "neoforge" => {
            let v = crate::forge::loader_version(client, &inst.version, &inst.loader).await?;
            dependencies.insert(inst.loader.clone(), v);
        }
        _ => {}
    }
    let index = Index {
        format_version: 1,
        game: "minecraft".into(),
        version_id: "1.0.0".into(),
        name: inst.name.clone(),
        summary: Some("Exported from Facet".into()),
        files,
        dependencies,
    };

    let tmp = out.with_extension("mrpack.part");
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&tmp)?);
    let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    zip.start_file(INDEX, options)?;
    zip.write_all(&serde_json::to_vec_pretty(&index)?)?;
    let n_overrides = overrides.len();
    for (rel, _, bytes) in overrides {
        zip.start_file(format!("overrides/{rel}"), options)?;
        zip.write_all(&bytes)?;
    }
    if dir.join("config").is_dir() {
        add_dir(&mut zip, &dir.join("config"), "overrides/config")?;
    }
    zip.finish()?;
    std::fs::rename(&tmp, out)?;
    crate::report::log(format!(
        "Modpack exported: {} files from Modrinth, {n_overrides} included in the pack",
        index.files.len()
    ));
    Ok(())
}
