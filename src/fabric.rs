//! Fabric : un « profil » JSON qui hérite de la version vanilla.
//! On récupère le profil, puis on le fusionne avec le JSON vanilla :
//! librairies Fabric en plus, classe principale remplacée, arguments ajoutés.

use crate::download::fetch_json_cached;
use crate::mojang::{Arguments, Artifact, Library, LibraryDownloads, VersionJson};
use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::Value;
use std::path::Path;

const META: &str = "https://meta.fabricmc.net/v2";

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
pub(crate) async fn latest_loader(client: &reqwest::Client, game: &str) -> Result<String> {
    let list: Vec<Value> = client
        .get(format!("{META}/versions/loader/{game}"))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let pick = list
        .iter()
        .find(|v| v["loader"]["stable"] == true)
        .or(list.first())
        .with_context(|| format!("Fabric is not available (yet) for {game}"))?;
    Ok(pick["loader"]["version"].as_str().context("invalid Fabric response")?.into())
}

pub async fn apply(client: &reqwest::Client, root: &Path, mut vanilla: VersionJson) -> Result<VersionJson> {
    let game = vanilla.id.clone();
    let loader = latest_loader(client, &game).await?;
    let id = format!("fabric-loader-{loader}-{game}");
    let profile: Profile = fetch_json_cached(
        client,
        &format!("{META}/versions/loader/{game}/{loader}/profile/json"),
        &root.join("versions").join(&id).join(format!("{id}.json")),
        None,
    )
    .await?;
    crate::report::log(format!("Fabric {loader}"));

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
