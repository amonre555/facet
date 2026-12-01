//! Téléchargement du Java officiel fourni par Mojang (comme le launcher officiel).
//! Chaque version de Minecraft indique le « component » Java dont elle a besoin
//! (ex : java-runtime-epsilon = Java 25).

use crate::download::{Job, download_all, fetch_json_cached};
use anyhow::{Result, bail};
use serde::Deserialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

const RUNTIMES_URL: &str = "https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json";

#[derive(Deserialize)]
struct RuntimeEntry {
    manifest: Ref,
}

#[derive(Deserialize)]
struct Ref {
    sha1: String,
    url: String,
}

#[derive(Deserialize)]
struct RuntimeManifest {
    files: HashMap<String, RuntimeFile>,
}

#[derive(Deserialize)]
struct RuntimeFile {
    #[serde(rename = "type")]
    kind: String,
    downloads: Option<RawDownloads>,
    #[serde(default)]
    executable: bool,
    target: Option<String>,
}

#[derive(Deserialize)]
struct RawDownloads {
    raw: Raw,
}

#[derive(Deserialize)]
struct Raw {
    sha1: String,
    size: u64,
    url: String,
}

/// Le nom de plateforme utilisé par Mojang pour les runtimes Java.
fn platform() -> Result<&'static str> {
    Ok(match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "mac-os-arm64",
        ("macos", _) => "mac-os",
        ("windows", "aarch64") => "windows-arm64",
        ("windows", "x86_64") => "windows-x64",
        ("windows", _) => "windows-x86",
        ("linux", "x86") => "linux-i386",
        ("linux", _) => "linux",
        (os, arch) => bail!("unsupported platform: {os}/{arch}"),
    })
}

/// Installe (si besoin) le runtime et renvoie le chemin de l'exécutable java.
pub async fn ensure(client: &reqwest::Client, root: &Path, component: &str) -> Result<PathBuf> {
    let platform = platform()?;
    let all: HashMap<String, HashMap<String, Vec<RuntimeEntry>>> = fetch_json_cached(
        client,
        RUNTIMES_URL,
        &root.join("runtimes/all.json"),
        None,
    )
    .await?;
    let find = |p: &str| all.get(p).and_then(|p| p.get(component)).and_then(|v| v.first());
    // Mac Apple Silicon : Mojang ne publie pas Java 8 (ni 16) en ARM. Comme le launcher officiel,
    // on prend la version Intel, lancée par Rosetta (les natives LWJGL 2 sont Intel de toute façon).
    let entry = match find(platform) {
        Some(e) => e,
        None if platform == "mac-os-arm64" && find("mac-os").is_some() => {
            crate::report::log(format!("Java {component}: Intel build (runs with Rosetta)"));
            find("mac-os").unwrap()
        }
        None => bail!("no Java \"{component}\" for {platform}"),
    };

    let dir = root.join("runtimes").join(component);
    let manifest: RuntimeManifest = fetch_json_cached(
        client,
        &entry.manifest.url,
        &root.join("runtimes").join(format!("{component}.json")),
        Some(&entry.manifest.sha1),
    )
    .await?;

    let mut jobs = Vec::new();
    for (rel, file) in &manifest.files {
        if file.kind == "file" {
            if let Some(d) = &file.downloads {
                jobs.push(Job {
                    url: d.raw.url.clone(),
                    path: dir.join(rel),
                    sha1: d.raw.sha1.clone(),
                    size: Some(d.raw.size),
                });
            }
        }
    }
    download_all(client, &format!("Java ({component})"), jobs).await?;

    for (rel, file) in &manifest.files {
        let path = dir.join(rel);
        match file.kind.as_str() {
            #[cfg(unix)]
            "file" if file.executable => {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))?;
            }
            #[cfg(unix)]
            "link" => {
                if let (Some(target), Err(_)) = (&file.target, std::fs::symlink_metadata(&path)) {
                    if let Some(parent) = path.parent() {
                        std::fs::create_dir_all(parent)?;
                    }
                    std::os::unix::fs::symlink(target, &path)?;
                }
            }
            _ => {}
        }
    }

    let java = if cfg!(target_os = "macos") {
        dir.join("jre.bundle/Contents/Home/bin/java")
    } else if cfg!(windows) {
        dir.join("bin/javaw.exe")
    } else {
        dir.join("bin/java")
    };
    Ok(java)
}
