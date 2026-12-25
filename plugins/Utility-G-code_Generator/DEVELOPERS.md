# Utility G-code Generator — Notes développeur

**Version :** 1.4.7  
**Type :** application web mono-fichier (HTML + CSS + JavaScript)  
**Langues :** français / anglais (UI, infobulles, aide)  
**Hôtes :** navigateur autonome **ou** plugin [FigUI](https://github.com/figamore/FigUI) (bridge iframe)

Utilitaire autonome qui génère du **G-code** CNC pour les opérations courantes, avec aperçu **2D XY / XZ** en direct, réglages par mode, et intégration FigUI.

---

## Modes d’usinage

| # | Mode | Description |
|---|------|-------------|
| 1 | **Surfaçage** | Facing rectangulaire, passes Z, chevauchement, opposition / avalant / **alterné**, contour de finition |
| 2 | **Perçage par détourage** | Fraisage circulaire : traversant, borgne (concentrique), ou diamètre extérieur |
| 3 | **Matrice de perçages** | Grille rectangulaire ou cercle polaire, passes Z |
| 4 | **Rayon sur 90°** | Congé d’un coin (AVG / AVD / ARD / ARG), opposition / avalant / **alterné** (pas de remontée Z entre passes en alterné) |
| 5 | **Trou oblong** | Rainure arrondie ; rainure pure si Ø outil = largeur. Champs en conflit surlignés en rouge |
| 6 | **Filetage** | Filetage hélicoïdal (écrou interne / vis externe). Aussi utile pour un trou borgne (hélice + tour plat en fond) |
| 7 | **Créer schéma** | Répète une config **1–6** en grille rectangulaire ou polaire. Avance et broche reprises de la source |

---

## Aperçu

- Vues **XZ** + **XY** à la même échelle, couleurs (rapide / usinage / plongée)
- **Profil pièce** (pointillés bleus) : rectangles, trous, cercles, oblongs
- Marqueur **point zéro** et légende
- Clic sur une **ligne G-code** (ou ↑/↓) : position outil au vrai diamètre
- Vue ajustée au parcours + géométrie finie

---

## G-code et export

- En-tête : projet, machine, cotes brut, version de l’appli
- **Télécharger `.nc`** depuis le navigateur
- **Ouvrir dans FigUI** : résumé de confirmation (Annuler / Confirmer), puis écriture `/sd/…` + chargement dans le viewer

---

## Réglages

| Environnement | Persistance |
|---------------|-------------|
| **FigUI** | `settings.json` hôte + miroir `localStorage` |
| **Navigateur seul** | `localStorage` uniquement (pas d’écriture disque arbitraire) |

Les réglages sont stockés **par mode**.  
Nom, machine, unités et % de plongée sont communs ; le reste est spécifique au mode.

---

## i18n et aide

- Chaînes UI, infobulles et aide **FR / EN**
- Dialogue d’aide intégré par mode (`?`)

---

## Démarrage rapide

### Navigateur (local)

1. Placer `index.html` (et éventuellement `icon.png`) dans un dossier.
2. Ouvrir `index.html` dans un navigateur récent.
3. Choisir un mode, régler les paramètres, générer.
4. **Télécharger G-code** pour obtenir le `.nc`.

### Plugin FigUI

1. Installer comme page plugin FigUI (même HTML).
2. Les réglages passent par `postMessage` (`saveSettings` / `getSettings`).
3. **Ouvrir dans FigUI** utilise `writeFile` + `loadFile` / `openFile` (timeout long pour les gros programmes).

---

## Prérequis

- Navigateur récent avec Canvas 2D et `localStorage`
- Pour FigUI : hôte qui implémente le bridge (`fluid-request` / `fluid-response`)
- Unités : **mm** (G21) ou **pouces** (G20)

---

## Architecture

Fichier unique. Zones principales :

| Zone | Rôle |
|------|------|
| `genSurfacing` … `genSchema` | Générateurs G-code par mode |
| `parseGCodePaths` | Parcours, arcs, plongées, **position outil par ligne** |
| `drawPreview` / `drawView` | Aperçu canvas + profil pièce + curseur outil |
| `getProfileSide` / `buildPartGeometry` | Géométrie finie (mode 7 → config source) |
| `call()` | Bridge FigUI ; timeout optionnel (`CALL_TIMEOUT_MS` / `CALL_TIMEOUT_FILE_MS`) |
| `saveSettings` / `loadSettings` | FigUI et/ou `localStorage` |
| `I18N` / `TOOLTIPS` / `HELP_CONTENT` | Localisation |
| `buildOpenSummary` / `openInViewer` | Résumé de confirmation avant chargement dans le viewer |
| `updateOblongConflicts` | Surlignage rouge des champs oblong en conflit |
| `syncMode7SpeedsFromSource` | Reprend avance / broche de la config source en mode 7 |

**Constante de version :**

```js
const APP_VERSION = '1.4.7';
```

Affichée dans le badge UI, le titre du document et le commentaire d’en-tête G-code.

---

## Notes sur le bridge FigUI

```js
const IS_FIGUI = (window.parent && window.parent !== window);
```

- **Pas dans une iframe** → pas de FigUI ; réglages en `localStorage` ; « Ouvrir dans FigUI » indisponible.
- **Dans FigUI** → API `postMessage` ; opérations fichier avec timeout **30 s** pour ne pas couper un gros G-code.

---

## Limitations et conseils

- Mode **7 + rayon (4)** : le placement des instances dépend du décalage du G-code de coin (mouvements relatifs). Vérifier l’aperçu.
- Mode autonome : ne met jamais à jour un `settings.json` disque, seulement `localStorage` pour cette origine.
- L’aperçu est une approximation 2D (pas un simulateur complet).
- Toujours faire un dry-run sur la machine avant d’usiner.
- En mode 7, régler d’abord la config source (1–6), puis le schéma. Les vitesses affichées viennent de la source.
- **Ouvrir dans FigUI** n’exécute pas le job. Le lancement se fait depuis le viewer.

---

## Contribuer

1. Fork et branche depuis la dernière version.
2. Garder l’appli **mono-fichier** sauf raison forte de découper.
3. Incrémenter `APP_VERSION` (semver : patch / minor / major).
4. Tester : navigateur autonome **et** FigUI si possible.
5. Préférer des chaînes FR + EN pour tout nouveau texte UI.
6. Ouvrir une PR avec les modes touchés et la façon dont c’est testé.

---

## Licence

*(À compléter, par ex. MIT.)*

---

## Changelog (haut niveau)

| Version | Points marquants |
|---------|------------------|
| **1.4.7** | Résumé de confirmation avant ouverture dans FigUI ; conflits oblong en rouge ; vitesses mode 7 reprises de la source ; finition avalant du surfaçage en G01 |
| **1.4.x** | Réglages FigUI + local ; timeouts fichier plus longs ; curseur outil sur ligne G-code ; bouton télécharger ; cercle fini en détourage ; parcours alterné du rayon |
| **1.3.x** | Profil pièce (pointillés bleus), légende, layout, côté profil mode 7 depuis la source |
| Antérieur | Générateurs de base, aperçu double vue, i18n, aide |

---

## Support

- Bugs : mode, paramètres, et G-code exemple si possible
- Idées : une demande ciblée (un mode ou un comportement d’aperçu)
