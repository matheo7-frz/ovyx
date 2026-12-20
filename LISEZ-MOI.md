# OVYX — fait par math_0235

Télécharge les vidéos de tous les sites en qualité max (jusqu'à la 4K) : la vidéo entière, avec le son, dans un seul MP4.
Compte avec Discord, 1 mois gratuit, puis 4,99 €/mois ou 29,99 €/an.

## Ce qu'il y a dans le dossier

| Dossier | C'est quoi |
|---|---|
| `extension/` | L'extension Opera GX / Chrome / Edge / Brave |
| `appli-pc/` | L'appli Windows + Linux (Python, yt-dlp, ffmpeg) |
| `android/` | L'appli Android (APK) |
| `site/` | Le site web (accueil, prix, téléchargements, « Mon compte ») |
| `serveur/` | Le serveur Supabase : comptes, essai gratuit, clés, paiements |
| `.github/workflows/` | GitHub construit tout seul le .exe, l'APK, Linux et le .zip |

## Mise en ligne, dans l'ordre

### 1. Supabase (comptes et clés)
1. Crée un projet Supabase « ovyx ».
2. Dans **SQL Editor**, colle et lance `serveur/supabase/migrations/001_ovyx.sql`.
3. Mets en ligne les 2 fonctions `license` et `lemon-webhook` (dossier `serveur/supabase/functions`).
   **Important** : désactive « Verify JWT » pour les deux.
4. Note l'adresse du projet (`https://xxxx.supabase.co`) et la clé publique (« publishable » / « anon »).

### 2. Connexion Discord
1. Va sur https://discord.com/developers/applications → **New Application** → « OVYX ».
2. Onglet **OAuth2** : copie le **Client ID** et le **Client Secret**.
3. Ajoute la redirection : `https://xxxx.supabase.co/auth/v1/callback`
4. Dans Supabase → **Authentication → Sign In / Providers → Discord** : active, colle l'ID et le secret.
5. Dans Supabase → **Authentication → URL Configuration** : mets l'adresse de ton site (ex. `https://matheo7-frz.github.io/ovyx`) dans « Site URL » et `https://matheo7-frz.github.io/ovyx/compte.html` dans « Redirect URLs ».

### 3. Paiements (Lemon Squeezy)
1. Crée un compte sur https://lemonsqueezy.com (il faut être majeur, ou qu'un parent ouvre le compte).
2. Crée un produit « OVYX Premium » avec 2 variantes en **abonnement** : 4,99 €/mois et 29,99 €/an.
3. Copie les 2 liens de paiement (« Share » → lien `.../buy/...`).
4. **Settings → Webhooks** : adresse `https://xxxx.supabase.co/functions/v1/lemon-webhook`,
   choisis un mot de passe (« signing secret »), coche tous les événements `subscription_*`.
5. Dans Supabase → **Edge Functions → Secrets** : ajoute `LEMON_WEBHOOK_SECRET` = ce mot de passe.

### 4. Remplir les adresses
Remplace `VOTRE-PROJET` (et les liens) dans ces 4 fichiers :
- `extension/config.js`
- `site/config.js` (+ clé publique Supabase + 2 liens de paiement)
- `appli-pc/core.py` (lignes `API` et `SITE`)
- `android/app/src/main/java/com/math0235/ovyx/License.kt` (lignes `API` et `SITE`)

### 5. Site sur Vercel
Mets le dossier `site/` sur Vercel (glisser-déposer, ou relié à GitHub). Garde l'adresse dans `SITE`.

### 6. GitHub (construction du .exe, de l'APK, etc.)
1. Crée le dépôt `matheo7-frz/ovyx` et envoie tout ce dossier dedans.
2. Chaque envoi (`git push`) reconstruit tout ; une nouvelle version est publiée quand son numéro change.
3. GitHub construit tout (~15 min) et le met dans **Releases** : les boutons du site pointent déjà dessus.

**Signature de l'APK (conseillé)** : sans ça, chaque nouvelle version oblige à désinstaller l'ancienne.
Crée une clé une fois :
`keytool -genkey -v -keystore ovyx.jks -alias ovyx -keyalg RSA -keysize 2048 -validity 10000`
puis dans GitHub → Settings → Secrets → Actions, ajoute :
`OVYX_KEYSTORE_BASE64` (le fichier en base64), `OVYX_KEYSTORE_PASSWORD`, `OVYX_KEY_ALIAS` (= ovyx), `OVYX_KEY_PASSWORD`.
Garde `ovyx.jks` précieusement et ne le partage jamais.

## À savoir
- **Cookies** : OVYX ne lit, ne modifie et ne supprime jamais les cookies. Personne n'est déconnecté de ses sites.
- **DRM** : Netflix, Disney+, Prime Video, etc. sont protégés. OVYX ne les prend pas, et c'est voulu.
- **YouTube** : marche avec l'appli PC et l'APK (yt-dlp). Les sites changent souvent : refais une version de temps en temps
  pour avoir le dernier yt-dlp. L'APK, elle, met yt-dlp à jour toute seule chaque jour.
- **Windows « Contrôle intelligent des applications » / SmartScreen** : un .exe non signé peut être bloqué.
  Pour la vente, il faudra un certificat de signature de code (payant). En attendant, les clients cliquent
  « Informations complémentaires → Exécuter quand même » (SmartScreen).
- **Extension** : pour les très grosses vidéos (plus de ~1,5 Go), l'assemblage dans le navigateur peut manquer de mémoire.
  L'image et le son sont alors enregistrés à part, et l'appli PC fait tout, quelle que soit la taille.
- **Ventes** : tu vends un outil. Le site dit bien que chacun est responsable de respecter les droits d'auteur.

## Mises à jour
1. Demande la modification à Claude.
2. Change la version partout : `python outils/nouvelle_version.py 1.1.0`
3. Envoie sur GitHub : `git add -A && git commit -m "OVYX 1.1.0" && git push`
4. GitHub reconstruit tout et, comme le numéro de version a changé, publie la version tout seul. Les applis préviennent toutes seules :
   - appli PC et APK : bouton « ⬆ Mise à jour » qui télécharge la nouvelle version ;
   - extension : bandeau « Nouvelle version » dans la fenêtre de l'extension.

## Mise à jour de l'extension en un clic
L'appli PC installe l'extension dans son dossier (`%APPDATA%\OVYX\extension` sur Windows).
Bouton « 🧩 Extension » dans l'appli : copie le chemin et explique comment la charger (une seule fois).
Ensuite, le bandeau « ⬆ Mettre à jour » de l'extension demande à l'appli de télécharger la nouvelle
version sur GitHub, remplace les fichiers, et l'extension se recharge toute seule (la clé est gardée).
