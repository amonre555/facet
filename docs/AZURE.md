# Se connecter avec un compte Microsoft dans Facet

> **Tu utilises simplement Facet ?** Tu n'as rien à faire : l'application Azure de Facet est déjà
> incluse. Va dans **Réglages → Se connecter avec Microsoft**.
>
> Ce guide sert à **créer ta propre application Azure**, si tu fais un fork ou ta propre version
> de Facet. Merci de ne pas réutiliser l'ID officiel de Facet dans un autre projet.

Tout est gratuit. Il y a 4 étapes : 3 rapides chez Microsoft, puis une attente chez Mojang.
Les menus d'Azure changent parfois de nom ou de place : fie-toi au sens plutôt qu'au mot exact.

## Étape 1 — Avoir un « annuaire » Azure

Microsoft n'autorise plus la création d'applications avec un compte personnel tout seul :
il faut un annuaire (un « tenant »). Le plus simple :

1. Va sur https://azure.microsoft.com/free et crée un compte Azure gratuit avec ton compte Microsoft.
   - Il peut demander une carte bancaire **pour vérifier ton identité**. Rien n'est débité tant que tu
     n'actives pas d'offre payante, et créer une application n'en utilise aucune.
2. Ça crée automatiquement un annuaire appelé « Répertoire par défaut » (*Default Directory*).

Si tu as déjà un compte Azure, passe directement à l'étape 2.

## Étape 2 — Créer l'application

1. Va sur https://entra.microsoft.com et connecte-toi.
2. Menu de gauche : **Applications → Inscriptions d'applications** (*App registrations*) → **Nouvelle inscription**.
3. Remplis :
   - **Nom** : `Facet` (évite de mettre « Minecraft » dans le nom)
   - **Types de comptes pris en charge** : **Comptes Microsoft personnels uniquement**
     (ou « annuaire organisationnel et comptes Microsoft personnels », ça marche aussi)
   - **URI de redirection** : laisse vide
4. Clique **Inscrire**.

## Étape 3 — Autoriser la connexion par code, puis copier l'ID

1. Dans ton application, ouvre **Authentification**.
   - En bas, section **Paramètres avancés** : **Autoriser les flux de clients publics** → **Oui** → **Enregistrer**.
   - Si tu vois une nouvelle version de la page avec des onglets, ce réglage est dans l'onglet **Paramètres**.
2. Ouvre **Vue d'ensemble** et note :
   - l'**ID d'application (client)**, par exemple `a1b2c3d4-…`
   - l'**ID de l'annuaire (locataire)**, qui sert pour le formulaire de Mojang
3. Donne ton ID à Facet, au choix :
   - remplace `DEFAULT_CLIENT_ID` dans `src/lib.rs` (pour ton fork) ;
   - ou crée le fichier `client_id.txt` à la racine du projet (à côté du `README.md`), avec **uniquement** l'ID dedans :

```bash
echo "colle-ton-id-ici" > client_id.txt
```

L'ID d'application n'est pas un secret : tout launcher distribué le contient. Il n'y a **pas** de mot de passe
d'application (*client secret*) à créer, Facet n'en a pas besoin.

## Étape 4 — Demander l'accès à Mojang

Une application neuve n'a pas le droit d'appeler l'API Minecraft tant que Mojang ne l'a pas validée.

1. Formulaire : https://aka.ms/mce-reviewappid
2. Donne l'ID d'application, l'ID de l'annuaire, et décris le projet honnêtement
   (« launcher personnel open source pour lancer Minecraft Java avec Fabric et des mods Modrinth »).
3. Attends l'e-mail de réponse : ça peut prendre de quelques jours à plusieurs semaines.

## Se connecter dans Facet

1. Ouvre Facet → onglet **Réglages** → **Se connecter avec Microsoft**.
2. Une fenêtre affiche un code, et ton navigateur s'ouvre sur microsoft.com/link.
3. Tape le code, connecte-toi avec le compte qui possède Minecraft, accepte.
4. Ton pseudo et « Microsoft » apparaissent en haut à droite. Tu peux jouer, y compris sur les serveurs.

La session est gardée dans `data/account.json` (lisible par toi seul) et se renouvelle toute seule.
Ne partage jamais ce fichier : il permet de jouer avec ton compte.

En ligne de commande, c'est `cargo run --release -- login` puis `cargo run --release -- launch`.

## Si ça bloque

| Message dans Facet | Cause | Solution |
|---|---|---|
| Microsoft a refusé la demande (400) | Flux publics non autorisés, ID faux, ou application réservée aux comptes professionnels | Revoir l'étape 3 et le type de comptes de l'étape 2 |
| Minecraft refuse ton application Azure (403) | Mojang n'a pas encore validé l'application | Attendre la réponse au formulaire de l'étape 4 |
| pas de profil Xbox | Le compte n'a jamais été utilisé sur Xbox | Se connecter une fois sur https://www.xbox.com pour créer le profil |
| compte enfant | Compte de moins de 18 ans hors famille Microsoft | Un adulte l'ajoute à une famille sur https://account.microsoft.com/family |
| ne possède pas Minecraft: Java Edition | Mauvais compte Microsoft | Se connecter avec le compte qui a acheté le jeu |
| le code a expiré | Plus de 15 minutes sans saisir le code | Recliquer sur « Se connecter » |
