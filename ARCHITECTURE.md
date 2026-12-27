# Soest — Architecture de l'application

Carte de navigation et de géolocalisation hors ligne de **Soest et de ses environs
(carré de ±10 km autour du centre)**, scénario « C » retenu le 2026-11-01 : fond vectoriel
OpenStreetMap au zoom 15, **carte topographique officielle du Land jusqu'au zoom 16**,
relief, adresses, transports, lieux personnels, itinéraires en ligne mémorisés. PWA sans
build, socle repris de `rhin-superieur` (lui-même issu de `strasbourg-eurometropole`) :
MapLibre GL + PMTiles, paquets en morceaux lus par plages d'octets, OPFS hors ligne.

Tout reste sur l'appareil : aucun compte, aucune télémétrie ; les seuls accès réseau
facultatifs sont le téléchargement des paquets, la recherche en ligne de secours (Photon)
et le calcul d'itinéraires (Valhalla/OSRM publics).

## 1. Emprise et données

| Paquet | Contenu | Poids | Fabrication |
|---|---|---|---|
| `fond` | Fond vectoriel Protomaps (OpenStreetMap) zoom 0 → 15 sur l'emprise | 10 Mo, 1 060 tuiles | `build/tuiles.py` (`pmtiles extract --region`) |
| `contexte` | Europe zoom 0 → 6, pour le dézoom | 6,2 Mo | idem |
| `topo` | Carte topographique officielle DTK (Geobasis NRW), tuiles **512 px** WebP q90, adressage zoom 5 → 15 sur l'emprise (équivalent 256 px : 6 → 16) **+ niveau 16 sur la commune de Soest** (`build/ville.geojson`, net jusqu'au zoom 17) | 80 Mo, 1 734 tuiles, 2 morceaux | `build/topo.py` (WMS `wms_nw_dtk`, couche `nw_dtk_col`) |
| `relief` | Altitudes Terrarium (EU-DEM 25 m) zoom 0 → 13, WebP sans perte, précision 25 cm | 2,4 Mo, 102 tuiles | `build/relief.py` |
| `adresses` | Index OSM : 36 478 adresses, 2 303 rues, 20 communes | 0,26 Mo gzip | `build/adresses.py` (pyosmium sur l'extrait Geofabrik `arnsberg-regbez`) |
| `volumes` | Pack 3D : volumes de 62 611 bâtiments et 52 parties, 101 973 polygones à extruder, tuiles vectorielles au zoom 15 | 1,84 Mo, 620 tuiles | `build/volumes.py` (pyosmium, shapely, MVT écrit à la main, `pmtiles convert`) |
| — | `data/transports.json` : 662 arrêts (7 gares/haltes, 655 arrêts de bus), 226 relations de lignes (16 train, 210 bus) avec tracés | 1,6 Mo, précaché | `build/transports.py` (pyosmium, deux passes) |
| — | `data/communes.json` : 148 localités (`place=*`) | 10 Ko, précaché | `build/adresses.py` |
| — | `data/sites.json` : 370 lieux et services publics (OSM) dont 86 avec descriptif Wikipédia/Wikidata et 75 avec photo Commons (`img/sites/*.webp`, 640 px) | 4,6 Mo, précachés | `build/sites.py` |
| — | `data/marches-noel.json` : marchés de Noël de la saison (3 marchés, 8 lieux), dates, horaires, sources, contours | 11 Ko, précaché | à la main + `build/marches.py` (contours) |
| — | `data/graphe-pieton.bin` : graphe d'itinéraire à pied de toute l'emprise (26 233 nœuds, 33 670 arêtes, 2 998 km, 2 013 noms de rues) | 0,55 Mo gzip (1,03 Mo), précaché | `build/pieton.py` |
| — | `data/pieton.json` : 2 507 points utiles au piéton (12 natures) et tracé des remparts | 0,12 Mo, précaché | `build/pieton.py` |

L'emprise (`build/emprise.py` → `build/emprise.geojson`, `data/emprise.json`) est le carré
géographique de 20 km de côté centré sur 51,5711 N / 8,1056 E (400 km²) : pas de limite
administrative à aller chercher pour un rayon demandé « d'environ 10 km ».

Chaque paquet est **découpé en morceaux de 48 Mo** (`data/<paquet>/<paquet>.NNN`) : GitHub
refuse les fichiers > 100 Mo. `data/version.json` décrit les paquets (taille, morceaux,
sha256, date) ; `data/precache.json` (`build/manifeste.py`) liste l'app shell.

### Carte topographique officielle (`build/topo.py`)

Geobasis NRW publie ses cartes en licence Datenlizenz Deutschland – Zero 2.0 ; le WMS
`https://www.wms.nrw.de/geobasis/wms_nw_dtk` (AccessConstraints NONE) accepte EPSG:3857 et
répond en ~0,5 s. La couche `nw_dtk_col` enchaîne DTK500/250/100/50/25/10 selon l'échelle :
la DTK10 apparaît au zoom 16 (1,5 m/pixel) ; au-delà, MapLibre agrandit la dernière tuile.
Mesuré sur échantillons : une tuile 512 px réencodée WebP q90 pèse 83 Ko contre 4 × 31 Ko
en 256 px (−35 %), d'où l'adressage « @2x » (`tileSize: 512`, une tuile du niveau z couvre
les quatre tuiles 256 px du niveau z+1). Les PNG WMS sont gardés dans `build/cache/dtk/`.

Le niveau 16 (0,75 m/pixel, ~680 tuiles) n'est construit que sur la commune de Soest — le
couvrir sur les 400 km² aurait coûté ~160 Mo de plus. Hors commune, `carte.js` ne laisse
pas de trou : quand la tuile demandée manque, le protocole remonte d'un niveau (deux au
plus), découpe le quart correspondant de la tuile parente sur un `OffscreenCanvas` et le
renvoie agrandi à 512 px (`tuileTopoDeSecours`). MapLibre ne retombe pas sûrement sur la
tuile parente pour un raster en erreur, d'où ce secours maison. La couche ne s'estompe vers
le fond vectoriel qu'entre les zooms 19 et 20 (l'utilisateur préfère la topographique
agrandie au vectoriel).

## 2. Lecture des données : `stockage.js`

Une archive PMTiles se lit par plages d'octets. `Stockage.lire(cle, debut, longueur)`
répartit la plage sur les morceaux et lit :

- **hors ligne** : fichiers de l'OPFS (Origin Private File System), écrits par le worker
  `telechargeur.js` (`createSyncAccessHandle`, reprise au byte près après interruption,
  manifeste écrit en dernier, marqueur `en-cours.json` pendant le téléchargement) et lus par `File.slice()` ;
- **sinon** : requêtes HTTP `Range` sur les morceaux publiés (GitHub Pages les sert).

Les paquets installés sont rangés dans le dossier OPFS **`paquets-soest`**, propre à
l'application (`DOSSIER_OPFS` dans `stockage.js`, seul endroit où le nom est écrit : le
worker le reçoit dans chaque message). L'OPFS, lui, est commun à toutes les applications
publiées sous `cristo67000.github.io` — voir § 5, « Une origine, plusieurs applications ».
Au lancement, `Stockage.reprise()` ramène dans ce dossier les paquets qu'une version
d'avant le 2026-12-27 avait installés dans le dossier commun `paquets/` ; toute lecture de
manifeste, toute installation et toute suppression l'attendent.

Le Cache Storage est évité pour les gros fichiers (il ne sert pas une plage sans recharger
l'entrée entière — piège de Strasbourg). `Stockage.sourcePmtiles(cle)` fournit à pmtiles.js
un objet `{ getKey, getBytes }` ; `carte.js` enregistre le protocole
`soest://<paquet>/{z}/{x}/{y}` qui route le zoom ≤ 6 du fond vers `contexte` (repli sur
`fond`) et sert `topo` et `relief` tels quels — une tuile raster absente est une **erreur**
(filtrée dans l'écouteur `error`), jamais un tableau vide (voir § 5).

## 3. Modules (ordre de chargement)

`panneau.js` (volet latéral, messages, constructeurs d'interface dont `choix()`, boutons
segmentés) → `stockage.js` → `carte.js` (style Protomaps clair/sombre, couche raster `topo`,
réglages persistants, protocole, emprise, bouton « Topo / OSM ») → `recherche.js`
(coordonnées GPS en décimal/DMS/geo:, agrégation des fournisseurs par score) →
`navigation.js` (position, cap boussole, suivi/orientation, guidage à vol d'oiseau, traces
GPX) → `routage.js` (itinéraire à pied sur l'appareil, sans carte ni DOM) → `adresses.js` → `relief.js` (+ `courbes-worker.js`) → `transports.js` → `lieux.js` →
`itineraires.js` → `marches.js` (marchés de Noël) → `pieton.js` (détails piétons) →
`interface.js` (barre inférieure, recherche, menu Plus, autour de moi, crédits) → `pwa.js`
(service worker, panneau Hors ligne, indicateur de réseau). Les scripts sont en `defer`
dans l'en-tête : téléchargés en parallèle, exécutés dans cet ordre.

Chaque module pose ses sources et couches via `Carte.surStyle(fn)` : `fn` est rejouée à
chaque reconstruction du style (thème, langue, fond), donc idempotente.

### Ordre des couches et fond topographique

Le style de base se termine par la couche raster `topo` (si le réglage `fond` vaut
`"topo"`, `minzoom: 10` : en dessous, et hors de l'emprise, OpenStreetMap reste visible
sous le raster opaque), les bâtiments 3D, le contour de l'emprise, puis un calque vide
**`reperes-modules`**. Les modules qui doivent passer *sous* les lieux et la position mais
*au-dessus* du raster (ombrage et courbes de `relief.js`, lignes et arrêts de
`transports.js`) insèrent leurs couches juste avant ce repère ; les autres (position, numéros,
lieux, itinéraires) s'ajoutent en fin de pile. Sur le fond OpenStreetMap seul, l'ombrage
retourne sous l'eau et les routes, comme dans Rhin supérieur. En thème sombre, le raster est
assombri (`raster-brightness-max` 0,82, saturation −0,2) plutôt que remplacé.

### Transports (`transports.js`)

`data/transports.json` : `arrets` = `[nom, lon, lat, type, [refs]]`, `lignes` = relations
OSM (`ref`, `nom`, `type`, `couleur`, `op`, `de`, `a`, `traces` MultiLineString). Deux sources
GeoJSON, cinq couches (trains dès le zoom 8, bus dès 12, arrêts de bus dès 13, étiquettes
dès 15). Un arrêt cliqué ouvre `Recherche.ouvrirFichePoint` (coordonnées, altitude, « y
aller », « ajouter à mes lieux ») complété des lignes qui le desservent (sens, exploitant) ;
une ligne cliquée liste ses arrêts dans l'emprise. Fournisseur de recherche « arrêts »
(priorité 18). Rattachement arrêt ↔ ligne côté build : nœud membre de la relation à moins
de 80 m (bus) ou 400 m (gares, sinon tracé à moins de 150 m) — 124 arrêts de bus sur 655
n'appartiennent à aucune relation dans OSM et s'affichent sans ligne.

### Sites et services publics (`sites.js`, `horaires.js`)

`build/sites.py` lit l'extrait Geofabrik (pyosmium) et classe en 33 catégories les objets
nommés : musées, galeries, châteaux, tours et fortifications (les mémoriaux, plaques et
Stolpersteine sont écartés : ils encombraient la carte sans être des lieux à visiter),
lieux de culte, théâtres, cinémas, centres culturels, parcs, réserves, points de vue, offices
de tourisme, mairies, bibliothèques, hôpitaux, cliniques, pharmacies, police, pompiers, poste,
tribunal, marché, thermes, piscines, centres sportifs, stades… (nœud ou centre du bâtiment,
doublons nœud + bâtiment fusionnés à moins de 200 m). Il complète par Wikipédia (premier
paragraphe en français, sinon en allemand, jamais traduit), à défaut la description courte
Wikidata, et par la photo Wikidata P18 ou l'image de tête de l'article, **uniquement sous
licence libre** (CC0, CC BY, CC BY-SA, domaine public…), réduite à 640 px et créditée
(auteur, licence, lien Commons). Réponses distantes en cache dans `build/cache/wiki/`.

Côté client, `sites.js` dessine des pictogrammes **sans étiquette** (disque blanc cerclé de la
couleur de la catégorie, émoji au centre, rendus sur canvas et enregistrés comme images du
style) sous les lieux et la position, avec un zoom d'apparition par catégorie ; les genres correspondants du
fond Protomaps (`museum`, `park`, `library`, `townhall`…) sont retirés de la couche `pois`
pour ne pas doubler les symboles. La fiche : photo créditée, pastille ouvert / fermé /
horaires à vérifier, résumé des horaires en français ou texte brut, descriptif et lien vers
l'article, téléphone (`tel:`), site, courriel, adresse (ou adresse la plus proche via
l'index hors ligne), « ajouter à mes lieux », « y aller ». Fournisseur de recherche par nom
ou par catégorie (priorité 17). `horaires.js` reprend le moteur `opening_hours` de
strasbourg-eurometropole (règles mois/jours/plages, PH, 24/7, plages passant minuit,
exceptions datées périmées ignorées) avec les jours fériés de NRW (Fronleichnam,
Allerheiligen…) ; hors du sous-ensemble reconnu, on affiche le texte brut plutôt qu'un
état faux.

### Marchés de Noël (`marches.js`, phase 3 du 2026-12-01)

`data/marches-noel.json` est la seule source : `saison`, `fuseau`, puis par marché `debut`,
`fin`, `horaires` par jour de semaine (`lun` … `dim`, plages `["11:00", "20:00"]`),
`exceptions` datées qui l'emportent sur la semaine type, `rendez_vous`, `source`,
`organisateur`, `verifie`, et des `lieux` (`nom` allemand, `traduction`, `lon`, `lat`,
`polygones` : un anneau par partie de la place). `build/marches.py` ne remplit que la
géométrie, d'après le bloc `osm` de chaque lieu : union de chemins fermés, rue élargie
(`tampon`), ou — pour le Markt, qui n'a pas de polygone dans OSM — enveloppe des rues qui
le traversent, bâtiments retirés puis ouverture morphologique de 1,5 m.

`Marches.etat(marche, date)` rend `{ code, libelle, detail }` (`ouvert`, `bientot` à moins
de 30 minutes de la fermeture, `ferme`, `avant`, `termine`). L'heure est convertie dans le
fuseau du fichier par `Intl.DateTimeFormat` (hors ligne, sans dépendre du réglage du
téléphone) ; l'arithmétique de dates se fait sur des dates ISO à midi UTC pour ignorer les
changements d'heure. Une source GeoJSON, quatre couches insérées avant `reperes-modules` :
voile clair, liseré blanc, contour de la couleur de l'état, pastille au sapin avec le nom de
la place à partir du zoom 15,5. Rafraîchissement toutes les 30 secondes (pastilles des fiches
ouvertes, bouton, et carte seulement si un état a changé).

« En saison » = de quinze jours avant le premier `debut` au dernier `fin` : le bouton 🎄
apparaît, la couche est visible d'office et un message l'annonce une fois. Le choix de
l'utilisateur (`soest.marches`) est mémorisé avec la saison : il ne masque pas la suivante.
Fournisseur de recherche « marchés » (priorité 16, score 5 en saison) : « noël »,
« weihnachtsmarkt », nom d'un marché ou d'une place.

### Itinéraire à pied hors ligne (`routage.js`, `build/pieton.py`, phase 1 du 2026-12-01)

**Graphe.** `build/pieton.py` lit en une passe les `highway=*` praticables à pied de
l'emprise (+ 0,004°) : exclus `foot=no|private|use_sidepath`, `access=no|private` sans
`foot=yes`, autoroutes, couloirs intérieurs. Les chemins sont coupés aux carrefours (nœud
partagé ou extrémité) ; une boucle sur un seul carrefour est coupée en deux. Les **places
piétonnes** (`area=yes`) n'ont qu'un pourtour dans OSM : on ajoute une arête droite entre
chaque paire d'entrées quand elle reste dans la place (19 traversées), sinon tout
itinéraire contournerait le Petrikirchhof. Seule la plus grande composante connexe est
gardée (357 arêtes écartées, 115 îlots). Chaque arête porte 12 bits : classe (piéton,
escalier, zone de rencontre, desserte, tertiaire, secondaire, primaire), revêtement (lisse,
pavés, non revêtu), éclairage, passage couvert, parc ou bois (milieu de l'arête dans un
polygone vert, `STRtree`), rampe d'escalier, traversée de place, `wheelchair=no`.

**Fichier.** `SOGRP1` : en-tête JSON (compteurs, noms de rues, position des blocs) puis
tableaux typés alignés sur 4 octets — nœuds `Int32` en millionièmes de degré, extrémités
`Uint32`, attributs et index de nom `Uint16`, tracés en écarts `Int16` depuis le nœud A —
le tout gzippé (0,55 Mo pour 400 km² : toute l'emprise tient, pas seulement la commune).
`routage.js` le décompresse (`DecompressionStream`), pose des vues typées dessus sans
copie, calcule les longueurs, le voisinage (CSR) et une grille de 55 m pour l'accrochage :
≈ 60 ms à l'ouverture.

**Calcul.** A* à tas binaire, heuristique = distance à vol d'oiseau. Le coût d'une arête est
sa longueur × un facteur **toujours ≥ 1** (l'heuristique reste admissible) lu dans une table
de 4 096 entrées par jeu d'options : profil « court » (1, escalier 1,15) ou « agréable »
(chemin piéton 1,15 — 1,0 dans un parc —, desserte 1,4, tertiaire 1,9, secondaire 2,3,
primaire 2,8) ; `sansEscaliers` rend les escaliers infranchissables (× 5 s'ils ont une
rampe) ; `eviterPaves` × 2,2 ; `eclaire` × 2 sans éclairage, × 1,2 si inconnu ; arêtes
dans une zone à contourner × 6. Départ et arrivée s'accrochent au tronçon *praticable* le
plus proche (250 m au plus) et le calcul part des deux extrémités de l'arête. Gare → Markt :
2 ms ; Soest → Bad Sassendorf (5 km) : 2 ms. Le tour (`Routage.tour`) essaie toutes les
permutations (≤ 8 étapes) avec élagage sur les coûts de trajet mémorisés.

**Consignes.** Une étape s'ouvre quand la voie change de nom ou de nature (escalier, place,
passage), ou quand elle tourne de plus de 50° à un vrai carrefour ; le virage se mesure sur
les 12 derniers et 12 premiers mètres. Les étapes ont le format de `itineraires.js`
(`instruction`, `distance`, `lon`, `lat`, `_idx` dans le tracé) : suivi, bandeau, GPX et
enregistrement fonctionnent sans changement.

**Dans `itineraires.js`.** « À pied » est le mode par défaut et passe d'abord par
`Routage` ; le serveur Valhalla ne sert plus que hors de la zone du graphe. Si rien ne
passe sans escalier, on rend le trajet avec escaliers et on le dit. `projeter()` projette
désormais sur les segments (et non sur le sommet le plus proche), en cherchant d'abord
autour du dernier segment connu : un tour qui repasse au même endroit ne saute plus d'un
passage à l'autre. En suivi, à plus de 45 m du tracé avec une position précise à moins de
40 m, l'itinéraire est recalculé depuis la position (au plus toutes les 8 s).

**Affluence.** Aucune mesure de fréquentation n'existe : `Marches.affluence()` l'*estime*
(marché ouvert, du vendredi au dimanche ou après 16 h en semaine) et l'interface le dit
partout où elle s'en sert. Les polygones viennent de `marches-noel.json` au moment du
calcul : mettre à jour les marchés ne demande pas de reconstruire le graphe.

### Plan piéton (`pieton.js`, `carte.js`)

Fond « Topo » : la couche raster s'efface entre les zooms 17 et 17,6 (réglage `pietonAuto`,
activé par défaut — coupé, on retrouve le fondu 19 → 20 du 2026-11-01). Dessous, le style
Protomaps (tuiles de zoom 15 agrandies, géométrie au décimètre) reçoit un contour de
bâtiments (`batiments-contour`). `pieton.js` ajoute, avant `reperes-modules` : remparts,
chemins piétons en tirets (seulement là où le plan vectoriel est visible, la carte
topographique ayant les siens), passages couverts, escaliers (tirets courts et larges, comme
des marches) — ces trois lignes sont tirées du graphe par `Routage.details()`, sans donnée
en double — et les points de `pieton.json`, chacun avec son zoom d'apparition (toilettes,
distributeurs 15 ; grands parkings 14,5 ; bancs 17,5). Recherche : un mot désignant une
nature (« wc », « geldautomat », « banc »…) rend les quatre points les plus proches de la
position, à défaut du centre de la carte.

### Interface « une main » (`interface.js`, `style.css`, `panneau.js`, phase 2 du 2026-12-01)

**Disposition.** Le bas de l'écran porte les commandes ; le haut n'affiche que l'état du
réseau (et, sur ordinateur, la recherche et les boutons fond/thème). `#barre-bas` aligne six
boutons — Chercher, Itinéraire, Autour, Marchés (en saison), Favoris, Plus — dont trois
gardent les identifiants `chip-…` qu'attendent `itineraires.js`, `marches.js` et `lieux.js`.
Le volet `#fiche` monte du bas et s'arrête au-dessus de la barre, qui reste utilisable ; un
second appui sur le bouton du volet ouvert le referme (écouteur en phase de capture, avant
celui du module). Pendant un guidage, le bandeau `#hud` prend la place de la barre
(`body:has(#hud:not([hidden]))`). La colonne de droite (`#flottants`, remplie par
`navigation.js`) porte nord, zoom ±, position ; ses pictogrammes sont des SVG construits
au DOM, les symboles ⌖ ◎ ⇧ manquant dans les polices de certains téléphones.

**Tailles.** Variables `--cible` (48 px), `--barre` (64 px), `--texte-base` (16 px) ; le
« mode gants » (`body.gants`) les passe à 60, 78 et 18 px. Tout bouton, ligne de liste,
interrupteur ou champ a `min-height: var(--cible)`.

**Recherche sur téléphone.** `#recherche` devient une feuille fixée en bas,
`flex-direction: column-reverse` : le champ est au plus près du pouce, les résultats
s'empilent vers le haut, le meilleur juste au-dessus du champ. La page se réduit quand le
clavier sort (`interactive-widget=resizes-content`, Chrome et Firefox) ; pour Safari, la
variable `--clavier` suit `visualViewport` et remonte la feuille d'autant.

**Suivi.** `Navigation.definirMode` : éteint → `centre` (suivi) → `cap` (carte tournée dans
le sens de la marche, réglage `rotationMarche`) → éteint ; un glissement de la carte passe
en `actif` et le bouton devient « Recentrer », qui ramène au suivi précédent. Le cap vient
de la boussole, à défaut de la direction du déplacement. `garderEcran()` tient l'écran
allumé pendant un itinéraire suivi (Wake Lock repris au retour au premier plan). Réglage
`economie` (ou batterie ≤ 20 % hors charge, `navigator.getBattery`) : un
`getCurrentPosition` toutes les 10 s remplace `watchPosition`, la boussole n'est redessinée
que toutes les 600 ms.

**Thème.** `themeMode` = `auto` (défaut), `clair` ou `sombre` ; `theme` est le thème
effectif. En automatique : sombre si le soleil est couché à Soest (`Carte.soleilLeve`,
séries NOAA, sans réseau) ou si le système est en sombre ; revu toutes les 5 minutes et au
retour au premier plan. De nuit, la carte topographique est assombrie
(`raster-brightness-max` 0,6). Les couleurs d'interface sont des variables CSS dont
`build/test_contrastes.mjs` vérifie les rapports (≥ 4,5:1 pour le texte, ≥ 3:1 pour les
contours de champs et le focus).

**Accessibilité.** Volet = `role="dialog"` non modal : le titre reçoit le focus à
l'ouverture, Échap ferme, le focus revient au bouton d'origine. Un `MutationObserver` rend
focalisables (et activables par Entrée/Espace) les lignes cliquables que les modules
ajoutent dans les listes. La recherche est un `combobox` avec `listbox`,
`aria-activedescendant`. `lang="de"` sur les titres de fiches en allemand. Animations CSS
neutralisées sous `prefers-reduced-motion` ; MapLibre saute de lui-même ses animations de
caméra dans ce cas.

**Autour de moi.** Les candidats viennent de `pieton.json`, `sites.json`,
`transports.json` et `marches-noel.json` ; les quatorze plus proches à vol d'oiseau sont
reclassés par `Routage.calculer` (distance réelle à pied, ≈ 2 ms chacun), dix sont montrés.

**Premier chargement.** Le précache passe de 890 fichiers (19,6 Mo) à 147 (11 Mo) : seules
huit plages de glyphes par police (latin, diacritiques, grec, cyrillique, ponctuation) sont
précachées ; les autres arrivent à la demande et, hors ligne, `sw.js` rend un fichier de
glyphes vide plutôt qu'une erreur qui ferait perdre toutes les étiquettes de la tuile.

### Mode 3D (`build/volumes.py`, `carte.js`, phase 4 du 2026-12-01)

**Données.** OpenStreetMap ne donne une hauteur mesurée (`height`) qu'à 12 bâtiments sur
62 611 dans l'emprise ; 10 565 ont un nombre d'étages (× 3 m) ; les 52 086 autres (83 %)
reçoivent une hauteur type selon `building=*` (maison 6,3 m, immeuble 12 m, église 16 m,
garage 2,8 m, bâtiment d'activité 7 m). C'est donc une silhouette de ville plausible, pas
un relevé. Les 52 `building:part` sont pris tels quels et remplacent leur bâtiment (18
contours). Les églises n'ont pas de clocher cartographié : St. Patrokli, la Wiesenkirche
et St. Petri sont des volumes de 25 m, sans leurs tours.

**Toits.** `fill-extrusion` ne dessine que des prismes. Un toit en pente (`roof:shape`
renseigné, ou maison/église sans indication ; 20 382 bâtiments) est approché par des
gradins : le contour rétréci vers l'intérieur (2, 3 ou 5 marches selon la hauteur du
toit), chaque marche posée sur la précédente (`b` = base, `h` = sommet). Les faîtages ne
sont pas orientés.

**Paquet.** Surfaces lues avec le rappel `area` de pyosmium (chemins fermés et relations
multipolygones) ; polygones découpés par tuile du zoom 15 avec une marge de 64 unités
(MapLibre ne dresse pas de mur sur une arête située hors de la tuile) ; tuiles MVT 2.1
encodées à la main (anneau extérieur d'aire positive en repère y-vers-le-bas, trous
d'aire négative), rangées dans un MBTiles (sqlite) que `pmtiles convert` transforme en
archive. Paquet `volumes` ordinaire : installation, reprise, mise à jour et suppression par
le panneau Hors ligne, lecture par `soest://volumes/{z}/{x}/{y}`. Le nom de paquet ne
contient que des lettres : le protocole n'en reconnaît pas d'autres.

**Affichage.** Deux couches d'extrusion : `batiments-3d-detail` (pack, zoom ≥ 15, opacité
pleine — translucides, les gradins se verraient les uns dans les autres) quand le pack est
installé ou le réseau présent ; sinon `batiments-3d`, les volumes simplifiés du fond de
carte, comme avant. `Carte.etat3D()` dit laquelle sert. Bouton « 3D » dans la colonne de
droite (incline la carte à 55°) ; une inclinaison au doigt de plus de 25° allume la 3D
sans toucher à l'angle (`pitchend` porteur d'un `originalEvent`).

**Coupure d'office.** Pendant que la carte bouge en 3D, `render` mesure l'intervalle entre
images ; deux séries de 45 images à moins de 15 images par seconde éteignent la 3D, avec un
message. Batterie ≤ 20 % hors charge : même effet (`Carte.batterieFaible`). Si
l'utilisateur la rallume lui-même, on ne la recoupe plus de la session.

### Adresses (`adresses.js`)
Paquet binaire gzippé (`SOADR1`, en-tête JSON + 4 tableaux alignés : numéro u16, suffixe u16,
lon/lat i32 en millionièmes), décompressé en mémoire au premier usage (paquet installé
seulement). Recherche par mots (abréviations str./pl.), numéro devant ou derrière le nom,
numéro le plus proche sinon ; géocodage inverse par grille de 0,01° ; numéros de maison
dessinés dès le zoom 17. Photon public en secours quand le réseau est là (1 requête / 1,2 s).

### Relief (`relief.js`)
Ombrage (`hillshade`), terrain 3D, courbes calculées sur l'appareil (worker marching squares
→ MVT maison, protocole `courbes://`), altitude d'un point. Exagération réduite (0,22) sur la
carte topographique, qui porte déjà ses propres courbes.

### Mise à jour de l'application (`miseajour.js`, `sw.js`)
Service worker à cache unique versionné par `build` (`data/precache.json`, 147 fichiers) ;
la nouvelle version attend un clic sur le bandeau (`skipWaiting` sur message), revérification
au retour à l'écran, au plus toutes les 15 minutes. Les paquets (`data/fond|contexte|topo|
relief|adresses/`) ne passent jamais par le service worker.

## 4. Recette

Serveur de développement : `python build/serveur.py 8162` (requêtes Range), entrée `soest`
de `.claude/launch.json`. Recette du 2026-11-01 dans le volet Navigateur de l'app de bureau :
fond topographique au zoom 12 et 16, bascule OSM, thème sombre, fiche de la gare de Soest
(RB 59, RB 89, RE 11 avec sens et exploitants), recherche (arrêt + localité + Photon),
adresses hors ligne (« Markt 1 Soest » → 59494 Soest), installation des quatre groupes de
paquets par le panneau Hors ligne, puis **serveur coupé et rechargement** : application
servie par le service worker, carte topographique, arrêts et altitude (99,75 m au Markt)
lus dans l'OPFS, aucune ressource en échec.

Le volet Navigateur ne rend rien tant qu'il est masqué (MapLibre dessine dans
`requestAnimationFrame`) : afficher le volet (`show_pane preview`) avant d'interroger
`queryRenderedFeatures` ou de capturer, sinon on conclut à tort à une carte vide.

Deux recettes automatisées, sans rien à installer (Node ≥ 22, Edge ou Chrome sans interface) :
- `node build/recette_hors_ligne.mjs` — le mode avion : précache, installation du plan,
  **serveur coupé**, puis carte, recherche, itinéraire, marchés, 3D ;
- `node build/recette_reprise.mjs` — le passage du dossier OPFS commun au dossier propre :
  un serveur intégré sert l'**ancien code** (lu dans git au commit `cab7256`), les paquets
  s'installent dans `paquets/`, puis le serveur bascule sur le dossier de travail. Huit
  scénarios : installation neuve ; reprise par déplacement, mise à jour par le bandeau,
  serveur coupé et toute la liste du mode avion ; reprise par copie (`move()` neutralisé
  dans le worker) ; paquet d'une autre application (ni lu, ni déplacé, ni écrasé) et paquet
  périmé ; reprise interrompue à mi-chemin ; installation interrompue du temps de l'ancien
  dossier ; deux onglets en même temps ; `telechargeur.js` d'avant resté en cache. Chaque
  scénario compare le sha256 de chaque morceau relu par `Stockage.lire` à celui du fichier
  publié, et vérifie qu'aucune requête n'est partie vers le serveur.

## 5. Enseignements techniques

Hérités de Rhin supérieur (toujours valables) :
- `isStyleLoaded()` retombe à faux dès qu'une source GeoJSON d'un module charge : `Carte.surStyle`
  teste la présence des couches du style (`getStyle().layers`) et appelle aussitôt.
- `fitBounds` attend sud-ouest puis nord-est.
- Un `[hidden]` HTML est annulé par tout `display:` en CSS : règle globale `[hidden] { display: none !important; }`.
- Protomaps v4 : pas de numéros de maison ni de couche transit (d'où `transports.js`) ; `lang`
  inconnu (`xx`) donne les noms locaux.
- Terrarium : quantifier le canal bleu à 64 près puis WebP sans perte (96 Ko → 19 Ko par tuile).
- Les Releases GitHub ne renvoient pas d'en-tête CORS : les données vivent dans le dépôt Pages.

Propres à Soest :
- **Tuile raster absente → erreur, pas d'octets vides** : avec `new Uint8Array()` MapLibre
  fabrique une image 1 × 1 ; pour le relief l'ombrage voisin échoue (« dem dimension
  mismatch »), pour la topo on obtiendrait des carrés gris. Le protocole lève
  `tuile absente (<paquet>)`, filtré dans l'écouteur `error`.
- **Raster opaque au-dessus du fond vectoriel** plutôt que fond remplacé : hors emprise et
  sous le zoom 10, OpenStreetMap reste visible sans logique supplémentaire ; le prix est
  un calque repère (`reperes-modules`) pour que l'ombrage et les transports s'insèrent entre
  le raster et les lieux.
- **WMS en 512 px** : 35 % plus compact que 4 × 256 px à qualité égale (moins d'en-têtes,
  meilleure compression) ; `tileSize: 512` dans la source MapLibre, adressage un niveau plus bas.
- **Les scripts de build qui écrivent `data/version.json` ne doivent pas tourner en même
  temps** (lecture-modification-écriture sans verrou) : topo et adresses ont été séquencés.
- Extraits Geofabrik + pyosmium pour les adresses et les transports (72 s pour 195 Mo) :
  pas d'Overpass. Les relations de lignes sont lues en première passe pour connaître leurs
  chemins membres avant la seconde.
- `python -c "…"` avec guillemets imbriqués et heredocs longs dans le shell Git Bash de
  Windows : préférer un fichier de script (voir la mémoire « pièges Write / heredoc »).
- **Service worker : deux pièges de mise à jour** (2026-11-01). Le navigateur ne réinstalle un
  worker que si `sw.js` a changé d'un octet : `manifeste.py` y réécrit `const BUILD`. Et un
  worker en attente (bandeau non cliqué) peut être arrêté puis relancé pour l'activation :
  sa variable `APP_CACHE` retombe alors à `initial` et le ménage d'`activate` effacerait le
  cache tout juste rempli — d'où `await cacheActuel()` avant de supprimer les anciens caches
  (défaut trouvé sur rhin-superieur, corrigé dans les deux applications).
- **Mise à jour d'un paquet : la reprise ne doit pas réutiliser les morceaux d'une autre
  version** (2026-11-01). `telechargeur.js` reprenait tout morceau déjà présent de la bonne
  taille ; or les morceaux de 48 Mo d'une nouvelle version ont exactement la même taille que
  les anciens : la carte topographique « mise à jour » gardait son ancien premier morceau sous
  un manifeste neuf (en-tête PMTiles à 1 055 tuiles au lieu de 1 734). Désormais un marqueur
  `en-cours.json` (sha256 visé) est écrit avant le premier octet : un morceau n'est réutilisé
  que si le marqueur, ou le manifeste complet, porte le même sha256 ; sinon le dossier est vidé.
  Vérifié en remplaçant le paquet Adresses par du bruit sous un faux sha256.
- **Une origine, plusieurs applications : l'OPFS est commun** (2026-12-27). Sur GitHub
  Pages, `cristo67000.github.io/soest/`, `/rhin-superieur/`, `/fameck/`… forment **une seule
  origine** : un seul OPFS, un seul `localStorage`, les mêmes bases IndexedDB et les mêmes
  caches pour toutes (seuls les service workers sont cloisonnés par chemin). Le socle
  rangeait les paquets dans `paquets/<clé>`, avec les mêmes clés partout (`fond`,
  `contexte`, `relief`, `adresses`…) : chaque application prenait les paquets de l'autre
  pour les siens (« installé, autre version » sans avoir rien installé), les **lisait** —
  la carte d'une ville servie par les tuiles d'une autre — et les **écrasait** en
  installant les siens. Constaté en publiant Fameck. Chaque application a désormais son
  dossier (`paquets-soest`). Règle : tout ce qui se stocke par origine porte le nom de
  l'application — c'était déjà le cas de `localStorage` (`soest.…`), d'IndexedDB
  (`soest-…`) et des caches (`soest-app-…`). Reste commun, par nature : « Espace utilisé »
  (`navigator.storage.estimate`) compte toute l'origine, et l'effacement des données du
  site dans le navigateur emporte toutes les applications.
- **Reprise des paquets de l'ancien dossier commun** (2026-12-27). Rien dans
  `paquets/<clé>` ne dit quelle application l'a écrit — sauf la somme de contrôle. Un
  paquet dont le manifeste (ou, installation interrompue, le marqueur `en-cours.json`)
  porte un sha256 **publié par Soest** — celui de `data/version.json`, ou un ancien listé
  dans `SHA256_ANCIENS` — est le nôtre : le worker le déplace (`move()`, immédiat ; à défaut
  copie par blocs de 8 Mo). Tout autre paquet est celui d'une autre application : laissé
  intact, jamais lu, il apparaît ici « non installé ». Ordre rejouable après interruption,
  le même qu'à l'installation : marqueur → morceaux → manifeste en dernier → suppression
  de l'ancien ; le dossier commun est effacé quand il ne contient plus aucun paquet.
  Un verrou (Web Locks) empêche deux onglets de se voler les fichiers. Le worker accuse
  réception sous cinq secondes, sans quoi `stockage.js` n'attend pas : un `telechargeur.js`
  d'avant, resté dans le cache du service worker, ignorerait le message et la carte
  resterait bloquée ; les paquets restent alors où ils sont, un message le dit, et la
  reprise est retentée au lancement suivant. Limites assumées : `contexte` est publié à
  l'identique par Soest et Rhin supérieur (même sha256) — la première des deux lancée
  l'emporte, l'autre affiche « Installation incomplète » et le retélécharge (6 Mo) ; un
  paquet écrasé par une autre application avant le correctif est perdu et se réinstalle.
- **Port déjà pris, aucune erreur** (2026-12-27) : sous Windows, deux `http.server` Python
  peuvent écouter le même port (`allow_reuse_address`). `recette_hors_ligne.mjs` (port 8163)
  parlait ainsi au serveur de développement d'une autre application et expirait sur
  « précache du service worker », sans autre indice. `netstat -ano | findstr :8163` avant
  de chercher ailleurs ; `recette_reprise.mjs` embarque son serveur Node, qui refuse un
  port occupé.
- **Une vérification datée finit par mentir** (2026-12-27) : « barre inférieure : six
  commandes » échouait depuis le 23 décembre, le bouton des marchés de Noël n'étant dans
  la barre qu'en saison. La recette attend maintenant cinq commandes hors saison, six en saison.
- **Vert sur carte topographique = zone piétonne** (2026-12-01) : la DTK dessine déjà les
  rues piétonnes et les parcs en vert ; un aplat vert « ouvert » s'y confondait. Les places
  des marchés portent un voile blanc, l'état se lit sur le contour et la pastille.
- **`localhost` et IPv6** (2026-12-01) : le volet Navigateur résout `localhost` en `::1` ;
  `build/serveur.py` n'écoutait qu'en `127.0.0.1` et la page ne recevait rien (l'ancien
  service worker servait alors, sans rien dire, l'application du mois précédent). Le serveur
  écoute désormais sur les deux. Dans ce volet, les requêtes émises par un service worker
  n'aboutissent pas : la recette hors ligne passe par `build/recette_hors_ligne.mjs`
  (navigateur sans interface, serveur réellement coupé), pas par le volet.
- **`rotatestart` n'est pas réservé aux doigts** (2026-12-01) : `easeTo({ bearing })` l'émet
  aussi. Le mode « carte tournée » se coupait donc lui-même au premier changement de cap ;
  l'écouteur ne réagit plus qu'aux événements porteurs d'un `originalEvent`.
- **Géolocalisation refusée dans le volet Navigateur** : `watchPosition` y répond « accès
  refusé », ce qui remet le mode à « éteint ». Pour tester le suivi, remplacer
  `navigator.geolocation.watchPosition` par une fonction vide puis `Navigation.simulerPosition`.
- **Heredocs longs dans Git Bash** (2026-12-01, encore) : un script Python de 200 lignes
  passé par `python - <<'EOF'` échoue sur les apostrophes ; l'écrire dans `build/cache/`
  (ignoré par git) et le lancer.
- **`fetch()` de Node et serveur tué** : les connexions gardées ouvertes font planter le
  processus (assertion d'undici sous Windows) ; la recette sonde les ports avec `net`.
- **Un test qui ne peut pas échouer n'est pas un test** : la sonde « le serveur est
  injoignable » passait par le service worker, qui répond depuis son cache ; retirée, c'est
  le script qui vérifie que le port est fermé avant de recharger.
- Une place OSM peut être faite de plusieurs surfaces qui ne se touchent que par un coin
  (Petrikirchhof nord et sud) : `polygones` est une liste d'anneaux, pas un contour unique.
- Les `historic=memorial` d'OSM sont aux trois quarts des **Stolpersteine** (plaques
  nominatives au sol) : les écarter (`memorial=stolperstein|grave|plaque`), sinon la couche
  « monuments » n'est qu'une liste de noms de personnes.
- `Recherche.chercher()` ne doit pas être appelée en parallèle depuis du code : le
  fournisseur Photon annule la temporisation de l'appel précédent, dont la promesse ne se
  règle alors jamais (sans effet dans l'interface, où chaque frappe remplace la précédente).
- Les émojis dessinés sur canvas (`fillText`) donnent des pictogrammes lisibles sans jeu
  d'icônes à maintenir ; `addImage` les prend avec `pixelRatio: 2` pour rester nets.
- **Lisibilité à fort zoom (2026-11-01)** : plus aucune étiquette en couleur sur la carte —
  ni pour les lieux, ni pour les arrêts de bus (seules les gares gardent leur nom sous le
  zoom 15), ni pour les commerces du fond Protomaps (`text-field` vidé, pictogrammes
  conservés) ; le nom apparaît dans la fiche. Au-delà du dernier niveau de tuiles, la carte
  topographique est agrandie (niveau 16 sur la commune, 15 ailleurs, secours par découpe de
  la tuile parente) ; `raster-opacity` ne passe de 1 à 0 qu'entre les zooms 19 et 20.
