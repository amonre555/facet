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
        Event::DeviceCode { url, code } => println!("\n  Ouvre {url} et entre le code : {code}\n"),
        Event::Started => {}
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
