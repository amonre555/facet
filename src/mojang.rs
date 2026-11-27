//! Les formats JSON publiés par Mojang (manifeste, version, assets)
//! et l'évaluation des « rules » (quelle librairie/argument pour quel OS).

use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;

pub const MANIFEST_URL: &str =
    "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
pub const RESOURCES_URL: &str = "https://resources.download.minecraft.net";

// ---------- Manifeste : la liste de toutes les versions ----------

#[derive(Deserialize)]
pub struct Manifest {
    pub latest: Latest,
    pub versions: Vec<ManifestEntry>,
}

#[derive(Deserialize)]
pub struct Latest {
    pub release: String,
    pub snapshot: String,
}

#[derive(Deserialize)]
pub struct ManifestEntry {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub url: String,
    pub sha1: String,
}

// ---------- Le JSON d'une version précise ----------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionJson {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub main_class: String,
    pub asset_index: Artifact,
    pub assets: String,
    pub downloads: VersionDownloads,
    pub libraries: Vec<Library>,
    pub arguments: Arguments,
    pub java_version: Option<JavaVersion>,
}

/// Un fichier téléchargeable, avec son hash SHA1 pour vérifier l'intégrité.
#[derive(Deserialize, Clone)]
pub struct Artifact {
    pub id: Option<String>,
    pub path: Option<String>,
    pub url: String,
    pub sha1: String,
    pub size: Option<u64>,
}

#[derive(Deserialize)]
pub struct VersionDownloads {
    pub client: Artifact,
}

#[derive(Deserialize)]
pub struct Library {
    pub name: String,
    pub downloads: Option<LibraryDownloads>,
    pub rules: Option<Vec<Rule>>,
}

#[derive(Deserialize)]
pub struct LibraryDownloads {
    pub artifact: Option<Artifact>,
}

#[derive(Deserialize)]
pub struct Arguments {
    pub game: Vec<Arg>,
    pub jvm: Vec<Arg>,
}

/// Un argument est soit une simple chaîne, soit une valeur conditionnée par des règles.
#[derive(Deserialize)]
#[serde(untagged)]
pub enum Arg {
    Plain(String),
    Conditional { rules: Vec<Rule>, value: OneOrMany },
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum OneOrMany {
    One(String),
    Many(Vec<String>),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JavaVersion {
    pub component: Option<String>,
    #[allow(dead_code)]
    pub major_version: u32,
}

#[derive(Deserialize)]
pub struct AssetIndex {
    pub objects: HashMap<String, AssetObject>,
}

#[derive(Deserialize)]
pub struct AssetObject {
    pub hash: String,
    pub size: u64,
}

// ---------- Les règles ----------

#[derive(Deserialize)]
pub struct Rule {
    pub action: String,
    pub os: Option<OsRule>,
    /// Ex : {"is_demo_user": true}. On n'active aucune « feature » pour l'instant.
    pub features: Option<HashMap<String, Value>>,
}

#[derive(Deserialize)]
pub struct OsRule {
    pub name: Option<String>,
    pub arch: Option<String>,
}

/// Le nom d'OS tel que Mojang l'écrit dans ses JSON.
pub fn current_os() -> &'static str {
    match std::env::consts::OS {
        "macos" => "osx",
        "windows" => "windows",
        _ => "linux",
    }
}

fn rule_matches(rule: &Rule) -> bool {
    if let Some(os) = &rule.os {
        if let Some(name) = &os.name {
            if name != current_os() {
                return false;
            }
        }
        if let Some(arch) = &os.arch {
            // Mojang n'utilise que "x86" (= 32 bits) ici.
            if arch == "x86" && std::env::consts::ARCH != "x86" {
                return false;
            }
        }
    }
    if let Some(features) = &rule.features {
        // Toutes nos features valent `false` : la règle ne s'applique que si elle les demande à false.
        if features.values().any(|v| v != &Value::Bool(false)) {
            return false;
        }
    }
    true
}

/// Sans règles : autorisé. Avec règles : interdit par défaut, la dernière règle qui matche décide.
pub fn rules_allow(rules: Option<&[Rule]>) -> bool {
    let Some(rules) = rules else { return true };
    let mut allowed = false;
    for rule in rules {
        if rule_matches(rule) {
            allowed = rule.action == "allow";
        }
    }
    allowed
}
