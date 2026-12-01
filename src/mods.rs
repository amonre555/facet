//! Installation de mods depuis Modrinth (API publique, sans clé).
//! Les dépendances obligatoires (ex : Fabric API) sont ajoutées automatiquement.

use crate::loader::Loader;
use crate::download::{Job, download_all};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::{HashSet, VecDeque};
use std::path::Path;

const API: &str = "https://api.modrinth.com/v2";

/// Le pack de performance ajouté par défaut aux instances Fabric (mods clients, compatibles entre eux).
/// Les dépendances obligatoires (Fabric API pour Entity Culling…) sont ajoutées automatiquement.
pub const PERF_PACK: &[&str] =
    &["sodium", "lithium", "ferrite-core", "entityculling", "immediatelyfast", "modernfix"];

/// Fichier qui liste les mods posés par le launcher, pour ne jamais toucher à ceux que tu ajoutes à la main.
pub(crate) const MANAGED: &str = ".launcher-managed.json";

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
async fn best_version(client: &reqwest::Client, project: &str, game: &str, loader: Loader) -> Result<Version> {
    let versions: Vec<Version> = client
        .get(format!("{API}/project/{project}/version"))
        .query(&[("loaders", serde_json::to_string(loader.modrinth())?), ("game_versions", format!(r#"["{game}"]"#))])
        .send()
        .await?
        .error_for_status()
        .with_context(|| format!("mod not found on Modrinth: {project}"))?
        .json()
        .await?;
    let idx = versions
        .iter()
        .position(|v| v.version_type == "release")
        .unwrap_or(0);
    versions
        .into_iter()
        .nth(idx)
        .with_context(|| format!("\"{project}\" is not available for {} {game}", loader.label()))
}

/// Le mod a-t-il au moins une version pour ce loader et ce jeu ? (même requête que l'installation)
async fn has_version(client: &reqwest::Client, project: &str, game: &str, loader: Loader) -> Result<bool> {
    let resp = client
        .get(format!("{API}/project/{project}/version"))
        .query(&[("loaders", serde_json::to_string(loader.modrinth())?), ("game_versions", format!(r#"["{game}"]"#))])
        .send()
        .await?;
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(false); // retiré de Modrinth
    }
    let versions: Vec<serde_json::Value> = resp.error_for_status()?.json().await?;
    Ok(!versions.is_empty())
}

/// Les mods de la liste qui n'existent pas pour ce loader et ce jeu (ils seront ignorés au lancement).
pub async fn unavailable(client: &reqwest::Client, slugs: &[String], game: &str, loader: Loader) -> Result<Vec<String>> {
    let checks = futures::future::try_join_all(slugs.iter().map(|s| has_version(client, s, game, loader))).await?;
    Ok(slugs.iter().zip(checks).filter(|(_, ok)| !ok).map(|(s, _)| s.clone()).collect())
}

pub async fn install(client: &reqwest::Client, mods_dir: &Path, game: &str, loader: Loader, wanted: &[String]) -> Result<()> {
    // Parcours en largeur : les mods demandés, puis leurs dépendances obligatoires.
    let mut queue: VecDeque<String> = wanted.iter().cloned().collect();
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    while let Some(project) = queue.pop_front() {
        let v = match best_version(client, &project, game, loader).await {
            Ok(v) => v,
            Err(e) => {
                crate::report::log(format!("skipped: {e:#}"));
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
            .context("Modrinth version has no file")?;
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

/// Filtres de la recherche, comme sur le site de Modrinth.
#[derive(Deserialize, Default, Debug)]
#[serde(default)]
pub struct ModFilters {
    /// Catégories cochées : un mod doit les avoir toutes
    pub categories: Vec<String>,
    /// "client" ou "server" : seulement les mods utiles de ce côté
    pub environment: Option<String>,
    pub open_source: bool,
}

/// Les filtres en « facets » Modrinth : chaque liste est obligatoire, les valeurs d'une même liste sont au choix.
fn facets(game: &str, loader: Loader, filters: &ModFilters) -> Vec<Vec<String>> {
    let mut facets = vec![
        vec!["project_type:mod".to_string()],
        loader.modrinth().iter().map(|l| format!("categories:{l}")).collect(),
        vec![format!("versions:{game}")],
    ];
    for c in &filters.categories {
        // seulement des noms de catégories simples : pas de facette fabriquée de l'extérieur
        if !c.is_empty() && c.chars().all(|ch| ch.is_ascii_lowercase() || ch == '-') {
            facets.push(vec![format!("categories:{c}")]);
        }
    }
    if let Some(side @ ("client" | "server")) = filters.environment.as_deref() {
        facets.push(vec![format!("{side}_side:required"), format!("{side}_side:optional")]);
    }
    if filters.open_source {
        facets.push(vec!["open_source:true".to_string()]);
    }
    facets
}

/// Recherche des mods compatibles avec `game` et ce loader sur Modrinth.
/// `sort` : relevance, downloads, follows, newest, updated.
pub async fn search(
    client: &reqwest::Client,
    query: &str,
    game: &str,
    kind: crate::content::Kind,
    loader: Loader,
    filters: &ModFilters,
    sort: &str,
    offset: u32,
) -> Result<SearchResult> {
    // sans loader de mods (Vanilla), on montre les mods Fabric : l'interface propose de passer à Fabric
    let mod_loader = if loader.has_mods() { loader } else { Loader::Fabric };
    let mut facets = facets(game, mod_loader, filters);
    if kind != crate::content::Kind::Mod {
        // packs de ressources et shaders : pas de filtre de loader
        facets[0] = vec![format!("project_type:{}", kind.project_type())];
        facets.remove(1);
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
        .context("Modrinth is not responding")?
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

// ---------- Page de détail d'un projet ----------

#[derive(Serialize, Deserialize, Clone)]
pub struct GalleryImage {
    pub url: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub featured: bool,
}

#[derive(Serialize, Clone)]
pub struct ProjectVersion {
    pub version_number: String,
    pub version_type: String,
    pub date_published: String,
    pub downloads: u64,
}

#[derive(Serialize)]
pub struct ProjectPage {
    pub slug: String,
    pub title: String,
    pub description: String,
    /// Description complète en Markdown
    pub body: String,
    pub icon_url: Option<String>,
    pub downloads: u64,
    pub followers: u64,
    pub categories: Vec<String>,
    pub license: Option<String>,
    pub source_url: Option<String>,
    pub issues_url: Option<String>,
    pub wiki_url: Option<String>,
    pub discord_url: Option<String>,
    pub updated: String,
    pub gallery: Vec<GalleryImage>,
    /// Versions disponibles pour ce jeu et ce loader (les plus récentes d'abord)
    pub versions: Vec<ProjectVersion>,
}

#[derive(Deserialize)]
struct FullProject {
    slug: String,
    title: String,
    description: String,
    body: String,
    icon_url: Option<String>,
    downloads: u64,
    followers: u64,
    categories: Vec<String>,
    license: Option<serde_json::Value>,
    source_url: Option<String>,
    issues_url: Option<String>,
    wiki_url: Option<String>,
    discord_url: Option<String>,
    updated: String,
    #[serde(default)]
    gallery: Vec<GalleryImage>,
}

#[derive(Deserialize)]
struct ShortVersion {
    version_number: String,
    version_type: String,
    date_published: String,
    downloads: u64,
}

pub async fn project(client: &reqwest::Client, slug: &str, game: &str, kind: crate::content::Kind, loader: Loader) -> Result<ProjectPage> {
    let p: FullProject = client
        .get(format!("{API}/project/{slug}"))
        .send()
        .await?
        .error_for_status()
        .with_context(|| format!("not found on Modrinth: {slug}"))?
        .json()
        .await?;
    let versions: Vec<ShortVersion> = client
        .get(format!("{API}/project/{slug}/version"))
        .query(&[
            ("loaders", serde_json::to_string(&kind.loaders(loader))?),
            ("game_versions", serde_json::to_string(&[game])?),
        ])
        .send()
        .await?
        .json()
        .await
        .unwrap_or_default();
    let mut gallery = p.gallery;
    gallery.sort_by_key(|g| !g.featured);
    Ok(ProjectPage {
        slug: p.slug,
        title: p.title,
        description: p.description,
        body: p.body,
        icon_url: p.icon_url,
        downloads: p.downloads,
        followers: p.followers,
        categories: p.categories,
        license: p.license.and_then(|l| l["id"].as_str().map(String::from)),
        source_url: p.source_url,
        issues_url: p.issues_url,
        wiki_url: p.wiki_url,
        discord_url: p.discord_url,
        updated: p.updated,
        gallery,
        versions: versions
            .into_iter()
            .take(12)
            .map(|v| ProjectVersion {
                version_number: v.version_number,
                version_type: v.version_type,
                date_published: v.date_published,
                downloads: v.downloads,
            })
            .collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn facets_follow_filters() {
        let f = ModFilters {
            categories: vec!["optimization".into(), "game-mechanics".into(), "bad\"],[\"x".into()],
            environment: Some("client".into()),
            open_source: true,
        };
        let got = facets("26.3", Loader::Fabric, &f);
        assert_eq!(got.len(), 3 + 2 + 1 + 1);
        assert!(got.contains(&vec!["categories:game-mechanics".to_string()]));
        assert!(got.contains(&vec!["client_side:required".to_string(), "client_side:optional".to_string()]));
        assert!(got.contains(&vec!["open_source:true".to_string()]));
        assert_eq!(facets("26.3", Loader::Fabric, &ModFilters { environment: Some("other".into()), ..Default::default() }).len(), 3);
    }
}
