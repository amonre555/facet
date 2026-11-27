# Pioche

![Pioche](docs/logo.png)

Un launcher Minecraft fait maison, rapide et léger (Rust + Tauri).
Licence MIT. Pioche n'est pas un produit officiel Minecraft et n'est ni approuvé ni associé à Mojang ou Microsoft.

## Interface graphique

```bash
cargo run -p pioche
```

- **Jouer** : paysage pixel animé (jour, coucher de soleil ou nuit selon l'heure), version, Vanilla ou Fabric, aperçu des mods.
- **Mods** : recherche Modrinth en direct, tri, catégories, installation en un clic, liste des mods installés.
- **Réglages** : compte, mémoire, dossiers.

Code : `app/ui/` (HTML/CSS/JS, tout le pixel art est généré dans `pixel.js`), `app/src-tauri/src/main.rs` (Rust de la fenêtre).
Le logo et l'icône sont générés par `python3 scripts/logo.py`.
En développement, l'app réutilise le dossier `data/` du projet.

## Installation (développement)

Il faut [Rust](https://rustup.rs). Java n'est pas nécessaire : Pioche télécharge le Java officiel de Mojang.

```bash
git clone https://github.com/amonre555/pioche
cd pioche
cargo run -p pioche
```

Pour la connexion Microsoft, crée ton propre `client_id.txt` (voir [docs/AZURE.md](docs/AZURE.md)).

## Ligne de commande

Launcher en ligne de commande pour Minecraft vanilla, avec connexion Microsoft.

```bash
cargo run --release -- list
cargo run --release -- login             # connexion Microsoft (voir docs/AZURE.md)
cargo run --release -- launch            # dernière release, avec ton compte
cargo run --release -- launch 26.3
cargo run --release -- offline 26.3 Steve  # test local, sans compte
cargo run --release -- logout

# Fabric + pack d'optimisation (Sodium, Lithium, FerriteCore, ImmediatelyFast, EntityCulling)
cargo run --release -- offline 26.3 Steve --fabric
# Fabric + tes propres mods (slugs Modrinth, dépendances ajoutées automatiquement)
cargo run --release -- offline 26.3 Steve --mods sodium,iris
```

Chaque version + loader a son dossier de jeu : `data/instances/26.3-fabric/` (mondes, options, `mods/`).
Tu peux ajouter tes propres `.jar` dans `mods/` : le launcher ne touche qu'aux mods qu'il a installés.

Tout est stocké dans `data/` (versions, librairies, assets partagés, Java de Mojang).

## Fichiers
- `src/auth.rs` : connexion Microsoft → Xbox Live → XSTS → Minecraft
- `src/fabric.rs` : installation de Fabric (fusion avec la version vanilla)
- `src/mods.rs` : mods depuis Modrinth + dépendances
- `src/mojang.rs` : formats JSON de Mojang et règles par OS
- `src/download.rs` : téléchargements parallèles (64 à la fois) + vérification SHA1
- `src/runtime.rs` : téléchargement du Java officiel de Mojang
- `src/launch.rs` : construction de la commande `java` et lancement

## Prochaines étapes
1. Connexion avec un compte Microsoft (codée, en attente de l'app Azure)
2. ~~Fabric + mods d'optimisation~~ ✔
3. ~~Interface graphique (Tauri)~~ ✔
4. Instances configurables (nom, RAM, liste de mods enregistrée)
5. Paquet installable (.app / .dmg) avec `cargo tauri build`
