//! Installation de mods depuis Modrinth (API publique, sans clé).
//! Les dépendances obligatoires (ex : Fabric API) sont ajoutées automatiquement.

use crate::download::{Job, download_all};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::{HashSet, VecDeque};
use std::path::Path;

const API: &str = "https://api.modrinth.com/v2";

/// Le pack d'optimisation par défaut (côté client, compatibles entre eux).
pub const PERF_PACK: &[&str] = &["sodium", "lithium", "ferrite-core", "immediatelyfast", "entityculling"];

/// Fichier qui liste les mods posés par le launcher, pour ne jamais toucher à ceux que tu ajoutes à la main.
const MANAGED: &str = ".launcher-managed.json";

#[derive(Deserialize)]
struct Version {
    project_id: String,
    version_number: String,
    version_type: String,
    files: Vec<File>,
    dependencies: Vec<Dependency>,
}

#[derive(Deserialize)]
struct File {
    url: String,
    filename: String,
    primary: bool,
    size: u64,
    hashes: Hashes,
}

#[derive(Deserialize)]
struct Hashes {
    sha1: String,
}

#[derive(Deserialize)]
struct Dependency {
    project_id: Option<String>,
    dependency_type: String,
}

/// Meilleure version d'un mod pour ce jeu : la dernière « release », sinon la dernière beta.
async fn best_version(client: &reqwest::Client, project: &str, game: &str) -> Result<Version> {
    let versions: Vec<Version> = client
        .get(format!("{API}/project/{project}/version"))
        .query(&[("loaders", r#"["fabric"]"#), ("game_versions", &format!(r#"["{game}"]"#))])
        .send()
        .await?
        .error_for_status()
        .with_context(|| format!("mod introuvable sur Modrinth : {project}"))?
        .json()
        .await?;
    let idx = versions
        .iter()
        .position(|v| v.version_type == "release")
        .unwrap_or(0);
    versions
        .into_iter()
        .nth(idx)
        .with_context(|| format!("« {project} » n'existe pas pour Fabric {game}"))
}

pub async fn install(client: &reqwest::Client, mods_dir: &Path, game: &str, wanted: &[String]) -> Result<()> {
    // Parcours en largeur : les mods demandés, puis leurs dépendances obligatoires.
    let mut queue: VecDeque<String> = wanted.iter().cloned().collect();
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    while let Some(project) = queue.pop_front() {
        let v = match best_version(client, &project, game).await {
            Ok(v) => v,
            Err(e) => {
                crate::report::log(format!("ignoré : {e:#}"));
                continue;
            }
        };
        if !seen.insert(v.project_id.clone()) {
            continue;
        }
        let file = v
            .files
            .into_iter()
            .find(|f| f.primary)
            .context("version Modrinth sans fichier")?;
        crate::report::log(format!("mod {} ({})", file.filename, v.version_number));
        for dep in v.dependencies {
            if dep.dependency_type == "required" {
                if let Some(id) = dep.project_id {
                    queue.push_back(id);
                }
            }
        }
        files.push(file);
    }

    // Retire les anciens fichiers posés par le launcher (mises à jour, mods retirés).
    let managed_path = mods_dir.join(MANAGED);
    let previous: Vec<String> = std::fs::read(&managed_path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let current: Vec<String> = files.iter().map(|f| f.filename.clone()).collect();
    for old in previous.iter().filter(|f| !current.contains(f)) {
        let _ = std::fs::remove_file(mods_dir.join(old));
    }

    let jobs = files
        .into_iter()
        .map(|f| Job {
            path: mods_dir.join(&f.filename),
            url: f.url,
            sha1: f.hashes.sha1,
            size: Some(f.size),
        })
        .collect();
    download_all(client, "mods", jobs).await?;
    std::fs::create_dir_all(mods_dir)?;
    std::fs::write(&managed_path, serde_json::to_vec(&current)?)?;
    Ok(())
}

// ---------- Recherche (page « Mods » de l'interface) ----------

#[derive(Deserialize, Serialize, Clone)]
pub struct ModInfo {
    pub slug: String,
    pub title: String,
    pub description: String,
    pub author: Option<String>,
    pub icon_url: Option<String>,
    pub downloads: u64,
    pub categories: Vec<String>,
}

#[derive(Serialize)]
pub struct SearchResult {
    pub hits: Vec<ModInfo>,
    pub total: u64,
}

#[derive(Deserialize)]
struct SearchResponse {
    hits: Vec<ModInfo>,
    total_hits: u64,
}

/// Recherche des mods Fabric compatibles avec `game` sur Modrinth.
/// `sort` : relevance, downloads, follows, newest, updated.
pub async fn search(
    client: &reqwest::Client,
    query: &str,
    game: &str,
    category: Option<&str>,
    sort: &str,
    offset: u32,
) -> Result<SearchResult> {
    let mut facets = vec![
        vec!["project_type:mod".to_string()],
        vec!["categories:fabric".to_string()],
        vec![format!("versions:{game}")],
    ];
    if let Some(c) = category {
        facets.push(vec![format!("categories:{c}")]);
    }
    let resp: SearchResponse = client
        .get(format!("{API}/search"))
        .query(&[
            ("query", query),
            ("facets", &serde_json::to_string(&facets)?),
            ("index", sort),
            ("offset", &offset.to_string()),
            ("limit", "20"),
        ])
        .send()
        .await?
        .error_for_status()
        .context("Modrinth ne répond pas")?
        .json()
        .await?;
    Ok(SearchResult { hits: resp.hits, total: resp.total_hits })
}

#[derive(Deserialize)]
struct Project {
    slug: String,
    title: String,
    description: String,
    icon_url: Option<String>,
    downloads: u64,
    categories: Vec<String>,
}

/// Infos de plusieurs mods d'un coup (pour la liste « Installés »).
pub async fn details(client: &reqwest::Client, slugs: &[String]) -> Result<Vec<ModInfo>> {
    if slugs.is_empty() {
        return Ok(vec![]);
    }
    let projects: Vec<Project> = client
        .get(format!("{API}/projects"))
        .query(&[("ids", serde_json::to_string(slugs)?)])
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    // Modrinth ne garantit pas l'ordre : on remet celui de la liste.
    let mut out: Vec<ModInfo> = projects
        .into_iter()
        .map(|p| ModInfo {
            slug: p.slug,
            title: p.title,
            description: p.description,
            author: None,
            icon_url: p.icon_url,
            downloads: p.downloads,
            categories: p.categories,
        })
        .collect();
    out.sort_by_key(|m| slugs.iter().position(|s| s == &m.slug).unwrap_or(usize::MAX));
    Ok(out)
}
