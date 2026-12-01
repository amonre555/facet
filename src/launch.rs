//! Construction de la commande `java ...` et lancement du jeu.

use crate::auth::Account;
use crate::mojang::{Arg, Arguments, OneOrMany, VersionJson, rules_allow};
use anyhow::{Context, Result};
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

/// Le processus Minecraft en cours, pour pouvoir l'arrêter depuis l'interface.
static GAME: Mutex<Option<Child>> = Mutex::new(None);
/// Vrai quand c'est le joueur qui a demandé l'arrêt : ce n'est alors pas un crash.
static STOPPED: AtomicBool = AtomicBool::new(false);
/// Lignes de log gardées pour le rapport de crash.
const TAIL: usize = 300;

/// Arrête le jeu en cours. Renvoie false s'il n'y en avait pas.
pub fn stop() -> bool {
    let mut game = GAME.lock().unwrap_or_else(|e| e.into_inner());
    match game.as_mut() {
        Some(child) => {
            STOPPED.store(true, Ordering::SeqCst);
            crate::report::log("Stopping the game…");
            let _ = child.kill();
            true
        }
        None => false,
    }
}

/// Lit la sortie du jeu ligne par ligne : vers le journal de Facet, le terminal, et la fin gardée pour un crash.
fn pipe(out: impl Read + Send + 'static, tail: Arc<Mutex<VecDeque<String>>>) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        for line in BufReader::new(out).lines().map_while(|l| l.ok()) {
            let _ = writeln!(std::io::stdout(), "{line}");
            {
                let mut t = tail.lock().unwrap_or_else(|e| e.into_inner());
                if t.len() == TAIL {
                    t.pop_front();
                }
                t.push_back(line.clone());
            }
            crate::report::game_log(line);
        }
    })
}

/// Le rapport de crash écrit par Minecraft pendant cette partie, s'il y en a un.
fn crash_report(game_dir: &Path, since: SystemTime) -> Option<(PathBuf, String)> {
    let newest = std::fs::read_dir(game_dir.join("crash-reports"))
        .ok()?
        .filter_map(|e| e.ok())
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .filter(|(t, p)| *t >= since && p.extension().is_some_and(|x| x == "txt"))
        .max_by_key(|(t, _)| *t)?
        .1;
    let text = std::fs::read_to_string(&newest).ok()?;
    Some((newest, text))
}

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

pub fn run(
    root: &Path,
    game_dir: &Path,
    game_assets: &Path,
    java: &Path,
    version: &VersionJson,
    classpath: &[PathBuf],
    account: &Account,
    ram_mb: u32,
    jvm_extra: &[String],
    extra_args: &[String],
) -> Result<()> {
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
        // anciennes versions
        ("auth_session", format!("token:{}:{}", account.access_token, account.uuid)),
        ("user_properties", "{}".into()),
        ("game_assets", game_assets.display().to_string()),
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
        ("launcher_name", "facet".into()),
        ("launcher_version", "0.1".into()),
        ("classpath", cp),
    ]);

    // Réglages JVM par défaut orientés performance.
    let java = std::fs::canonicalize(java).with_context(|| format!("Java not found: {}", java.display()))?;
    let mut cmd = Command::new(&java);
    cmd.arg(format!("-Xmx{ram_mb}M"));
    cmd.args([
        "-XX:+UseG1GC",
        "-XX:MaxGCPauseMillis=50",
        "-XX:+ParallelRefProcEnabled",
        "-XX:+AlwaysPreTouch",
    ]);
    // avant 1.13 : pas d'arguments JVM dans le JSON, et ceux du jeu tiennent en une chaîne
    let legacy;
    let args = match &version.arguments {
        Some(a) => a,
        None => {
            let plain = |s: &str| Arg::Plain(s.to_string());
            legacy = Arguments {
                jvm: vec![plain("-Djava.library.path=${natives_directory}"), plain("-cp"), plain("${classpath}")],
                game: version
                    .minecraft_arguments
                    .as_deref()
                    .unwrap_or_default()
                    .split_whitespace()
                    .map(plain)
                    .collect(),
            };
            &legacy
        }
    };
    cmd.args(jvm_extra);
    cmd.args(expand(&args.jvm, &vars));
    cmd.arg(&version.main_class);
    cmd.args(expand(&args.game, &vars));
    cmd.args(extra_args);
    cmd.current_dir(&game_dir);

    crate::report::log(format!("Java : {}", java.display()));
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let since = SystemTime::now() - Duration::from_secs(2);
    let mut child = cmd.spawn().with_context(|| {
        if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
            format!("cannot start {} (old versions need Rosetta: softwareupdate --install-rosetta)", java.display())
        } else {
            format!("cannot start {}", java.display())
        }
    })?;
    let tail = Arc::new(Mutex::new(VecDeque::with_capacity(TAIL)));
    let readers = [
        child.stdout.take().map(|o| pipe(o, tail.clone())),
        child.stderr.take().map(|e| pipe(e, tail.clone())),
    ];
    STOPPED.store(false, Ordering::SeqCst);
    *GAME.lock().unwrap_or_else(|e| e.into_inner()) = Some(child);

    // on attend la fin du jeu sans garder le verrou, pour que « Arrêter » puisse le prendre
    let status = loop {
        {
            let mut game = GAME.lock().unwrap_or_else(|e| e.into_inner());
            let child = game.as_mut().expect("game process");
            if let Some(status) = child.try_wait()? {
                game.take();
                break status;
            }
        }
        std::thread::sleep(Duration::from_millis(250));
    };
    for r in readers.into_iter().flatten() {
        let _ = r.join();
    }

    if STOPPED.load(Ordering::SeqCst) {
        crate::report::log("Game stopped");
    } else if status.success() {
        crate::report::log(format!("Game closed ({status})"));
    } else {
        crate::report::log(format!("The game crashed ({status})"));
        let log_tail = tail.lock().unwrap_or_else(|e| e.into_inner()).iter().cloned().collect::<Vec<_>>().join("\n");
        let report = crash_report(&game_dir, since);
        crate::report::crashed(crate::report::Crash {
            code: status.code(),
            log_tail,
            report_path: report.as_ref().map(|(p, _)| p.display().to_string()),
            report: report.map(|(_, t)| t),
        });
    }
    Ok(())
}
