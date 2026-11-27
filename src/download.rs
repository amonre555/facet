//! Téléchargements parallèles avec vérification SHA1.
//! C'est ici que se joue la vitesse du launcher : on lance beaucoup de
//! téléchargements en même temps et on saute ce qui est déjà présent.

use anyhow::{Context, Result, bail};
use futures::stream::{self, StreamExt};
use sha1::{Digest, Sha1};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

/// Nombre de téléchargements simultanés.
const CONCURRENCY: usize = 64;

pub struct Job {
    pub url: String,
    pub path: PathBuf,
    pub sha1: String,
    /// Taille attendue, si connue (sinon on vérifie seulement que le fichier existe).
    pub size: Option<u64>,
}

pub fn sha1_hex(bytes: &[u8]) -> String {
    hex::encode(Sha1::digest(bytes))
}

/// Vérification rapide : on compare juste la taille (le SHA1 est vérifié au téléchargement).
fn already_ok(job: &Job) -> bool {
    std::fs::metadata(&job.path).is_ok_and(|m| job.size.is_none_or(|s| m.len() == s))
}

async fn fetch(client: &reqwest::Client, job: &Job) -> Result<()> {
    let bytes = client
        .get(&job.url)
        .send()
        .await?
        .error_for_status()?
        .bytes()
        .await?;
    let hash = sha1_hex(&bytes);
    if hash != job.sha1 {
        bail!("SHA1 invalide pour {} (attendu {}, reçu {hash})", job.url, job.sha1);
    }
    if let Some(parent) = job.path.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    // Écriture dans un fichier temporaire puis renommage : jamais de fichier à moitié écrit.
    let tmp = job.path.with_extension("part");
    tokio::fs::write(&tmp, &bytes).await?;
    tokio::fs::rename(&tmp, &job.path).await?;
    Ok(())
}

pub async fn download_all(client: &reqwest::Client, label: &str, jobs: Vec<Job>) -> Result<()> {
    let todo: Vec<Job> = jobs.into_iter().filter(|j| !already_ok(j)).collect();
    if todo.is_empty() {
        crate::report::log(format!("{label} : déjà à jour"));
        return Ok(());
    }
    let total = todo.len();
    // Chaque téléchargement reçoit ses propres copies (client, compteur, libellé) :
    // les tâches ne dépendent d'aucune référence, ce qui permet de tout lancer en arrière-plan.
    let done = Arc::new(AtomicUsize::new(0));
    let label: Arc<str> = label.into();

    let results: Vec<Result<()>> = stream::iter(todo)
        .map(|job| {
            let (client, done, label) = (client.clone(), done.clone(), label.clone());
            async move {
                // 3 tentatives, les petits fichiers d'assets échouent parfois.
                let mut last_err = None;
                for _ in 0..3 {
                    match fetch(&client, &job).await {
                        Ok(()) => {
                            last_err = None;
                            break;
                        }
                        Err(e) => last_err = Some(e),
                    }
                }
                let n = done.fetch_add(1, Ordering::Relaxed) + 1;
                if n % 25 == 0 || n == total {
                    crate::report::progress(&label, n, total);
                }
                match last_err {
                    Some(e) => Err(e).with_context(|| format!("échec : {}", job.url)),
                    None => Ok(()),
                }
            }
        })
        .buffer_unordered(CONCURRENCY)
        .collect()
        .await;

    for r in results {
        r?;
    }
    Ok(())
}

/// Télécharge un JSON (manifeste, index d'assets…) et le garde en cache sur disque.
pub async fn fetch_json_cached<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
    path: &Path,
    expected_sha1: Option<&str>,
) -> Result<T> {
    if let Ok(bytes) = std::fs::read(path) {
        if expected_sha1.is_none_or(|h| sha1_hex(&bytes) == h) {
            return Ok(serde_json::from_slice(&bytes)?);
        }
    }
    let bytes = client.get(url).send().await?.error_for_status()?.bytes().await?;
    if let Some(h) = expected_sha1 {
        if sha1_hex(&bytes) != h {
            bail!("SHA1 invalide pour {url}");
        }
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, &bytes)?;
    serde_json::from_slice(&bytes).with_context(|| format!("JSON invalide : {url}"))
}
