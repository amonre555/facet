//! Actualités : les notes de version de Minecraft Java Edition, publiées par Mojang pour son
//! propre launcher (releases, snapshots, pre-releases). La liste est gardée en cache dans
//! data/news.json pour rester affichable hors connexion.

use crate::data_dir;
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};

const BASE: &str = "https://launchercontent.mojang.com";
const LIST: &str = "https://launchercontent.mojang.com/v2/javaPatchNotes.json";

#[derive(Deserialize)]
struct Feed {
    entries: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
    id: String,
    title: String,
    #[serde(default)]
    version: String,
    #[serde(rename = "type", default)]
    kind: String,
    image: Option<Image>,
    #[serde(rename = "contentPath", default)]
    content_path: String,
    date: String,
    #[serde(rename = "shortText", default)]
    short_text: String,
}

#[derive(Deserialize)]
struct Image {
    url: String,
}

#[derive(Serialize, Clone)]
pub struct NewsItem {
    pub id: String,
    pub title: String,
    pub version: String,
    /// "release" ou "snapshot"
    pub kind: String,
    /// URL complète de l'image (ou vide)
    pub image: String,
    pub date: String,
    pub summary: String,
    /// Chemin du contenu complet, à passer à `body`
    pub content_path: String,
}

/// Les `limit` dernières notes de version, les plus récentes d'abord.
pub async fn list(client: &reqwest::Client, limit: usize) -> Result<Vec<NewsItem>> {
    let cache = data_dir().join("news.json");
    let bytes = match client.get(LIST).send().await.and_then(|r| r.error_for_status()) {
        Ok(resp) => {
            let bytes = resp.bytes().await?;
            std::fs::create_dir_all(data_dir())?;
            std::fs::write(&cache, &bytes)?;
            bytes.to_vec()
        }
        Err(_) => std::fs::read(&cache).context("news unavailable and nothing cached")?,
    };
    let feed: Feed = serde_json::from_slice(&bytes)?;
    let mut items: Vec<NewsItem> = feed
        .entries
        .into_iter()
        .map(|e| NewsItem {
            image: e.image.map(|i| format!("{BASE}{}", i.url)).unwrap_or_default(),
            id: e.id,
            title: e.title,
            version: e.version,
            kind: e.kind,
            date: e.date,
            summary: e.short_text.replace("\r\n", "\n"),
            content_path: e.content_path,
        })
        .collect();
    items.sort_by(|a, b| b.date.cmp(&a.date));
    items.truncate(limit);
    Ok(items)
}

/// Le contenu complet (HTML de Mojang) d'une note de version. L'interface le nettoie avant affichage.
pub async fn body(client: &reqwest::Client, content_path: &str) -> Result<String> {
    // seulement des chemins de la forme javaPatchNotes/<nom>.json
    let name = content_path.strip_prefix("javaPatchNotes/").and_then(|s| s.strip_suffix(".json"));
    let ok = name.is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')) && !n.contains(".."));
    if !ok {
        bail!("invalid news path: {content_path}");
    }
    #[derive(Deserialize)]
    struct Full {
        body: String,
    }
    let full: Full = client
        .get(format!("{BASE}/v2/{content_path}"))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    Ok(full.body)
}
