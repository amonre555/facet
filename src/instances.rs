//! Les instances : chacune a son nom, sa version, son loader, ses mods et son propre dossier
//! de jeu (mondes, options, captures). Tout est rangé dans data/instances/<id>/ avec un
//! fichier instance.json qui décrit l'instance.

use crate::data_dir;
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

const FILE: &str = "instance.json";

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct Instance {
    /// Nom du dossier, choisi à la création (ex : "survie", "survie-2")
    pub id: String,
    pub name: String,
    pub version: String,
    /// "vanilla" ou "fabric"
    pub loader: String,
    /// Mods Modrinth (slugs), utilisés seulement avec Fabric
    pub mods: Vec<String>,
    /// Mods de la liste mis en pause : ni téléchargés ni chargés au lancement
    pub disabled: Vec<String>,
    /// Mémoire propre à l'instance (sinon : réglage global)
    pub ram_mb: Option<u32>,
    pub created: u64,
    pub last_played: Option<u64>,
    pub playtime_secs: u64,
    /// Icône choisie : "island:<graine>", "block:<herbe|minerai|roche>", une image en data URL, ou vide
    pub icon: Option<String>,
    /// Arguments Java en plus (ex : "-XX:+UseZGC"), séparés par des espaces
    pub jvm_args: String,
    /// Exécutable Java à utiliser à la place de celui de Mojang
    pub java_path: Option<String>,
    /// Taille de la fenêtre du jeu au lancement
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fullscreen: bool,
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn root() -> PathBuf {
    data_dir().join("instances")
}

/// Un id ne doit jamais sortir du dossier des instances (pas de "..", pas de "/").
fn check_id(id: &str) -> Result<()> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && !id.starts_with('.');
    if !ok {
        bail!("invalid instance id: {id}");
    }
    Ok(())
}

pub fn dir(id: &str) -> Result<PathBuf> {
    check_id(id)?;
    Ok(root().join(id))
}

/// "Créatif moddé !" -> "creatif-modde"
fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_lowercase().chars() {
        let c = match c {
            'à' | 'â' | 'ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'î' | 'ï' => 'i',
            'ô' | 'ö' => 'o',
            'ù' | 'û' | 'ü' => 'u',
            'ç' => 'c',
            c => c,
        };
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let out: String = out.trim_matches('-').chars().take(32).collect();
    if out.is_empty() { "instance".into() } else { out }
}

/// Une instance, lue sur le disque.
pub fn get(id: &str) -> Result<Instance> {
    read(id)
}

fn read(id: &str) -> Result<Instance> {
    let path = dir(id)?.join(FILE);
    let mut inst: Instance = serde_json::from_slice(&std::fs::read(&path)?)
        .with_context(|| format!("cannot read {}", path.display()))?;
    inst.id = id.to_string(); // le dossier fait foi
    Ok(inst)
}

fn write(inst: &Instance) -> Result<()> {
    let d = dir(&inst.id)?;
    std::fs::create_dir_all(&d)?;
    std::fs::write(d.join(FILE), serde_json::to_vec_pretty(inst)?)?;
    Ok(())
}

/// Les anciens dossiers « 26.3-fabric » (avant les instances) deviennent des instances.
fn adopt_legacy_folders() -> Result<()> {
    let Ok(entries) = std::fs::read_dir(root()) else { return Ok(()) };
    for e in entries.flatten() {
        let id = e.file_name().to_string_lossy().to_string();
        if !e.path().is_dir() || e.path().join(FILE).exists() || check_id(&id).is_err() {
            continue;
        }
        let Some((version, loader)) = id.rsplit_once('-') else { continue };
        if loader != "fabric" && loader != "vanilla" {
            continue;
        }
        let pretty = if loader == "fabric" { "Fabric" } else { "Vanilla" };
        write(&Instance {
            id: id.clone(),
            name: format!("{version} {pretty}"),
            version: version.into(),
            loader: loader.into(),
            mods: if loader == "fabric" {
                crate::mods::PERF_PACK.iter().map(|s| s.to_string()).collect()
            } else {
                vec![]
            },
            created: now(),
            ..Default::default()
        })?;
    }
    Ok(())
}

/// Toutes les instances, la plus récemment jouée d'abord.
pub fn list() -> Result<Vec<Instance>> {
    adopt_legacy_folders()?;
    let mut out = Vec::new();
    if let Ok(entries) = std::fs::read_dir(root()) {
        for e in entries.flatten() {
            let id = e.file_name().to_string_lossy().to_string();
            if e.path().join(FILE).exists() {
                match read(&id) {
                    Ok(i) => out.push(i),
                    Err(err) => crate::report::log(format!("instance skipped: {err:#}")),
                }
            }
        }
    }
    out.sort_by(|a, b| {
        b.last_played
            .unwrap_or(0)
            .cmp(&a.last_played.unwrap_or(0))
            .then(b.created.cmp(&a.created))
    });
    Ok(out)
}

/// Crée (id vide) ou met à jour une instance. Renvoie l'instance enregistrée.
pub fn save(mut inst: Instance) -> Result<Instance> {
    inst.name = inst.name.trim().to_string();
    if inst.name.is_empty() {
        bail!("give the instance a name");
    }
    if inst.loader != "fabric" && inst.loader != "vanilla" {
        bail!("unknown loader: {}", inst.loader);
    }
    if inst.icon.as_ref().is_some_and(|i| i.len() > 300_000) {
        bail!("this image is too big for an icon");
    }
    if inst.icon.as_deref() == Some("") {
        inst.icon = None;
    }
    inst.jvm_args = inst.jvm_args.trim().to_string();
    if inst.java_path.as_deref().is_some_and(|p| p.trim().is_empty()) {
        inst.java_path = None;
    }
    if inst.id.is_empty() {
        // nouvelle instance : un dossier libre dérivé du nom
        let base = slug(&inst.name);
        let mut id = base.clone();
        let mut n = 2;
        while root().join(&id).exists() {
            id = format!("{base}-{n}");
            n += 1;
        }
        inst.id = id;
        inst.created = now();
        inst.last_played = None;
        inst.playtime_secs = 0;
    } else {
        // mise à jour : on garde les statistiques enregistrées
        if let Ok(old) = read(&inst.id) {
            inst.created = old.created;
            inst.last_played = old.last_played;
            inst.playtime_secs = old.playtime_secs;
        } else if inst.created == 0 {
            inst.created = now();
        }
    }
    write(&inst)?;
    Ok(inst)
}

/// Supprime une instance en la déplaçant dans data/trash/ (rien n'est effacé pour de bon).
pub fn delete(id: &str) -> Result<PathBuf> {
    let from = dir(id)?;
    if !from.exists() {
        bail!("instance not found: {id}");
    }
    let trash = data_dir().join("trash");
    std::fs::create_dir_all(&trash)?;
    let to = trash.join(format!("{id}-{}", now()));
    std::fs::rename(&from, &to)?;
    Ok(to)
}

/// Ajoute une session de jeu au compteur de l'instance.
pub fn record_play(id: &str, secs: u64) -> Result<()> {
    let mut inst = read(id)?;
    inst.playtime_secs += secs;
    inst.last_played = Some(now());
    write(&inst)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs() {
        assert_eq!(slug("Créatif moddé !"), "creatif-modde");
        assert_eq!(slug("  ##  "), "instance");
        assert_eq!(slug("Survie 26.3"), "survie-26-3");
    }

    #[test]
    fn full_cycle_on_disk() {
        let tmp = std::env::temp_dir().join(format!("facet-test-{}", now()));
        std::fs::create_dir_all(tmp.join("instances/26.3-fabric/saves")).unwrap();
        crate::set_data_dir(tmp.clone());

        // l'ancien dossier est adopté
        let all = list().unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].name, "26.3 Fabric");

        // création : id dérivé du nom, puis doublon -> suffixe
        let a = save(Instance { name: "Créatif moddé".into(), version: "26.3".into(), loader: "fabric".into(), ..Default::default() }).unwrap();
        let b = save(Instance { name: "Créatif moddé".into(), version: "26.3".into(), loader: "vanilla".into(), ..Default::default() }).unwrap();
        assert_eq!(a.id, "creatif-modde");
        assert_eq!(b.id, "creatif-modde-2");

        // le temps de jeu survit à une modification
        record_play(&a.id, 90).unwrap();
        let edited = save(Instance { name: "Créatif".into(), playtime_secs: 0, ..a.clone() }).unwrap();
        assert_eq!(edited.playtime_secs, 90);
        assert_eq!(list().unwrap()[0].id, a.id); // la plus récemment jouée en premier

        // suppression = déplacement dans la corbeille, les mondes ne sont pas perdus
        let gone = delete("26.3-fabric").unwrap();
        assert!(gone.join("saves").exists());
        assert_eq!(list().unwrap().len(), 2);

        assert!(save(Instance { name: " ".into(), loader: "fabric".into(), ..Default::default() }).is_err());
        let _ = std::fs::remove_dir_all(tmp);
    }

    #[test]
    fn ids_cannot_escape() {
        assert!(check_id("../x").is_err());
        assert!(check_id("a/b").is_err());
        assert!(check_id(".cache").is_err());
        assert!(check_id("26.3-fabric").is_ok());
    }
}
