//! Construction de la commande `java ...` et lancement du jeu.

use crate::auth::Account;
use crate::mojang::{Arg, OneOrMany, VersionJson, rules_allow};
use anyhow::{Context, Result};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Applique les règles et remplace les `${variables}`.
fn expand(args: &[Arg], vars: &HashMap<&str, String>) -> Vec<String> {
    let mut out = Vec::new();
    for arg in args {
        let values: Vec<&String> = match arg {
            Arg::Plain(s) => vec![s],
            Arg::Conditional { rules, value } => {
                if !rules_allow(Some(rules)) {
                    continue;
                }
                match value {
                    OneOrMany::One(s) => vec![s],
                    OneOrMany::Many(v) => v.iter().collect(),
                }
            }
        };
        for v in values {
            let mut s = v.clone();
            for (k, val) in vars {
                s = s.replace(&format!("${{{k}}}"), val);
            }
            out.push(s);
        }
    }
    out
}

pub fn run(root: &Path, game_dir: &Path, java: &Path, version: &VersionJson, classpath: &[PathBuf], account: &Account, ram_mb: u32) -> Result<()> {
    let root = std::fs::canonicalize(root)?;
    std::fs::create_dir_all(game_dir)?;
    let game_dir = std::fs::canonicalize(game_dir)?;
    let natives_dir = root.join("versions").join(&version.id).join("natives");
    std::fs::create_dir_all(&natives_dir)?;

    let sep = if cfg!(windows) { ";" } else { ":" };
    let cp = classpath
        .iter()
        .map(|p| root.join(p.strip_prefix("data").unwrap_or(p)).display().to_string())
        .collect::<Vec<_>>()
        .join(sep);

    let vars: HashMap<&str, String> = HashMap::from([
        ("auth_player_name", account.name.clone()),
        ("auth_uuid", account.uuid.clone()),
        ("auth_access_token", account.access_token.clone()),
        ("auth_xuid", account.xuid.clone()),
        ("clientid", "0".into()),
        ("user_type", account.user_type.into()),
        ("version_name", version.id.clone()),
        ("version_type", version.kind.clone()),
        ("game_directory", game_dir.display().to_string()),
        ("assets_root", root.join("assets").display().to_string()),
        ("assets_index_name", version.asset_index.id.clone().unwrap_or(version.assets.clone())),
        ("natives_directory", natives_dir.display().to_string()),
        ("library_directory", root.join("libraries").display().to_string()),
        ("classpath_separator", sep.into()),
        ("launcher_name", "pioche".into()),
        ("launcher_version", "0.1".into()),
        ("classpath", cp),
    ]);

    // Réglages JVM par défaut orientés performance.
    let java = std::fs::canonicalize(java).with_context(|| format!("java introuvable : {}", java.display()))?;
    let mut cmd = Command::new(&java);
    cmd.arg(format!("-Xmx{ram_mb}M"));
    cmd.args([
        "-XX:+UseG1GC",
        "-XX:MaxGCPauseMillis=50",
        "-XX:+ParallelRefProcEnabled",
        "-XX:+AlwaysPreTouch",
    ]);
    cmd.args(expand(&version.arguments.jvm, &vars));
    cmd.arg(&version.main_class);
    cmd.args(expand(&version.arguments.game, &vars));
    cmd.current_dir(&game_dir);

    crate::report::log(format!("Java : {}", java.display()));
    let status = cmd.status().with_context(|| format!("impossible de lancer {}", java.display()))?;
    crate::report::log(format!("Le jeu s'est fermé ({status})"));
    Ok(())
}
