# Abyss : version de test

Basé sur [Neptune Onyx](https://github.com/codewordneptune/neptune-onyx)
(licence Apache-2.0 ou MIT, à conserver). Sur le téléphone, la version de test s’appelle « Abyss Test ».

> **Logiciel de test, jamais audité.** Un bug peut faire perdre des fonds.
> Utilise un nouveau wallet, avec un tout petit montant.

## Ce qu'on a ajouté à Onyx

| Ajout | Où |
|---|---|
| Déverrouillage et envoi par empreinte. La clé reste dans la puce sécurisée du téléphone. | `shells/tauri/android-src`, `web/src/app/biometric.ts` |
| Enregistrement des sauvegardes et des exports sur Android | `shells/tauri/src/lib.rs` (`app_save_file`) |
| Écran allumé pendant un envoi ou un long scan | `shells/tauri/src/lib.rs`, `web/src/app/wakeLock.ts` |
| Connexion par Tor avec Orbot, et nœuds en `.onion` | `DevicePlugin.kt`, Réglages > Advanced |
| Statistiques, catégories, budget, objectif d'épargne | `web/src/screens/Stats.tsx` |
| Français, selon la langue du téléphone ou dans Settings > Appearance | `web/src/i18n` |
| Récupération par les proches : 18 mots coupés en 3 ou 5 morceaux | `crates/vault-core/src/recovery.rs`, `RecoveryParts.tsx` |
| Chèques NPT par code QR | `web/src/app/cheques.ts` |
| Noms `.npt` écrits sur la chaîne | `crates/vault-core/src/names.rs` |
| Vérification de la chaîne sur le téléphone | `crates/vault-core/src/chainproof.rs` |
| Avis de paiement sans service de Google | `WatchService.kt`, `web/src/app/watch.ts` |
| Coffre partagé (multi-signature), **réseaux de test seulement** | `crates/vault-core/src/shared.rs`, `web/src/screens/Shared.tsx` |
| Coffre avec héritier, **réseaux de test seulement** | `crates/vault-core/src/heir.rs` |
| Identifiant d'application séparé d'Onyx, pour installer les deux | `shells/tauri/tauri.conf.json` |

## Obtenir l'APK

1. Mettre ce code sur la branche `main` d'un dépôt GitHub, Actions activées.
2. Onglet **Actions**, **Android test build** : se lance à chaque envoi sur
   `main`, ou avec **Run workflow**.
3. Quand c'est vert, ouvrir l'exécution et télécharger l'APK dans **Artifacts**.
4. Sur GrapheneOS, dézipper, ouvrir l'APK, autoriser l'installation.

Sans clé de signature à toi, il faut désinstaller l'ancienne version avant
d'installer la nouvelle, ce qui **efface le wallet** : note d'abord la phrase de
18 mots. Pour l'éviter, voir l'en-tête de `.github/workflows/android-test.yml`.

## À tester, dans cet ordre

- [ ] L'app s'ouvre ; créer un wallet et noter les 18 mots.
- [ ] La même phrase dans le wallet officiel sur PC donne la même adresse.
- [ ] Settings, Security : activer l'empreinte, verrouiller, déverrouiller.
- [ ] Annuler l'empreinte : le mot de passe marche toujours.
- [ ] Settings, Backup : enregistrer le fichier, vérifier qu'il existe et s'ouvre.
- [ ] Recevoir un tout petit montant.
- [ ] En renvoyer une partie. L'écran reste allumé ; noter la durée et la
      mémoire dans Settings, Advanced, Diagnostics.
- [ ] Faire un petit chèque (0,5 NPT ou plus), l'encaisser ou le reprendre.
- [ ] Réglages, Avancé : Vérifier la chaîne ; activer les notifications.
- [ ] Orbot lancé, activer Tor : la synchronisation marche.
- [ ] Orbot arrêté, Tor activé : l'app doit rester hors ligne.
- [ ] Ajouter une empreinte au téléphone : l'app doit redemander le mot de passe.

## Bon à savoir

- Ton propre nœud doit envoyer des en-têtes CORS. neptune-core ne le fait pas
  seul : il faut un serveur devant, par exemple Caddy.
- Les liens ouverts depuis l'app passent par ton navigateur, donc sans Tor.
- Coffres et noms `.npt` sont éteints sur le réseau public. Réglages, Avancé, « Essais avec de vrais NPT » les allume, avec 5 NPT au plus par coffre : leur règle n'a pas été relue par d'autres, et un seul nœud pourrait mentir sur le propriétaire d'un nom.
- Un nom `.npt` est public et définitif, et seul Abyss le lit pour l'instant.
- Le coffre avec héritier refuse le réseau principal : sa règle est nouvelle et
  doit être relue par d'autres développeurs avant de garder de vrais NPT.
- Le coffre partagé (2 accords sur 3, par exemple) refuse aussi le réseau
  principal, pour la même raison. N'approuve que depuis un seul téléphone : une
  clé d'accord ne doit servir qu'une fois.
- La page Confidentialité complète reste en anglais.
