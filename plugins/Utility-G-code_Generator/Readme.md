# Utility G-code Generator

**Couteau suisse G-code pour [FigUI](https://github.com/figamore/FigUI) / [FluidNC](https://github.com/bdring/FluidNC).**

Crée et corrige un parcours d’outil **sans quitter l’interface**, sans repasser par la CAO, sans transfert de fichier.

Version actuelle : **1.4.7**

---

## Français

J’ai créé ce script comme un « couteau suisse » pour faciliter l’utilisation de ma CNC.

Bien sûr, il existe des outils de CAO et de calcul de parcours qui font tout cela, mais c’est assez lourd : chaque modification impose de revenir à la source et de régénérer le G-code. Ce plugin reste dans FigUI, sur FluidNC. On ajuste quelques champs, le G-code et l’aperçu se mettent à jour tout de suite.

### À quoi ça sert

- **Surfaçage** — on positionne la broche, quelques clics, on lance, et on corrige immédiatement s’il le faut. Aucun transfert de fichier.
- **Perçages** — comme tout le monde ;-) une matrice X/Y, on prévisualise, on lance.
- **Perçage par détourage** — très simple ici.
- **Trou oblong** — on définit X, Y, la largeur, la taille de fraise. Si un champ est en conflit (outil trop gros, X/Y trop courts), il passe en rouge.
- **Rayon sur 90°** — un rayonage dans le plan XY est souvent lourd en CAO. Ici on choisit le coin, le sens, le rayon.
- **Filetage** — programmer un filetage est extrêmement lourd ailleurs. Ici : vis ou écrou, pas, profondeur de passe, nombre de filets. C’est immédiat.  
  Un filetage est aussi une bonne façon de faire un **trou borgne** : le mouvement est hélicoïdal, avec un tour plat en fond de filet.
- **Créer schéma (mode 7)** — répétition rectangulaire ou circulaire de l’une des 6 définitions. Avance et broche sont reprises de la configuration source.

### Utilisation

Depuis FigUI → Plugins, la fenêtre s’ouvre directement sur les **derniers paramètres** (ou les valeurs par défaut).

Toute modification d’un champ met à jour **instantanément** le G-code et l’aperçu 2D (XY + XZ).

**Ouvrir dans FigUI** affiche d’abord un bref résumé (mode, fichier, outil, vitesses, profondeurs…) avec **Annuler / Confirmer**, pour filtrer les oublis. Le fichier `.nc` est ensuite chargé dans le viewer. Le job se lance depuis FigUI — le plugin ne démarre pas la machine.

Revenir au plugin reprend les dernières valeurs.

---

## English

I created this script as a “Swiss Army knife” to make my CNC easier to use.

CAD and toolpath tools can do all of this, but they are heavy: every change means going back to the source and regenerating the G-code. This plugin stays inside FigUI on FluidNC. Change a few fields, and the G-code plus the preview update immediately.

### What it is for

- **Surfacing** — position the spindle, a few clicks, run, and correct it immediately. No file transfer.
- **Drilling** — like everyone else ;-) run an X/Y matrix, preview, then run.
- **Contour drilling** — very simple here.
- **Oblong hole** — set X, Y, width and cutter size. Conflicting fields (tool too large, X/Y too short) turn red.
- **90° corner radius** — radiusing in the XY plane is often heavy in CAD. Here you set the corner, the direction and the radius.
- **Threading** — programming a thread is extremely heavy elsewhere. Here: screw or nut, pitch, depth per pass, number of threads. Immediate.  
  Threading is also a good way to make a **blind hole**: the motion is helical, with a flat turn at the bottom of the thread.
- **Create pattern (mode 7)** — rectangular or circular repeat of one of the 6 definitions. Feed and spindle are taken from the source configuration.

### How to use

From FigUI → Plugins, the window opens on the **last parameters used** (or the defaults).

Any field change updates the **G-code and the 2D preview** (XY + XZ) instantly.

**Open in FigUI** first shows a short summary (mode, file, tool, speeds, depths…) with **Cancel / Confirm**, so you can catch mistakes. The `.nc` file is then loaded in the viewer. The job is started from FigUI — the plugin does not start the machine.

Coming back to the plugin restores the last values.

---

## Les 7 modes / The 7 modes

| Mode | Usage |
|---|---|
| **1 – Surfaçage / Surfacing** | Zone rectangulaire, passes en Z, opposition / avalant / alterné, contour de finition. |
| **2 – Perçage par détourage / Contour drilling** | Trou ou contour circulaire (traversant, borgne, ou diamètre extérieur). |
| **3 – Matrice / Pattern drilling** | Grille X/Y (RAST) ou cercle polaire. |
| **4 – Rayon sur 90° / 90° corner** | Congé d’un coin du plan XY : coin, sens, rayon. |
| **5 – Trou oblong / Slot** | X, Y, largeur, Ø fraise. Champs en conflit en rouge. |
| **6 – Filetage / Threading** | Vis ou écrou, pas, profondeur de passe, nombre de filets. Aussi utile pour un trou borgne hélicoïdal. |
| **7 – Créer schéma / Create pattern** | Répétition rectangulaire ou circulaire d’une config 1–6. Vitesses reprises de la source. |

---

## Aperçu / Preview

- Vues **XY** et **XZ**, même échelle.
- Rapides en pointillés, usinage en trait plein, plongées, profil pièce, point zéro.
- Clic ou flèches dans le G-code : le curseur outil suit la ligne.
- Infobulles sur les champs, aide intégrée (`?`), français / anglais.

---

## Installation

**Store FigUI** (recommandé / recommended)  
Plugins → store → **Utility G-code Generator**.

**Manuelle / Manual** — copier le dossier sur la SD :

```text
/sd/plugins/Utility-G-code_Generator/
├── plugin.json
├── index.html
├── icon.png
└── tooltips.json
```

Puis rouvrir FigUI → Plugins.

---

## Fichiers générés / Generated files

Les `.nc` sont écrits à la racine de la SD :

```text
/sd/surf_NomProjet.nc
/sd/thread_NomProjet.nc
…
```

Les réglages sont conservés **par mode**.

---

## À savoir / Notes

- Ce n’est pas un remplacement de la CAO pour une pièce complexe. C’est l’outil du quotidien.
- En mode 7, régler d’abord la config source (1–6), puis le schéma.
- **Ouvrir dans FigUI** ne lance pas la machine.
- Unités : mm (G21) ou pouces (G20).

---

## Liens / Links

- Plugin : [Franky464/Plugin_Utility-G-code_Generator](https://github.com/Franky464/Plugin_Utility-G-code_Generator)
- FigUI : [figamore/FigUI](https://github.com/figamore/FigUI)
- FluidNC : [bdring/FluidNC](https://github.com/bdring/FluidNC)
