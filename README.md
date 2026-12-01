# Soest — carte hors ligne de la ville et de ses environs

Application web installable (PWA) de navigation et de géolocalisation couvrant **Soest
(Westphalie, Rhénanie-du-Nord-Westphalie) et ses environs dans un rayon de 10 km** —
Bad Sassendorf, Welver, Lippetal (sud), Möhnesee, Ense, Werl… — utilisable **sans réseau**
une fois les paquets téléchargés (≈ 99 Mo en tout).

**En ligne : <https://cristo67000.github.io/soest/>** — à ouvrir dans Chrome (Android) ou
Safari (iPhone), puis « Ajouter à l'écran d'accueil » et bouton « Hors ligne » pour
télécharger les cartes.

- **Carte topographique officielle du Land** (DTK10/25/50, Geobasis NRW, licence
  Datenlizenz Deutschland – Zero 2.0) : nette jusqu'au 1:10 000 — bâtiments, chemins,
  courbes de niveau, lieux-dits, toponymes ; nette jusqu'au zoom 17 sur la commune de Soest.
  Bouton « Topo » / « OSM » pour basculer.
- **Fond OpenStreetMap très détaillé** (Protomaps, zoom 15) : rues et chemins, bâtiments,
  commerces et services, rivières, forêts, villages ; noms locaux ou en français,
  bâtiments 3D. Contexte Europe pour le dézoom.
- **Relief** : ombrage, courbes de niveau calculées sur l'appareil, terrain 3D, altitude
  d'un point (EU-DEM 25 m).
- **Transports** : gare de Soest et haltes (RE 11, RB 59, RB 89), 655 arrêts de bus,
  tracés des lignes, lignes desservant chaque arrêt (OpenStreetMap ; pas d'horaires).
- **Lieux et services publics cliquables** : 370 musées, églises, châteaux, tours,
  parcs, théâtres, mairies, bibliothèques, piscines et thermes, hôpitaux, pharmacies,
  police, poste… Chaque fiche donne l'état d'ouverture et les horaires en français
  (quand OpenStreetMap les connaît), le téléphone, le site web, un descriptif tiré de
  Wikipédia (86 lieux) et une photo Wikimedia Commons créditée (75 lieux). Les
  lieux se cherchent par nom ou par catégorie (« piscine », « pharmacie »).
- **Marchés de Noël 2026** (bouton 🎄, affiché d'office pendant la saison) : le Soester
  Weihnachtsmarkt sur ses quatre places (Marktplatz, Petrikirchhof, Domplatz, Vreithof),
  celui de Bad Sassendorf et son marché de Noël canin. Places dessinées sur la carte,
  pastille « Ouvert / Ferme dans 20 min / Fermé » calculée sur l'appareil à l'heure
  allemande, horaires par jour, rendez-vous, source officielle et date de vérification.
  Disponible sans réseau comme le reste de l'application.
- **Adresses hors ligne** : 36 478 adresses OpenStreetMap, numéros de maison sur la carte,
  adresse la plus proche d'un point ; recherche en ligne de secours (Photon).
- **Mes lieux** : adresses, lieux et coordonnées GPS (décimal, DMS, lien geo:) ajoutés par
  appui long, depuis la position ou par saisie ; catégories, notes, import/export
  GeoJSON, GPX, CSV.
- **Itinéraire à pied sans réseau** : calculé sur l'appareil dans toute la zone de la carte
  (graphe OpenStreetMap de 3 000 km de voies, 0,55 Mo), au plus court ou au plus agréable,
  avec les options « éviter les escaliers », « éviter les pavés », « préférer les rues
  éclairées » et « contourner les places du marché à l'affluence » ; feuille de route en
  français, suivi pas à pas, **recalcul automatique** quand on s'écarte, **tour des places
  du marché** dans l'ordre le plus court.
- **Plan piéton net à fort zoom** : au-delà du zoom 17, le plan vectoriel remplace la carte
  topographique agrandie — façades, numéros, chemins, escaliers, passages couverts,
  remparts — avec 2 500 points utiles cliquables : bancs, toilettes, points d'eau,
  fontaines, distributeurs, parkings, arceaux à vélos, défibrillateurs, boîtes aux lettres,
  abris, aires de jeux, taxis. « toilettes », « banc », « distributeur »… dans la recherche
  donnent les plus proches.
- **Navigation** : position et cap (boussole), carte orientée, guidage à vol d'oiseau,
  itinéraires voiture et vélo calculés en ligne (Valhalla, OSRM) puis **enregistrés pour
  le hors ligne**, enregistrement de traces GPX.

- **Mode 3D** (bouton « 3D », ou inclinaison de la carte à deux doigts) : volumes des
  62 000 bâtiments de la carte, hauteurs et étages d'OpenStreetMap, toits en pente
  esquissés en gradins, églises en grès vert. Le pack « Bâtiments 3D » (1,8 Mo) se
  télécharge à part pour le hors-ligne ; la 3D s'éteint d'elle-même si l'appareil peine
  ou si la batterie est faible. Terrain en relief en option (paquet Relief).
- **Faite pour marcher, d'une main, de nuit, avec des gants** : les commandes sont dans une
  barre en bas de l'écran (Chercher, Itinéraire, Autour, Marchés, Favoris, Plus), toutes
  les cibles tactiles font au moins 48 px (60 px en « mode gants »), la recherche s'ouvre
  juste au-dessus du clavier. Bouton de position en un geste : suivre, tourner la carte
  dans le sens de la marche, recentrer après avoir déplacé la carte. Écran maintenu allumé
  pendant un guidage, **économie de batterie** (position toutes les 10 s, d'office sous
  20 %), **thème sombre automatique** du coucher au lever du soleil à Soest.
- **Autour de moi** : toilettes, restaurants, cafés, bars, distributeurs, bancs, eau,
  parkings, arrêts, curiosités, pharmacies — les dix plus proches, classés par vraie
  distance à pied, avec leur état d'ouverture quand OpenStreetMap connaît les horaires.
- **Accessible** : contrastes WCAG AA vérifiés par un test, navigation au clavier,
  libellés pour lecteurs d'écran, noms allemands annoncés en allemand, animations coupées
  si le système le demande. Interface en français, noms de lieux en allemand comme sur les
  panneaux, avec un petit lexique ; « gare » ou « hôtel de ville » se cherchent en français.

Tout reste sur l'appareil : aucun compte, aucune télémétrie.

## Paquets téléchargeables (bouton « Hors ligne »)

| Paquet | Poids | Contenu |
|---|---|---|
| Fond de carte | 16 Mo | tuiles vectorielles OSM zoom 0 → 15 (10 Mo) + Europe dézoomée (6 Mo) |
| Carte topographique | 80 Mo | DTK officielle, tuiles 512 px WebP, zoom 6 → 16 partout, 17 sur la commune de Soest |
| Relief | 2,4 Mo | altitudes Terrarium (EU-DEM 25 m) zoom 0 → 13 |
| Adresses | 0,3 Mo | 36 478 adresses, 2 303 rues, 148 localités |
| Bâtiments 3D | 1,8 Mo | volumes de 62 663 bâtiments et parties (tuiles vectorielles, zoom 15) ; facultatif, pour le mode 3D sans réseau |

Le bouton **« Télécharger le plan de Soest · 16 Mo »** installe d'un geste le fond de carte
et les adresses ; le bouton « Hors ligne » affiche en permanence l'état du réseau et de la
carte (« En ligne · carte prête », « Hors ligne · carte disponible »…).

Les arrêts et lignes de transport (1,6 Mo) et les lieux publics avec leurs photos
(4,6 Mo) font partie de l'application elle-même, de même que les marchés de Noël (11 Ko),
le graphe d'itinéraire à pied (0,55 Mo) et les détails piétons (0,12 Mo).

## Marchés de Noël : mise à jour annuelle

Tout tient dans [data/marches-noel.json](data/marches-noel.json), à modifier à la main :

1. Changer `saison`, `titre` et `verifie` en tête de fichier.
2. Pour chaque marché : `debut`, `fin` (AAAA-MM-JJ), `horaires` par jour (`lun` … `dim`,
   liste de plages `["11:00", "20:00"]` ; un jour absent est un jour fermé), `exceptions`
   datées (`"2026-11-22": []` pour un jour fermé), `rendez_vous`, `source` (URL de
   l'organisateur) et `verifie` (date du relevé). **Rien ne s'ajoute sans source.**
3. Si les places ont changé, adapter le bloc `osm` des lieux (identifiants des chemins
   OpenStreetMap), puis `python build/marches.py` recalcule `polygones`, `lon` et `lat`.
4. `python build/manifeste.py`, puis `node build/recette_hors_ligne.mjs`.

L'application met la couche en avant quinze jours avant le premier marché et la retire
après le dernier soir ; les heures sont interprétées dans le fuseau `Europe/Berlin`.
Relevé du 1er décembre 2026 — non repris, parce qu'ils sont hors de la carte (±10 km) et
que leurs dates ne viennent que de portails d'événements, sans horaires officiels : Werl
(annoncé du 4 au 13 décembre) et Lippstadt (annoncé du 25 novembre au 23 décembre).

## Développement

Aucune compilation : fichiers statiques. Serveur local avec requêtes Range (indispensable
pour PMTiles) :

```bash
python build/serveur.py 8162
```

Reconstruction des données (Python 3.11, `shapely`, `numpy`, `Pillow`, `osmium`,
`build/pmtiles.exe` à télécharger depuis les versions de go-pmtiles, et l'extrait
Geofabrik `arnsberg-regbez-latest.osm.pbf` dans `build/cache/pbf/`) :

```bash
python build/emprise.py      # carré de ±10 km autour de Soest
python build/tuiles.py       # fond Protomaps + contexte Europe
python build/relief.py       # tuiles d'altitude
python build/topo.py         # carte topographique officielle (WMS Geobasis NRW)
python build/adresses.py     # index d'adresses
python build/transports.py   # arrêts et lignes
python build/sites.py        # lieux et services publics (+ Wikipédia, photos Commons)
python build/marches.py      # contours des places des marchés de Noël
python build/pieton.py       # graphe d'itinéraire à pied + bancs, toilettes, fontaines…
python build/volumes.py      # pack 3D : volumes des bâtiments
python build/icones.py && python build/manifeste.py
```

Tests du calcul d'itinéraire sur le vrai graphe (19 vérifications : distances, symétrie,
options, tour) : `node build/test_routage.mjs`.

Contrastes de l'interface (20 couples texte/fond, thèmes clair et sombre, seuils WCAG AA) :
`node build/test_contrastes.mjs`.

Recette « mode avion » automatisée (serveur lancé, précache attendu, plan de Soest
et pack 3D installés, **serveur coupé**, rechargement, puis 29 vérifications : tuiles de la
carte, recherche d'adresse et de lieu, itinéraire à pied, marchés de Noël, barre inférieure,
« autour de moi », glyphes, mode 3D…) : `node build/recette_hors_ligne.mjs` (Node ≥ 22, Edge ou
Chrome installé).

Les scripts qui écrivent `data/version.json` (tuiles, relief, topo, adresses, volumes) se lancent
l'un après l'autre, jamais en parallèle. Voir [ARCHITECTURE.md](ARCHITECTURE.md) pour les
choix techniques et les pièges rencontrés.

## Données et licences

- Carte topographique : © [Geobasis NRW](https://www.bezreg-koeln.nrw.de/geobasis-nrw),
  Datenlizenz Deutschland – Zero – Version 2.0 (service WMS `wms_nw_dtk`).
- Fond de carte, adresses, transports, graphe piéton, détails piétons : © les contributeurs
  [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL) ; tuiles
  [Protomaps](https://protomaps.com), extrait [Geofabrik](https://download.geofabrik.de).
- Descriptifs des lieux : [Wikipédia](https://fr.wikipedia.org) et Wikidata (CC BY-SA 4.0),
  article lié depuis chaque fiche ; photos : Wikimedia Commons, licence et auteur indiqués
  sous chaque image (seules les images sous licence libre sont embarquées).
- Marchés de Noël : dates et horaires relevés sur les sites des organisateurs
  ([so-ist-soest.de](https://www.so-ist-soest.de/de/veranstaltungen/winter/weihnachtsmarkt.php),
  Wirtschaft und Marketing Soest GmbH ; [badsassendorf.de](https://www.badsassendorf.de/de/neusta-events/weihnachtsmarkt-bad-sassendorf)),
  textes rédigés pour l'application ; contours des places © les contributeurs OpenStreetMap.
- Relief : Terrain Tiles (Mapzen/AWS), EU-DEM © Union européenne, Copernicus.
- Itinéraires : serveurs publics [Valhalla](https://valhalla.openstreetmap.de) (FOSSGIS) et
  [OSRM](https://project-osrm.org). Recherche en ligne : [Photon](https://photon.komoot.io).
- Polices Noto Sans (OFL), MapLibre GL JS (BSD), pmtiles.js (BSD), @protomaps/basemaps (BSD).
