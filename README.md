# Facet

![Facet](docs/logo.png)

Un launcher Minecraft fait maison, rapide et léger (Rust + Tauri).
Licence MIT. Facet n'est pas un produit officiel Minecraft et n'est ni approuvé ni associé à Mojang ou Microsoft.

## Interface graphique

```bash
cargo run -p facet
```

- **Instances** : autant que tu veux (Survie, Créatif moddé…), chacune avec sa version, son loader, ses mods, sa mémoire, ses mondes et son temps de jeu. Rangées dans `data/instances/<id>/`, la suppression passe par une corbeille.
- **Accueil** : tes instances et les mods populaires pour la version de l'instance choisie.
- **Mods** : recherche Modrinth en direct, tri, catégories, installation en un clic, liste des mods installés.
- **Réglages** : compte, mémoire, versions, dossiers.
- **Barre de lancement** et **console** toujours visibles en bas.

Code : `app/ui/` (HTML/CSS/JS), `app/src-tauri/src/main.rs` (Rust de la fenêtre), `src/` (le moteur du launcher).
Identité visuelle : `brand/` (logo vectoriel, icône ; `./brand/build.sh` regénère les images).
En développement, l'app réutilise le dossier `data/` du projet.

## Installation (développement)

Il faut [Rust](https://rustup.rs). Java n'est pas nécessaire : Facet télécharge le Java officiel de Mojang.

```bash
git clone https://github.com/amonre555/facet
cd facet
cargo run -p facet
```

La connexion Microsoft fonctionne directement : l'ID de l'application Azure de Facet est inclus dans le code.
Tu fais ton propre fork ? Merci d'utiliser ta propre application Azure (voir [docs/AZURE.md](docs/AZURE.md)).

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
