//! Connexion avec un compte Microsoft.
//!
//! La chaîne complète :
//!   1. Microsoft (code d'appareil)  -> jeton Microsoft + refresh token
//!   2. Xbox Live                    -> jeton XBL + « user hash » (uhs)
//!   3. XSTS                         -> jeton XSTS pour les services Minecraft
//!   4. Minecraft services           -> jeton Minecraft (valable ~24 h)
//!   5. Profil Minecraft             -> pseudo + UUID (prouve que le compte possède le jeu)
//!
//! On garde le refresh token sur disque : l'utilisateur ne se reconnecte pas à chaque lancement.

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const MS_DEVICE_CODE: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode";
const MS_TOKEN: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/token";
const XBL_AUTH: &str = "https://user.auth.xboxlive.com/user/authenticate";
const XSTS_AUTH: &str = "https://xsts.auth.xboxlive.com/xsts/authorize";
const MC_LOGIN: &str = "https://api.minecraftservices.com/authentication/login_with_xbox";
const MC_PROFILE: &str = "https://api.minecraftservices.com/minecraft/profile";
const SCOPE: &str = "XboxLive.signin offline_access";

/// Ce dont le jeu a besoin pour démarrer.
pub struct Account {
    pub name: String,
    pub uuid: String,
    pub access_token: String,
    pub xuid: String,
    pub user_type: &'static str,
}

impl Account {
    /// Compte local de test : pas de serveurs en ligne.
    pub fn offline(name: &str) -> Self {
        let h = crate::download::sha1_hex(format!("OfflinePlayer:{name}").as_bytes());
        Account {
            name: name.into(),
            uuid: format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32]),
            access_token: "0".into(),
            xuid: "0".into(),
            user_type: "legacy",
        }
    }
}

/// Ce qu'on enregistre dans data/account.json.
#[derive(Serialize, Deserialize)]
struct Saved {
    refresh_token: String,
    name: String,
    uuid: String,
    xuid: String,
    mc_token: String,
    mc_expires_at: u64,
}

impl From<&Saved> for Account {
    fn from(s: &Saved) -> Self {
        Account {
            name: s.name.clone(),
            uuid: s.uuid.clone(),
            access_token: s.mc_token.clone(),
            xuid: s.xuid.clone(),
            user_type: "msa",
        }
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs()
}

// ---------- Étape 1 : Microsoft ----------

#[derive(Deserialize)]
struct DeviceCode {
    device_code: String,
    user_code: String,
    verification_uri: String,
    expires_in: u64,
    interval: u64,
}

#[derive(Deserialize)]
struct MsToken {
    access_token: String,
    refresh_token: String,
}

/// Connexion interactive : l'utilisateur va sur microsoft.com/link et tape un code.
async fn ms_device_login(client: &reqwest::Client, client_id: &str) -> Result<MsToken> {
    let dc: DeviceCode = client
        .post(MS_DEVICE_CODE)
        .form(&[("client_id", client_id), ("scope", SCOPE)])
        .send()
        .await?
        .error_for_status()
        .context("Microsoft rejected the request (correct client ID? \"public client flows\" enabled?)")?
        .json()
        .await?;

    crate::report::device_code(&dc.verification_uri, &dc.user_code);
    let _ = open_browser(&dc.verification_uri);

    let deadline = now() + dc.expires_in;
    let mut interval = dc.interval.max(1);
    while now() < deadline {
        tokio::time::sleep(Duration::from_secs(interval)).await;
        let resp: Value = client
            .post(MS_TOKEN)
            .form(&[
                ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
                ("client_id", client_id),
                ("device_code", &dc.device_code),
            ])
            .send()
            .await?
            .json()
            .await?;
        match resp["error"].as_str() {
            None => return Ok(serde_json::from_value(resp)?),
            Some("authorization_pending") => {}
            Some("slow_down") => interval += 5,
            Some("authorization_declined") => bail!("sign-in declined"),
            Some("expired_token") => bail!("the code expired, please sign in again"),
            Some(e) => bail!("Microsoft error: {e} ({})", resp["error_description"]),
        }
    }
    bail!("the code expired, please sign in again")
}

/// Début du message quand la session Microsoft n'est plus valable : l'interface le reconnaît
/// pour proposer de se reconnecter.
pub const SESSION_EXPIRED: &str = "Microsoft session expired";

async fn ms_refresh(client: &reqwest::Client, client_id: &str, refresh_token: &str) -> Result<MsToken> {
    let resp = client
        .post(MS_TOKEN)
        .form(&[
            ("grant_type", "refresh_token"),
            ("client_id", client_id),
            ("refresh_token", refresh_token),
            ("scope", SCOPE),
        ])
        .send()
        .await
        .context("cannot reach Microsoft, check your internet connection")?;
    // 400/401 : jeton révoqué (mot de passe changé, accès retiré, plus de 90 jours sans jouer…)
    if matches!(resp.status().as_u16(), 400 | 401) {
        bail!("{SESSION_EXPIRED}: sign in again");
    }
    resp.error_for_status()
        .context("Microsoft refused to refresh the session")?
        .json()
        .await
        .map_err(Into::into)
}

// ---------- Étapes 2 à 5 : Xbox Live -> XSTS -> Minecraft ----------

async fn minecraft_from_ms(client: &reqwest::Client, ms: MsToken) -> Result<Saved> {
    // Xbox Live
    let xbl: Value = client
        .post(XBL_AUTH)
        .json(&json!({
            "Properties": {
                "AuthMethod": "RPS",
                "SiteName": "user.auth.xboxlive.com",
                "RpsTicket": format!("d={}", ms.access_token),
            },
            "RelyingParty": "http://auth.xboxlive.com",
            "TokenType": "JWT",
        }))
        .send()
        .await?
        .error_for_status()
        .context("Xbox Live rejected the sign-in")?
        .json()
        .await?;
    let xbl_token = xbl["Token"].as_str().context("invalid Xbox Live response")?;
    let uhs = xbl["DisplayClaims"]["xui"][0]["uhs"].as_str().context("missing uhs")?;

    // XSTS
    let resp = client
        .post(XSTS_AUTH)
        .json(&json!({
            "Properties": { "SandboxId": "RETAIL", "UserTokens": [xbl_token] },
            "RelyingParty": "rp://api.minecraftservices.com/",
            "TokenType": "JWT",
        }))
        .send()
        .await?;
    let status = resp.status();
    let xsts: Value = resp.json().await?;
    if !status.is_success() {
        let msg = match xsts["XErr"].as_u64() {
            Some(2148916233) => "this Microsoft account has no Xbox profile (create one on xbox.com)",
            Some(2148916235) => "Xbox Live n'est pas disponible dans ton pays",
            Some(2148916236 | 2148916237) => "age verification required on xbox.com",
            Some(2148916238) => "child account: an adult must add it to a Microsoft family",
            _ => "XSTS rejected the sign-in",
        };
        bail!("{msg} ({xsts})");
    }
    let xsts_token = xsts["Token"].as_str().context("invalid XSTS response")?;
    let xuid = xsts["DisplayClaims"]["xui"][0]["xid"].as_str().unwrap_or("0").to_string();

    // Minecraft
    let resp = client
        .post(MC_LOGIN)
        .json(&json!({ "identityToken": format!("XBL3.0 x={uhs};{xsts_token}") }))
        .send()
        .await?;
    if resp.status() == reqwest::StatusCode::FORBIDDEN {
        bail!(
            "Minecraft refuse ton application Azure (403). Mojang doit d'abord l'approuver : \
             voir le guide, section « Demander l'accès à Mojang »."
        );
    }
    let mc: Value = resp.error_for_status()?.json().await?;
    let mc_token = mc["access_token"].as_str().context("missing Minecraft token")?.to_string();
    let expires_in = mc["expires_in"].as_u64().unwrap_or(86400);

    // Profil (404 = le compte ne possède pas Minecraft Java)
    let resp = client.get(MC_PROFILE).bearer_auth(&mc_token).send().await?;
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        bail!("this account does not own Minecraft: Java Edition");
    }
    let profile: Value = resp.error_for_status()?.json().await?;

    Ok(Saved {
        refresh_token: ms.refresh_token,
        name: profile["name"].as_str().context("missing username")?.into(),
        uuid: profile["id"].as_str().context("missing UUID")?.into(),
        xuid,
        mc_token,
        mc_expires_at: now() + expires_in,
    })
}

// ---------- Stockage ----------

fn save(path: &Path, saved: &Saved) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, serde_json::to_vec_pretty(saved)?)?;
    // Le refresh token permet de jouer avec ton compte : lisible par toi seul.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

// ---------- API publique ----------

pub async fn login(client: &reqwest::Client, client_id: &str, path: &Path) -> Result<Account> {
    let ms = ms_device_login(client, client_id).await?;
    crate::report::log("Signed in to Microsoft, connecting to Minecraft…");
    let saved = minecraft_from_ms(client, ms).await?;
    save(path, &saved)?;
    Ok((&saved).into())
}

/// Pseudo du compte enregistré, sans appel réseau.
pub fn saved_name(path: &Path) -> Option<String> {
    saved_identity(path).map(|(name, _)| name)
}

/// (pseudo, UUID) du compte enregistré, sans appel réseau.
pub fn saved_identity(path: &Path) -> Option<(String, String)> {
    let saved: Saved = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    Some((saved.name, saved.uuid))
}

/// Compte enregistré, rafraîchi si le jeton Minecraft a expiré. `None` si jamais connecté.
pub async fn current(client: &reqwest::Client, client_id: &str, path: &Path) -> Result<Option<Account>> {
    let Ok(bytes) = std::fs::read(path) else { return Ok(None) };
    let saved: Saved = serde_json::from_slice(&bytes).context("account.json is unreadable, please sign in again")?;
    if saved.mc_expires_at > now() + 300 {
        return Ok(Some((&saved).into()));
    }
    crate::report::log("Refreshing session…");
    let ms = ms_refresh(client, client_id, &saved.refresh_token).await?;
    let fresh = minecraft_from_ms(client, ms).await?;
    save(path, &fresh)?;
    Ok(Some((&fresh).into()))
}

/// Skin actif du compte : adresse de la texture et modèle fin (« slim », bras de 3 pixels).
/// Skin et cape actifs du profil : (url du skin, modèle fin ?, url de la cape s'il y en a une).
pub async fn active_skin(client: &reqwest::Client, token: &str) -> Result<Option<(String, bool, Option<String>)>> {
    let profile: Value = client.get(MC_PROFILE).bearer_auth(token).send().await?.error_for_status()?.json().await?;
    let active = |key: &str| profile[key].as_array().and_then(|list| list.iter().find(|k| k["state"] == "ACTIVE")).cloned();
    let https = |k: &Value| k["url"].as_str().map(|u| u.replacen("http://", "https://", 1));
    let cape = active("capes").as_ref().and_then(https);
    Ok(active("skins").and_then(|k| Some((https(&k)?, k["variant"].as_str() == Some("SLIM"), cape))))
}

/// Une cape du compte (Minecon, Migrator, 15 ans…).
#[derive(serde::Serialize)]
pub struct Cape {
    pub id: String,
    pub name: String,
    pub url: String,
    pub active: bool,
}

/// Les capes que possède le compte.
pub async fn capes(client: &reqwest::Client, token: &str) -> Result<Vec<Cape>> {
    let profile: Value = client.get(MC_PROFILE).bearer_auth(token).send().await?.error_for_status()?.json().await?;
    Ok(profile["capes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| {
            Some(Cape {
                id: c["id"].as_str()?.into(),
                name: c["alias"].as_str().unwrap_or("Cape").into(),
                url: c["url"].as_str()?.replacen("http://", "https://", 1),
                active: c["state"] == "ACTIVE",
            })
        })
        .collect())
}

/// Porte cette cape (None : aucune cape).
pub async fn set_cape(client: &reqwest::Client, token: &str, id: Option<&str>) -> Result<()> {
    let url = format!("{MC_PROFILE}/capes/active");
    let req = match id {
        Some(id) => client.put(&url).json(&json!({ "capeId": id })),
        None => client.delete(&url),
    };
    req.bearer_auth(token).send().await?.error_for_status().context("Minecraft refused the cape change")?;
    Ok(())
}

/// Envoie un nouveau skin (PNG 64×64 ou 64×32). `slim` : bras fins de 3 pixels.
pub async fn upload_skin(client: &reqwest::Client, token: &str, png: Vec<u8>, slim: bool) -> Result<()> {
    anyhow::ensure!(png.starts_with(b"\x89PNG"), "the skin must be a PNG image");
    let form = reqwest::multipart::Form::new()
        .text("variant", if slim { "slim" } else { "classic" })
        .part("file", reqwest::multipart::Part::bytes(png).file_name("skin.png").mime_str("image/png")?);
    let resp = client.post(format!("{MC_PROFILE}/skins")).bearer_auth(token).multipart(form).send().await?;
    if resp.status() == reqwest::StatusCode::BAD_REQUEST {
        bail!("Minecraft refused this skin (it must be a 64×64 or 64×32 PNG)");
    }
    resp.error_for_status().context("Minecraft refused the skin")?;
    Ok(())
}

/// Revient au skin par défaut (Steve, Alex…).
pub async fn reset_skin(client: &reqwest::Client, token: &str) -> Result<()> {
    client
        .delete(format!("{MC_PROFILE}/skins/active"))
        .bearer_auth(token)
        .send()
        .await?
        .error_for_status()
        .context("Minecraft refused to reset the skin")?;
    Ok(())
}

fn open_browser(url: &str) -> std::io::Result<std::process::Child> {
    let cmd = if cfg!(target_os = "macos") {
        "open"
    } else if cfg!(windows) {
        "explorer"
    } else {
        "xdg-open"
    };
    std::process::Command::new(cmd).arg(url).spawn()
}
