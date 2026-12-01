//! Comment le launcher donne des nouvelles : texte dans le terminal pour la CLI,
//! événements envoyés à la fenêtre pour l'interface graphique.

use serde::Serialize;
use std::sync::OnceLock;

#[derive(Serialize, Clone)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Event {
    Log { message: String },
    Progress { label: String, done: usize, total: usize },
    DeviceCode { url: String, code: String },
    Started,
    /// Une ligne écrite par Minecraft (pour le journal, sans toucher à la barre d'état)
    GameLog { line: String },
    /// Le jeu s'est fermé sur une erreur
    Crashed(Crash),
}

/// Ce que l'interface affiche quand le jeu plante.
#[derive(Serialize, Clone)]
pub struct Crash {
    pub code: Option<i32>,
    /// Les dernières lignes du log
    pub log_tail: String,
    /// Le rapport crash-reports/*.txt de Minecraft, s'il en a écrit un
    pub report: Option<String>,
    pub report_path: Option<String>,
}

type Reporter = Box<dyn Fn(Event) + Send + Sync>;
static REPORTER: OnceLock<Reporter> = OnceLock::new();

/// L'interface graphique branche ici sa propre fonction. Sans ça, on écrit dans le terminal.
pub fn set_reporter(f: impl Fn(Event) + Send + Sync + 'static) {
    let _ = REPORTER.set(Box::new(f));
}

fn emit(e: Event) {
    if let Some(r) = REPORTER.get() {
        return r(e);
    }
    match e {
        Event::Log { message } => println!("{message}"),
        Event::Progress { label, done, total } => {
            use std::io::Write;
            print!("\r  {label} : {done}/{total}");
            if done == total {
                println!();
            }
            let _ = std::io::stdout().flush();
        }
        Event::DeviceCode { url, code } => println!("\n  Open {url} and enter the code: {code}\n"),
        Event::Started | Event::GameLog { .. } => {}
        Event::Crashed(c) => match c.report_path {
            Some(path) => println!("\nThe game crashed. Crash report: {path}"),
            None => println!("\nThe game crashed (exit code {:?})", c.code),
        },
    }
}

pub fn log(message: impl Into<String>) {
    emit(Event::Log { message: message.into() });
}
pub fn progress(label: &str, done: usize, total: usize) {
    emit(Event::Progress { label: label.into(), done, total });
}
pub fn device_code(url: &str, code: &str) {
    emit(Event::DeviceCode { url: url.into(), code: code.into() });
}
pub fn started() {
    emit(Event::Started);
}
pub fn game_log(line: String) {
    emit(Event::GameLog { line });
}
pub fn crashed(crash: Crash) {
    emit(Event::Crashed(crash));
}
