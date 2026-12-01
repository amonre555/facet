# Facet : ce qu'il reste à faire

État au 1er décembre 2026. Rangé par priorité : d'abord ce qui manque pour un launcher fiable, ensuite ce qui le rend agréable, puis les idées inspirées de Lunar Client, Prism, Modrinth App et Feather.

Taille estimée : **S** = une soirée, **M** = un week-end, **L** = plusieurs semaines.

## Déjà fait

- Connexion Microsoft (code d'appareil), avec l'ID Azure de Facet inclus dans le code (`DEFAULT_CLIENT_ID` dans `src/lib.rs`), et le refresh token gardé sur disque.
- Mode hors-ligne, versions vanilla et snapshots, Fabric, Java officiel de Mojang téléchargé automatiquement.
- Instances multiples (nom, version, loader, mods, mémoire, temps de jeu, corbeille).
- Recherche et installation de mods Modrinth, avec leurs dépendances.
- Interface : barre latérale, bannière voxel avec le bouton Jouer, actualités Minecraft lisibles dans l'app, page Instances.
- Logs du jeu dans le journal, bouton « Arrêter le jeu », détection de crash (rapport + fin du log, bouton Copier).
- Pack de performance par défaut (Sodium, Lithium, FerriteCore, Entity Culling, ImmediatelyFast, ModernFix).
- Page Mods : filtres comme Modrinth, packs de ressources et shaders (Iris ajouté automatiquement), page de détail (description, galerie, versions).
- Onglet « Installés » : tous les fichiers du dossier, y compris ajoutés à la main (reconnus par empreinte SHA-1), activer / désactiver, mises à jour.
- Mondes (nom, taille, sauvegarde en .zip, lancement direct en 1.20+) et captures d'écran de chaque instance.
- Personnage 3D (skin et cape du compte), animations de navigation et petits détails, avec des fondus entre les animations.
- Vrai skin du joueur comme avatar (tête découpée dans le skin du compte).
- Accès direct aux mods d'une instance (bouton Mods sur les cartes, sélecteur d'instance sur la page Mods).
- Vieilles versions (avant 1.13) : ancien format d'arguments, extraction des natives, assets « pre-1.6 » et « legacy ». Fabric désactivé avant 1.14.
- Mac Apple Silicon : Java Intel via Rosetta quand Mojang ne publie pas de Java ARM (Java 8, 16), et [LegacyFix](https://github.com/betacraftuk/legacyfix) avant 13w16a pour corriger le rouge et le bleu échangés.
- RAM totale lue sur macOS, Windows et Linux (crate `sysinfo`).
- Session Microsoft révoquée : fenêtre « Sign in again » au démarrage ou au lancement, et message distinct quand internet est coupé.
- Mods sans version pour la version du jeu : signalés dans l'éditeur d'instance, dans l'onglet « Installés » et au lancement.

## 1. Indispensable (fiabilité)

| Tâche | Où | Taille |
|---|---|---|
| **1.14 à 1.18 sur Mac Apple Silicon.** Leur Java existe en ARM mais leurs natives LWJGL 3 sont Intel uniquement : ces versions risquent de ne pas démarrer. Prendre Java Intel (Rosetta) pour elles, ou des natives LWJGL ARM. | `src/runtime.rs`, `src/lib.rs` | S |
| **Paquet installable** `.app` / `.dmg` / `.msi` avec `cargo tauri build`, puis signature et notarisation Apple. | `app/src-tauri` | M |
| **Mises à jour automatiques de Facet** (plugin `tauri-plugin-updater` + releases GitHub). | `app/src-tauri` | M |

## 2. Confort (ce qu'on attend d'un bon launcher)

| Tâche | Inspiré de | Taille |
|---|---|---|
| **Plusieurs comptes** Microsoft, avec un sélecteur dans le menu du compte. | Prism, Lunar | M |
| **Changer de skin et de cape** depuis Facet (API `api.minecraftservices.com/minecraft/profile/skins`), avec un aperçu 3D (skinview3d). | Modrinth App, Feather | M |
| **Mises à jour des mods** : afficher « mise à jour disponible » et un bouton « Tout mettre à jour ». Garder la version installée de chaque mod dans `instance.json`. | Prism, Modrinth App | M |
| **Import de modpacks** `.mrpack` (Modrinth) et export d'une instance en `.mrpack`. | Prism, Modrinth App | M |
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

- Écran de première ouverture : connexion Microsoft ou pseudo hors-ligne, puis création de la première instance.
- Glisser-déposer pour réordonner les instances dans la barre latérale.
- Notifications système quand un long téléchargement se termine.
- Thème clair et choix de la couleur d'accent.
- Traduction anglaise (les textes sont aujourd'hui en dur dans `index.html` et `main.js`).

## 5. Qualité du code

- Tests des parties sans réseau : `maven_path`, `rules_allow`, `expand`, fusion Fabric (`src/fabric.rs`).
- CI GitHub Actions : `cargo fmt --check`, `cargo clippy`, `cargo test`, build Tauri sur macOS, Windows et Linux.
- Gestion d'erreurs plus lisible dans l'UI (traduire les erreurs réseau courantes).
