//! Forge et NeoForge : contrairement à Fabric, ils passent par un installateur Java qui génère
//! des fichiers (librairies patchées). On le lance une fois, sans interface (`--installClient`),
//! dans notre dossier de données, rangé comme un « .minecraft » ; il écrit alors
//! versions/<id>/<id>.json, qu'on fusionne avec la version vanilla comme pour Fabric.

use crate::download::{Job, download_all};
use crate::loader::Loader;
use crate::mojang::{Arguments, Library, VersionJson};
use anyhow::{Context, Result, bail};
use serde::Deserialize;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Command, Stdio};

const NEOFORGE_MAVEN: &str = "https://maven.neoforged.net/releases/net/neoforged/neoforge";
const FORGE_MAVEN: &str = "https://maven.minecraftforge.net/net/minecraftforge/forge";

/// Le profil écrit par l'installateur (il hérite de la version vanilla).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Profile {
    id: String,
    main_class: String,
    #[serde(default)]
    arguments: Option<Arguments>,
    libraries: Vec<Library>,
}

/// "groupe:artefact[:classifieur]" sans la version, pour repérer les doublons avec vanilla.
fn key(name: &str) -> String {
    let p: Vec<&str> = name.split(':').collect();
    match p.as_slice() {
        [g, a, _, c, ..] => format!("{g}:{a}:{c}"),
        [g, a, ..] => format!("{g}:{a}"),
        _ => name.to_string(),
    }
}

/// Préfixe des versions NeoForge pour un jeu : 1.21.1 -> "21.1.", 1.21 -> "21.0.", 26.3 -> "26.3.0."
fn neoforge_prefix(game: &str) -> String {
    let parts: Vec<&str> = game.split('.').collect();
    match parts.as_slice() {
        ["1", minor] => format!("{minor}.0."),
        ["1", minor, patch] => format!("{minor}.{patch}."),
        [year, drop] => format!("{year}.{drop}.0."),
        [year, drop, patch] => format!("{year}.{drop}.{patch}."),
        _ => format!("{game}."),
    }
}

/// Version du loader à installer pour ce jeu : la recommandée (Forge) ou la dernière stable (NeoForge).
pub async fn loader_version(client: &reqwest::Client, game: &str, loader: &str) -> Result<String> {
    match loader {
        "neoforge" => {
            #[derive(Deserialize)]
            struct Versions {
                versions: Vec<String>,
            }
            let list: Versions = client
                .get("https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge")
                .send()
                .await?
                .error_for_status()
                .context("NeoForge is not responding")?
                .json()
                .await?;
            let prefix = neoforge_prefix(game);
            let mine: Vec<&String> = list.versions.iter().filter(|v| v.starts_with(&prefix)).collect();
            mine.iter()
                .rev()
                .find(|v| !v.contains("beta") && !v.contains("alpha"))
                .or(mine.last())
                .map(|v| v.to_string())
                .with_context(|| format!("NeoForge is not available (yet) for {game}"))
        }
        "forge" => {
            #[derive(Deserialize)]
            struct Promos {
                promos: std::collections::HashMap<String, String>,
            }
            let p: Promos = client
                .get("https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json")
                .send()
                .await?
                .error_for_status()
                .context("Forge is not responding")?
                .json()
                .await?;
            p.promos
                .get(&format!("{game}-recommended"))
                .or_else(|| p.promos.get(&format!("{game}-latest")))
                .cloned()
                .with_context(|| format!("Forge is not available for {game}"))
        }
        other => bail!("{other} has no installer"),
    }
}

/// Lance l'installateur si besoin, puis fusionne son profil avec la version vanilla.
pub async fn apply(client: &reqwest::Client, root: &Path, java: &Path, mut vanilla: VersionJson, loader: Loader) -> Result<VersionJson> {
    let game = vanilla.id.clone();
    let v = loader_version(client, &game, loader.id()).await?;
    let (id, url) = match loader {
        Loader::NeoForge => (format!("neoforge-{v}"), format!("{NEOFORGE_MAVEN}/{v}/neoforge-{v}-installer.jar")),
        Loader::Forge => (format!("{game}-forge-{v}"), format!("{FORGE_MAVEN}/{game}-{v}/forge-{game}-{v}-installer.jar")),
        _ => bail!("{} has no installer", loader.label()),
    };
    let profile_path = root.join("versions").join(&id).join(format!("{id}.json"));

    if !profile_path.exists() {
        // l'installateur, vérifié avec le .sha1 publié à côté sur le Maven
        let installer = root.join("installers").join(url.rsplit('/').next().unwrap_or("installer.jar"));
        let sha1 = client.get(format!("{url}.sha1")).send().await?.error_for_status()?.text().await?;
        download_all(
            client,
            &format!("{} installer", loader.label()),
            vec![Job { url: url.clone(), path: installer.clone(), sha1: sha1.trim().to_string(), size: None }],
        )
        .await?;

        // il exige un launcher_profiles.json dans le dossier cible, comme dans un .minecraft
        let profiles = root.join("launcher_profiles.json");
        if !profiles.exists() {
            std::fs::write(&profiles, r#"{"profiles":{}}"#)?;
        }
        crate::report::log(format!("Installing {} {v} (this takes a minute the first time)…", loader.label()));
        let root_abs = std::fs::canonicalize(root)?;
        let java = std::fs::canonicalize(java).with_context(|| format!("Java not found: {}", java.display()))?;
        let mut child = Command::new(&java)
            .arg("-jar")
            .arg(std::fs::canonicalize(&installer)?)
            .arg("--installClient")
            .arg(&root_abs)
            .current_dir(&root_abs)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .context("cannot start the installer")?;
        // le journal de l'installateur, en résumé (il est très bavard)
        let stdout = child.stdout.take().unwrap();
        let reader = std::thread::spawn(move || {
            let mut last = Vec::new();
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if line.contains("Downloading") || line.contains("Processor") || line.contains("Successfully") {
                    crate::report::log(format!("  {}", line.trim()));
                }
                last.push(line);
                if last.len() > 30 {
                    last.remove(0);
                }
            }
            last
        });
        let status = tokio::task::spawn_blocking(move || child.wait()).await??;
        let tail = reader.join().unwrap_or_default();
        if !status.success() || !profile_path.exists() {
            for line in tail.iter().rev().take(8).rev() {
                crate::report::log(format!("  {line}"));
            }
            bail!("the {} installer failed ({status})", loader.label());
        }
    }

    let profile: Profile = serde_json::from_slice(&std::fs::read(&profile_path)?)
        .with_context(|| format!("cannot read {}", profile_path.display()))?;
    crate::report::log(format!("{} {v}", loader.label()));

    // librairies du loader d'abord, puis celles de vanilla qui ne font pas doublon
    let keys: Vec<String> = profile.libraries.iter().map(|l| key(&l.name)).collect();
    vanilla.libraries.retain(|l| !keys.contains(&key(&l.name)));
    let mut libraries = profile.libraries;
    libraries.append(&mut vanilla.libraries);
    vanilla.libraries = libraries;
    vanilla.main_class = profile.main_class;
    vanilla.id = profile.id;
    if let (Some(args), Some(base)) = (profile.arguments, vanilla.arguments.as_mut()) {
        base.jvm.extend(args.jvm);
        base.game.extend(args.game);
    }
    Ok(vanilla)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn neoforge_versions_follow_the_game() {
        assert_eq!(neoforge_prefix("1.21.1"), "21.1.");
        assert_eq!(neoforge_prefix("1.21"), "21.0.");
        assert_eq!(neoforge_prefix("26.3"), "26.3.0.");
        assert_eq!(neoforge_prefix("26.3.1"), "26.3.1.");
    }
}
