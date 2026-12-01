//! Fabric et Quilt : un « profil » JSON qui hérite de la version vanilla (même format pour les deux).
//! On récupère le profil, puis on le fusionne avec le JSON vanilla :
//! librairies Fabric en plus, classe principale remplacée, arguments ajoutés.

use crate::download::fetch_json_cached;
use crate::mojang::{Arguments, Artifact, Library, LibraryDownloads, VersionJson};
use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::Value;
use std::path::Path;

/// Fabric ou Quilt : seuls le serveur de métadonnées et le nom changent.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Flavor {
    Fabric,
    Quilt,
}

impl Flavor {
    fn meta(self) -> &'static str {
        match self {
            Flavor::Fabric => "https://meta.fabricmc.net/v2",
            Flavor::Quilt => "https://meta.quiltmc.org/v3",
        }
    }
    fn name(self) -> &'static str {
        match self {
            Flavor::Fabric => "Fabric",
            Flavor::Quilt => "Quilt",
        }
    }
    fn prefix(self) -> &'static str {
        match self {
            Flavor::Fabric => "fabric-loader",
            Flavor::Quilt => "quilt-loader",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Profile {
    main_class: String,
    arguments: Option<Arguments>,
    libraries: Vec<FabricLibrary>,
}

#[derive(Deserialize)]
struct FabricLibrary {
    name: String,
    url: String,
    sha1: Option<String>,
    size: Option<u64>,
}

/// "groupe:artefact" (sans la version), pour repérer les doublons avec vanilla.
fn key(name: &str) -> String {
    let p: Vec<&str> = name.split(':').collect();
    match p.as_slice() {
        [g, a, _, c, ..] => format!("{g}:{a}:{c}"),
        [g, a, ..] => format!("{g}:{a}"),
        _ => name.to_string(),
    }
}

/// Dernière version stable du loader Fabric pour cette version du jeu.
pub(crate) async fn latest_loader(client: &reqwest::Client, game: &str, flavor: Flavor) -> Result<String> {
    let list: Vec<Value> = client
        .get(format!("{}/versions/loader/{game}", flavor.meta()))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let version = |v: &Value| v["loader"]["version"].as_str().unwrap_or_default().to_string();
    let pick = match flavor {
        // Fabric marque ses versions « stable », la plus récente d'abord
        Flavor::Fabric => list.iter().find(|v| v["loader"]["stable"] == true).or(list.first()).map(version),
        // Quilt : pas de marque et liste dans le désordre, on prend la plus haute hors bêta
        Flavor::Quilt => {
            let mut all: Vec<String> = list.iter().map(version).filter(|v| !v.is_empty()).collect();
            all.sort_by_key(|v| semver_key(v));
            all.iter().rev().find(|v| !v.contains('-')).or(all.last()).cloned()
        }
    };
    pick.filter(|v| !v.is_empty()).with_context(|| format!("{} is not available (yet) for {game}", flavor.name()))
}

/// "0.31.0-beta.6" -> (0, 31, 0, 0, 6) ; une version finale passe après ses bêtas.
fn semver_key(v: &str) -> (u32, u32, u32, u32, u32) {
    let (main, pre) = v.split_once('-').map_or((v, None), |(m, p)| (m, Some(p)));
    let n: Vec<u32> = main.split('.').map(|x| x.parse().unwrap_or(0)).collect();
    let pre_n = pre.and_then(|p| p.rsplit('.').next()).and_then(|x| x.parse().ok()).unwrap_or(0);
    (n.first().copied().unwrap_or(0), n.get(1).copied().unwrap_or(0), n.get(2).copied().unwrap_or(0), u32::from(pre.is_none()), pre_n)
}

pub async fn apply(client: &reqwest::Client, root: &Path, mut vanilla: VersionJson, flavor: Flavor) -> Result<VersionJson> {
    let game = vanilla.id.clone();
    let loader = latest_loader(client, &game, flavor).await?;
    let id = format!("{}-{loader}-{game}", flavor.prefix());
    let profile: Profile = fetch_json_cached(
        client,
        &format!("{}/versions/loader/{game}/{loader}/profile/json", flavor.meta()),
        &root.join("versions").join(&id).join(format!("{id}.json")),
        None,
    )
    .await?;
    crate::report::log(format!("{} {loader}", flavor.name()));

    // Les librairies Fabric remplacent celles de vanilla qui ont le même nom (ex : ASM).
    let fabric_keys: Vec<String> = profile.libraries.iter().map(|l| key(&l.name)).collect();
    vanilla.libraries.retain(|l| !fabric_keys.contains(&key(&l.name)));

    let mut libraries = Vec::new();
    for l in profile.libraries {
        let path = crate::maven_path(&l.name);
        let url = format!("{}{}", l.url, path);
        // Le loader et « intermediary » n'ont pas de SHA1 dans le profil : Maven publie un fichier .sha1.
        let sha1 = match l.sha1 {
            Some(h) => h,
            None => client
                .get(format!("{url}.sha1"))
                .send()
                .await?
                .error_for_status()?
                .text()
                .await?
                .trim()
                .to_string(),
        };
        libraries.push(Library {
                downloads: Some(LibraryDownloads {
                    artifact: Some(Artifact {
                        id: None,
                        url,
                        path: Some(path),
                        sha1,
                        size: l.size,
                    }),
                    classifiers: None,
                }),
                name: l.name,
                rules: None,
                natives: None,
                extract: None,
        });
    }
    libraries.append(&mut vanilla.libraries);
    vanilla.libraries = libraries;

    vanilla.main_class = profile.main_class;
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
    fn quilt_versions_sort_like_semver() {
        let mut v = vec!["0.24.0", "0.31.0-beta.6", "0.30.2", "0.31.0-beta.10", "0.30.10"];
        v.sort_by_key(|x| semver_key(x));
        assert_eq!(v, ["0.24.0", "0.30.2", "0.30.10", "0.31.0-beta.6", "0.31.0-beta.10"]);
    }
}
