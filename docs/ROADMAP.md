# Facet : ce qu'il reste à faire

État au 28 novembre 2026. Rangé par priorité : d'abord ce qui manque pour un launcher fiable, ensuite ce qui le rend agréable, puis les idées inspirées de Lunar Client, Prism, Modrinth App et Feather.

Taille estimée : **S** = une soirée, **M** = un week-end, **L** = plusieurs semaines.

## Déjà fait

- Connexion Microsoft (code d'appareil), avec l'ID Azure de Facet inclus dans le code (`DEFAULT_CLIENT_ID` dans `src/lib.rs`), et le refresh token gardé sur disque.
- Mode hors-ligne, versions vanilla et snapshots, Fabric, Java officiel de Mojang téléchargé automatiquement.
- Instances multiples (nom, version, loader, mods, mémoire, temps de jeu, corbeille).
- Recherche et installation de mods Modrinth, avec leurs dépendances.
- Interface : barre latérale, bannière voxel avec le bouton Jouer, actualités Minecraft lisibles dans l'app, page Instances.

## 1. Indispensable (fiabilité)

| Tâche | Où | Taille |
|---|---|---|
| **Logs du jeu dans le journal.** Aujourd'hui `launch::run` utilise `cmd.status()`, donc la sortie de Minecraft ne remonte pas dans Facet. Il faut lire stdout/stderr ligne par ligne et les envoyer avec `report::log`. | `src/launch.rs` | S |
| **Bouton « Arrêter le jeu ».** Garder le `Child` du processus Java et ajouter une commande `stop` (le bouton « EN JEU » devient « ARRÊTER »). | `src/launch.rs`, `app/src-tauri/src/main.rs` | S |
| **Détection de crash.** Si le jeu quitte avec un code ≠ 0, afficher la fin du log et le dernier `crash-reports/*.txt`, avec un bouton « Copier ». | `src/launch.rs`, UI | M |
| **RAM totale sur Windows et Linux.** `system_ram_mb` ne fonctionne que sur macOS (8 Go supposés ailleurs). Utiliser la crate `sysinfo`. | `app/src-tauri/src/main.rs` | S |
| **Extraction des natives** pour les anciennes versions (avant 1.19, les `.dll`/`.so`/`.dylib` sont dans des jars `natives-*`). Le dossier est créé mais rien n'y est extrait. | `src/lib.rs`, `src/launch.rs` | M |
| **Jeton Minecraft expiré pendant une longue session** : rafraîchir juste avant chaque lancement (déjà le cas) et afficher clairement « reconnecte-toi » si le refresh token est révoqué. | `src/auth.rs`, UI | S |
| **Mods incompatibles avec la version.** Si un mod n'existe pas pour la version choisie, le signaler dans l'UI avant le lancement au lieu d'échouer. | `src/mods.rs`, UI | S |
| **Paquet installable** `.app` / `.dmg` / `.msi` avec `cargo tauri build`, puis signature et notarisation Apple. | `app/src-tauri` | M |
| **Mises à jour automatiques de Facet** (plugin `tauri-plugin-updater` + releases GitHub). | `app/src-tauri` | M |

## 2. Confort (ce qu'on attend d'un bon launcher)

| Tâche | Inspiré de | Taille |
|---|---|---|
| **Plusieurs comptes** Microsoft, avec un sélecteur dans le menu du compte. | Prism, Lunar | M |
| **Vrai skin du joueur** comme avatar (API `sessionserver.mojang.com` → texture), à la place de l'avatar généré quand on est connecté. Penser à autoriser le domaine dans la CSP de `tauri.conf.json`. | tous | S |
| **Changer de skin et de cape** depuis Facet (API `api.minecraftservices.com/minecraft/profile/skins`), avec un aperçu 3D (skinview3d). | Modrinth App, Feather | M |
| **Mises à jour des mods** : afficher « mise à jour disponible » et un bouton « Tout mettre à jour ». Garder la version installée de chaque mod dans `instance.json`. | Prism, Modrinth App | M |
| **Activer / désactiver un mod** sans le supprimer (renommer en `.jar.disabled`). | Prism, CurseForge | S |
| **Afficher les `.jar` ajoutés à la main** dans l'onglet « Installés ». | Prism | S |
| **Packs de ressources et shaders** depuis Modrinth (types de projet `resourcepack` et `shader`), installés dans `resourcepacks/` et `shaderpacks/`. | Modrinth App | M |
| **Import de modpacks** `.mrpack` (Modrinth) et export d'une instance en `.mrpack`. | Prism, Modrinth App | M |
| **Mondes** : liste des mondes de l'instance (nom, dernière partie, taille), sauvegarde en `.zip`, ouverture du dossier. | Prism | M |
| **Captures d'écran** : galerie des `screenshots/` de l'instance, copier ou ouvrir. | Lunar, Prism | S |
| **Réglages avancés par instance** : arguments JVM, chemin de Java, taille de fenêtre, plein écran. | Prism | S |
| **Icône personnalisée** pour une instance (image ou bloc choisi). | Prism | S |
| **Autres loaders** : Quilt, NeoForge, Forge. | Prism | L |

## 3. Idées inspirées de Lunar Client

Lunar intègre ses propres mods (fermés) dans un client modifié. Facet ne peut pas faire pareil, mais peut s'en approcher avec des mods Fabric open source.

| Idée | Comment le faire dans Facet | Taille |
|---|---|---|
| **Pack « PvP / Lunar-like »** prêt à l'emploi : zoom, freelook, toggle sprint, keystrokes/CPS, statut d'armure, minimap, AppleSkin, FPS dynamique. | Un pack proposé (jamais imposé) à la création d'une instance, à cocher par le joueur (vérifier la disponibilité de chaque mod sur Modrinth pour la version). | S |
| **Serveurs mis en avant** sur l'accueil, avec le nombre de joueurs en ligne et un bouton « Rejoindre ». | Ping des serveurs (protocole Server List Ping) + lancement avec `--quickPlayMultiplayer <ip>` (1.20+). | M |
| **Reprendre la dernière partie** en un clic (dernier monde ou dernier serveur). | `--quickPlaySingleplayer <monde>` / `--quickPlayMultiplayer`, en lisant `quickPlay` ou `servers.dat`. | S |
| **Discord Rich Presence** (« Joue à Survie avec les potes, 26.3 »). | Crate `discord-rich-presence`, mise à jour au lancement et à la fermeture du jeu. | S |
| **Mode performance** : réglages JVM selon la RAM, priorité du processus, coupure de l'animation du launcher pendant le jeu. | `src/launch.rs` + pause de `Scene` côté UI. | S |
| **Profils de touches et options partagés** entre instances (copier `options.txt` d'une instance à l'autre). | Action « Copier les réglages depuis… » dans le menu d'une instance. | S |
| **Amis et chat dans le launcher, cosmétiques.** | Nécessite un serveur à héberger, des comptes et de la modération. À garder pour bien plus tard. | L |

## 4. Interface

- Page de détail d'un mod (description complète, galerie, versions, dépendances) au clic sur une carte.
- Écran de première ouverture : connexion Microsoft ou pseudo hors-ligne, puis création de la première instance.
- Glisser-déposer pour réordonner les instances dans la barre latérale.
- Notifications système quand un long téléchargement se termine.
- Thème clair et choix de la couleur d'accent.
- Traduction anglaise (les textes sont aujourd'hui en dur dans `index.html` et `main.js`).

## 5. Qualité du code

- Tests des parties sans réseau : `maven_path`, `rules_allow`, `expand`, fusion Fabric (`src/fabric.rs`).
- CI GitHub Actions : `cargo fmt --check`, `cargo clippy`, `cargo test`, build Tauri sur macOS, Windows et Linux.
- Gestion d'erreurs plus lisible dans l'UI (traduire les erreurs réseau courantes).
