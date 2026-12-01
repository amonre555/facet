//! Launcher Minecraft en ligne de commande.
//!
//!   cargo run --release -- list
//!   cargo run --release -- login                      (compte Microsoft)
//!   cargo run --release -- logout
//!   cargo run --release -- launch [version]           (avec le compte connecté)
//!   cargo run --release -- offline [version] [pseudo] (test local, pas de serveurs en ligne)
//!
//! Options de launch/offline : --fabric, --mods a,b,c, --ram 4096

use anyhow::{Context, Result};
use launcher::PlayOptions;

#[tokio::main]
async fn main() -> Result<()> {
    // Arguments positionnels d'un côté, options de l'autre.
    let raw: Vec<String> = std::env::args().skip(1).collect();
    let mut args = Vec::new();
    let mut fabric = false;
    let mut mods: Option<Vec<String>> = None;
    let mut ram_mb = 4096;
    let mut loader: Option<String> = None;
    let mut it = raw.into_iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            "--fabric" => fabric = true,
            "--vanilla" => fabric = false,
            "--mods" => {
                fabric = true;
                let list = it.next().unwrap_or_default();
                mods = Some(list.split(',').filter(|s| !s.is_empty()).map(String::from).collect());
            }
            "--loader" => loader = it.next(),
            "--ram" => ram_mb = it.next().and_then(|r| r.parse().ok()).unwrap_or(ram_mb),
            _ => args.push(a),
        }
    }

    match args.first().map(String::as_str) {
        Some("list") => {
            let list = launcher::versions().await?;
            println!("Latest release: {}", list.latest_release);
            println!("Latest snapshot: {}\n", list.latest_snapshot);
            for v in list.versions.iter().filter(|v| v.kind == "release").take(20) {
                println!("  {}", v.id);
            }
        }
        Some("import") => {
            let path = args.get(1).context("usage: launcher import <file.mrpack>")?;
            let inst = launcher::import_mrpack(std::path::Path::new(path)).await?;
            println!("Imported into \"{}\" ({}) ✔", inst.name, inst.id);
        }
        Some("export") => {
            let (Some(id), Some(out)) = (args.get(1), args.get(2)) else {
                anyhow::bail!("usage: launcher export <instance> <file.mrpack>");
            };
            launcher::export_mrpack(id, std::path::Path::new(out)).await?;
            println!("Exported to {out} ✔");
        }
        Some("login") => println!("Signed in as {} ✔", launcher::login().await?),
        Some("logout") => {
            launcher::logout();
            println!("Signed out.");
        }
        Some(cmd @ ("launch" | "offline")) => {
            launcher::play(PlayOptions {
                version: args.get(1).cloned(),
                fabric,
                loader: loader.clone(),
                mods,
                ram_mb,
                instance: None,
                quick_play: None,
                offline_name: (cmd == "offline")
                    .then(|| args.get(2).cloned().unwrap_or("Player".into())),
            })
            .await?;
        }
        _ => println!(
            "Usage:\n  launcher list\n  launcher login\n  launcher logout\n  launcher launch [version]\n  launcher offline [version] [username]\n  launcher import <file.mrpack>\n  launcher export <instance> <file.mrpack>\n\nlaunch/offline options:\n  --fabric           Fabric + performance pack (Sodium, Lithium…)\n  --loader <name>    vanilla, fabric, quilt, forge or neoforge\n  --mods a,b,c       Fabric + these Modrinth mods (slugs)\n  --ram 4096         Max game memory in MB"
        ),
    }
    Ok(())
}
