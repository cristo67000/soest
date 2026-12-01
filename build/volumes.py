# -*- coding: utf-8 -*-
"""Pack 3D : volumes des bâtiments de l'emprise, depuis OpenStreetMap.

Paquet à part (`data/volumes/`, clé `volumes` de data/version.json), que
l'application télécharge à la demande : une archive PMTiles de tuiles
vectorielles au zoom 15, une couche `batiments` de polygones à extruder.

Hauteur d'un bâtiment, par ordre de préférence :
  1. `height` (mètres, toit compris) ;
  2. `building:levels` × 3 m (+ `roof:levels` ou hauteur de toit) ;
  3. une hauteur type selon `building=*` (maison 6,3 m, immeuble 12 m, église
     16 m, garage 2,8 m, bâtiment d'activité 7 m…).
Les `building:part` (modèle « Simple 3D Buildings ») sont pris tels quels, et
le bâtiment qui les contient n'est alors plus extrudé lui-même.

Toits : une extrusion ne sait faire que des prismes. Un toit en pente
(`roof:shape` renseigné, ou maison/église sans indication) est approché par des
gradins : le contour rétréci vers l'intérieur à mesure qu'on monte. C'est une
silhouette, pas un relevé — les faîtages ne sont pas orientés.

Propriétés de chaque polygone : `h` sommet, `b` base (mètres), `t` 0 mur /
1 toit, `c` couleur si OSM la donne (`building:colour`, `roof:colour`) ou pour
les églises (grès vert de Soest, ardoise).

Chaîne : pyosmium (surfaces, relations multipolygones comprises) → shapely →
tuiles MVT écrites à la main → MBTiles (sqlite) → `pmtiles convert` → morceaux.

Usage : python build/volumes.py
"""
import collections
import datetime as dt
import gzip
import json
import math
import os
import re
import sqlite3
import struct
import subprocess
import sys
import time

import osmium
import shapely
from shapely.geometry import Polygon, box

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from tuiles import PMTILES, VERSION, charger_version, decouper   # noqa: E402

RACINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PBF = os.path.join(RACINE, "build", "cache", "pbf", "arnsberg-regbez-latest.osm.pbf")
TRAVAIL = os.path.join(RACINE, "build", "cache", "volumes")
CLE = "volumes"
ZOOM = 15
ETENDUE = 4096
MARGE_TUILE = 64          # unités de tuile au-delà du bord : MapLibre n'y dresse pas de mur
LAT0 = 51.5711
KX = 111320 * math.cos(math.radians(LAT0))
KY = 111320

PETITS = {"garage", "garages", "carport", "shed", "hut", "roof", "kiosk", "greenhouse", "cabin", "toilets", "bicycle_shed", "allotment_house", "sty", "cowshed"}
ACTIVITE = {"industrial", "warehouse", "retail", "commercial", "supermarket", "hangar", "barn", "farm_auxiliary", "service", "manufacture", "stable"}
COLLECTIFS = {"apartments", "office", "hospital", "school", "university", "public", "civic", "hotel", "dormitory", "government", "college"}
EGLISES = {"church", "cathedral", "basilica", "chapel", "monastery", "temple", "mosque", "synagogue"}
MAISONS = {"house", "detached", "semidetached_house", "residential", "terrace", "bungalow", "farm", "farmhouse"}
TOITS_PLATS = {"flat", "skillion", "none"}
COULEURS_NOMMEES = {"white": "#f5f5f5", "black": "#2b2b2b", "grey": "#9a9a9a", "gray": "#9a9a9a", "red": "#b3432f", "brown": "#7a5236",
                    "yellow": "#e3cf7a", "beige": "#d9cbb0", "green": "#7f9c75", "blue": "#6f8fb0", "orange": "#cf7b3c", "maroon": "#6e2b22",
                    "silver": "#b9bcc0", "tan": "#cdb48a", "cream": "#efe6cf", "pink": "#e2b2b2"}
GRES_VERT = "#a3ad94"      # églises de Soest : grès vert (Grünsandstein)
ARDOISE = "#5b6168"


def log(*a):
    print(*a, flush=True)


def zone():
    gj = json.load(open(os.path.join(RACINE, "build", "emprise.geojson"), encoding="utf-8"))
    xs = [p[0] for p in gj["geometry"]["coordinates"][0]]
    ys = [p[1] for p in gj["geometry"]["coordinates"][0]]
    return (min(xs), min(ys), max(xs), max(ys))


def nombre(texte):
    """« 12 », « 12.5 m », « 3,5 » → flottant ; None sinon (pieds, texte libre…)."""
    if not texte:
        return None
    m = re.match(r"^\s*(\d+(?:[.,]\d+)?)\s*(m|meter|metre)?\s*$", texte)
    return float(m.group(1).replace(",", ".")) if m else None


def couleur(texte):
    if not texte:
        return None
    t = texte.strip().lower()
    if re.match(r"^#[0-9a-f]{6}$", t):
        return t
    if re.match(r"^#[0-9a-f]{3}$", t):
        return "#" + "".join(c * 2 for c in t[1:])
    return COULEURS_NOMMEES.get(t)


class Lecture(osmium.SimpleHandler):
    """Surfaces `building=*` et `building:part=*` de la zone (chemins fermés et multipolygones)."""

    def __init__(self, z):
        super().__init__()
        self.z = z
        self.objets = []      # (polygone en mètres, étiquettes utiles, est une partie)

    def area(self, a):
        t = a.tags
        partie = t.get("building:part")
        genre = t.get("building")
        if not genre and (not partie or partie == "no"):
            return
        if genre == "no" and not partie:
            return
        z = self.z
        for exterieur in a.outer_rings():
            try:
                bord = [(n.lon, n.lat) for n in exterieur]
            except osmium.InvalidLocationError:
                continue
            if len(bord) < 4 or not (z[0] <= bord[0][0] <= z[2] and z[1] <= bord[0][1] <= z[3]):
                continue
            trous = []
            for interieur in a.inner_rings(exterieur):
                try:
                    trou = [(n.lon * KX, n.lat * KY) for n in interieur]
                except osmium.InvalidLocationError:
                    continue
                if len(trou) >= 4:
                    trous.append(trou)
            p = Polygon([(x * KX, y * KY) for x, y in bord], trous)
            if not p.is_valid:
                p = p.buffer(0)
            if p.is_empty or p.geom_type != "Polygon" or p.area < 4:
                continue
            etiquettes = {k: t.get(k) for k in ("building", "building:part", "height", "min_height", "building:levels", "building:min_level",
                                                "roof:shape", "roof:height", "roof:levels", "building:colour", "roof:colour", "name", "man_made")
                          if t.get(k)}
            self.objets.append((p, etiquettes, bool(partie) and partie != "no"))


def hauteurs(t, poly, compteur):
    """(base, haut des murs, hauteur du toit, toit en pente ?) d'après les étiquettes."""
    genre = t.get("building:part") if t.get("building:part") not in (None, "yes") else t.get("building", "yes")
    forme = t.get("roof:shape")
    pente = forme is not None and forme not in TOITS_PLATS
    if forme is None and genre in (MAISONS | EGLISES):
        pente = True
    rect = poly.minimum_rotated_rectangle
    if rect.geom_type == "Polygon":
        c = list(rect.exterior.coords)
        cote = min(math.hypot(c[0][0] - c[1][0], c[0][1] - c[1][1]), math.hypot(c[1][0] - c[2][0], c[1][1] - c[2][1]))
    else:
        cote = math.sqrt(poly.area)
    toit = nombre(t.get("roof:height"))
    if toit is None and nombre(t.get("roof:levels")):
        toit = nombre(t.get("roof:levels")) * 2.6
    if toit is None:
        toit = min(max(0.4 * cote, 1.5), 9 if genre in EGLISES else 5.5) if pente else 0
    if not pente:
        toit = 0

    base = nombre(t.get("min_height"))
    if base is None:
        base = (nombre(t.get("building:min_level")) or 0) * 3.0
    total = nombre(t.get("height"))
    niveaux = nombre(t.get("building:levels"))
    if total is not None and total > 0:
        compteur["hauteur mesurée (height)"] += 1
        murs = max(total - toit, base + 0.5)
        if total - toit < base + 0.5:
            toit = max(total - murs, 0)
    elif niveaux is not None and niveaux > 0:
        compteur["étages (building:levels)"] += 1
        murs = base + niveaux * 3.0 if t.get("building:min_level") is None else niveaux * 3.0
    else:
        compteur["hauteur type"] += 1
        murs = (2.8 if genre in PETITS else 7.0 if genre in ACTIVITE else 12.0 if genre in COLLECTIFS
                else 16.0 if genre in EGLISES and genre != "chapel" else 8.0 if genre == "chapel" else 6.3)
        if genre in PETITS:
            toit = 0
    murs = max(murs, base + 0.5)
    return base, murs, toit, cote, genre


def volumes(poly, t, compteur):
    """Polygones à extruder pour un bâtiment : [(polygone, base, sommet, type, couleur)]."""
    base, murs, toit, cote, genre = hauteurs(t, poly, compteur)
    eglise = genre in EGLISES
    c_mur = couleur(t.get("building:colour")) or (GRES_VERT if eglise else None)
    c_toit = couleur(t.get("roof:colour")) or (ARDOISE if eglise else None)
    sortie = [(poly, base, murs, 0, c_mur)]
    if toit >= 0.8 and poly.area >= 20:
        n = 2 if toit < 6 else 3 if toit < 12 else 5       # une flèche d'église mérite plus de gradins
        rayon = cote / 2
        for i in range(1, n + 1):
            reduit = poly.buffer(-rayon * 0.95 * i / (n + 1), join_style=2)
            if reduit.is_empty:
                break
            morceaux = [reduit] if reduit.geom_type == "Polygon" else [g for g in getattr(reduit, "geoms", []) if g.geom_type == "Polygon"]
            for m in morceaux:
                if m.area >= 3:
                    sortie.append((m, murs + toit * (i - 1) / n, murs + toit * i / n, 1, c_toit))
        compteur["toits en gradins"] += 1
    return sortie


# ---------- tuiles vectorielles (Mapbox Vector Tile 2.1, écrites à la main) ----------
def varint(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def champ(numero, type_fil, donnees):
    cle = varint((numero << 3) | type_fil)
    if type_fil == 2:
        return cle + varint(len(donnees)) + donnees
    return cle + donnees


def zigzag(n):
    return (n << 1) ^ (n >> 63)


def aire_signee(anneau):
    return sum(anneau[i][0] * anneau[(i + 1) % len(anneau)][1] - anneau[(i + 1) % len(anneau)][0] * anneau[i][1] for i in range(len(anneau))) / 2


def geometrie_mvt(poly, vers_tuile):
    """Commandes MVT d'un polygone : extérieur d'aire positive (y vers le bas), trous d'aire négative."""
    commandes = []
    curseur = [0, 0]
    for rang, anneau in enumerate([poly.exterior] + list(poly.interiors)):
        pts = []
        for x, y in list(anneau.coords)[:-1]:
            p = vers_tuile(x, y)
            if not pts or p != pts[-1]:
                pts.append(p)
        if len(pts) > 1 and pts[0] == pts[-1]:
            pts.pop()
        if len(pts) < 3:
            if rang == 0:
                return None
            continue
        aire = aire_signee(pts)
        if aire == 0:
            if rang == 0:
                return None
            continue
        if (aire > 0) != (rang == 0):
            pts.reverse()
        commandes.append((1 << 3) | 1)                                   # MoveTo × 1
        commandes += [zigzag(pts[0][0] - curseur[0]), zigzag(pts[0][1] - curseur[1])]
        commandes.append(((len(pts) - 1) << 3) | 2)                      # LineTo × (n − 1)
        for i in range(1, len(pts)):
            commandes += [zigzag(pts[i][0] - pts[i - 1][0]), zigzag(pts[i][1] - pts[i - 1][1])]
        commandes.append((1 << 3) | 7)                                   # ClosePath
        curseur = list(pts[-1])
    return b"".join(varint(c) for c in commandes) if commandes else None


class Tuile:
    def __init__(self):
        self.cles, self.valeurs, self.rang_cle, self.rang_valeur = [], [], {}, {}
        self.entites = []

    def indice(self, cle, valeur):
        if cle not in self.rang_cle:
            self.rang_cle[cle] = len(self.cles)
            self.cles.append(cle)
        if valeur not in self.rang_valeur:
            self.rang_valeur[valeur] = len(self.valeurs)
            self.valeurs.append(valeur)
        return self.rang_cle[cle], self.rang_valeur[valeur]

    def ajouter(self, geometrie, proprietes):
        etiquettes = b""
        for k, v in proprietes.items():
            a, b = self.indice(k, v)
            etiquettes += varint(a) + varint(b)
        self.entites.append(champ(2, 2, etiquettes) + champ(3, 0, varint(3)) + champ(4, 2, geometrie))   # type 3 = polygone

    def encoder(self):
        couche = champ(15, 0, varint(2)) + champ(1, 2, b"batiments")
        for e in self.entites:
            couche += champ(2, 2, e)
        for k in self.cles:
            couche += champ(3, 2, k.encode("utf-8"))
        for v in self.valeurs:
            if isinstance(v, str):
                couche += champ(4, 2, champ(1, 2, v.encode("utf-8")))
            elif isinstance(v, float):
                couche += champ(4, 2, champ(2, 5, struct.pack("<f", v)))
            else:
                couche += champ(4, 2, champ(5, 0, varint(v)))
        couche += champ(5, 0, varint(ETENDUE))
        return champ(3, 2, couche)


def tuile_de(lon, lat):
    n = 1 << ZOOM
    x = (lon + 180) / 360 * n
    y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
    return x, y


def main():
    if not os.path.exists(PBF):
        log("Extrait Geofabrik absent :", PBF)
        return 1
    z = zone()
    t0 = time.time()
    lecture = Lecture(z)
    lecture.apply_file(PBF, locations=True)
    log("Lecture : %d surfaces bâties dans l'emprise (%.0f s)" % (len(lecture.objets), time.time() - t0))

    # Simple 3D Buildings : un bâtiment décrit par des parties ne s'extrude plus lui-même
    polys = [o[0] for o in lecture.objets]
    parties = [i for i, o in enumerate(lecture.objets) if o[2]]
    contours = [i for i, o in enumerate(lecture.objets) if not o[2]]
    remplaces = set()
    if parties:
        arbre = shapely.STRtree([polys[i] for i in contours])
        points = [polys[i].representative_point() for i in parties]
        paires = arbre.query(points, predicate="within")
        couvert = collections.Counter()
        for rang_partie, rang_contour in zip(paires[0].tolist(), paires[1].tolist()):
            couvert[contours[rang_contour]] += polys[parties[rang_partie]].area
        remplaces = {i for i, aire in couvert.items() if aire >= 0.5 * polys[i].area}

    compteur = collections.Counter()
    tous = []
    hauts = []
    for i, (poly, t, partie) in enumerate(lecture.objets):
        if i in remplaces:
            compteur["contours remplacés par leurs parties"] += 1
            continue
        compteur["parties (building:part)" if partie else "bâtiments"] += 1
        vols = volumes(shapely.simplify(poly, 0.15), t, compteur)
        tous.extend(vols)
        hauts.append((max(v[2] for v in vols), t.get("name", ""), t.get("building") or t.get("building:part"), partie))

    # découpe en tuiles
    n = 1 << ZOOM
    tuiles = collections.defaultdict(Tuile)
    for poly, base, sommet, genre, teinte in tous:
        minx, miny, maxx, maxy = poly.bounds
        x1, y2 = tuile_de(minx / KX, miny / KY)
        x2, y1 = tuile_de(maxx / KX, maxy / KY)
        props = {"h": round(float(sommet), 1), "b": round(float(base), 1), "t": int(genre)}
        if teinte:
            props["c"] = teinte
        for tx in range(int(x1), int(x2) + 1):
            for ty in range(int(y1), int(y2) + 1):
                def vers_tuile(x, y, tx=tx, ty=ty):
                    fx, fy = tuile_de(x / KX, y / KY)
                    return (round((fx - tx) * ETENDUE), round((fy - ty) * ETENDUE))
                # rectangle de la tuile (+ marge) en mètres locaux : latitude ↔ y de tuile par Mercator
                ouest = ((tx - MARGE_TUILE / ETENDUE) / n * 360 - 180) * KX
                est = ((tx + 1 + MARGE_TUILE / ETENDUE) / n * 360 - 180) * KX
                nord = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (ty - MARGE_TUILE / ETENDUE) / n)))) * KY
                sud = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (ty + 1 + MARGE_TUILE / ETENDUE) / n)))) * KY
                morceau = poly if (minx >= ouest and maxx <= est and miny >= sud and maxy <= nord) else poly.intersection(box(ouest, sud, est, nord))
                for g in ([morceau] if morceau.geom_type == "Polygon" else [m for m in getattr(morceau, "geoms", []) if m.geom_type == "Polygon"]):
                    if g.is_empty:
                        continue
                    geometrie = geometrie_mvt(g, vers_tuile)
                    if geometrie:
                        tuiles[(tx, ty)].ajouter(geometrie, props)

    # MBTiles → PMTiles → morceaux
    os.makedirs(TRAVAIL, exist_ok=True)
    mbtiles = os.path.join(TRAVAIL, "volumes.mbtiles")
    pmtiles = os.path.join(RACINE, "data", CLE + ".pmtiles")
    for chemin in (mbtiles, pmtiles):
        if os.path.exists(chemin):
            os.remove(chemin)
    base = sqlite3.connect(mbtiles)
    base.execute("CREATE TABLE metadata (name TEXT, value TEXT)")
    base.execute("CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB)")
    base.execute("CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row)")
    meta = {"name": "Volumes des bâtiments, Soest et environs", "format": "pbf", "type": "overlay", "version": "1",
            "minzoom": str(ZOOM), "maxzoom": str(ZOOM), "bounds": ",".join("%.5f" % v for v in z),
            "center": "%.5f,%.5f,%d" % ((z[0] + z[2]) / 2, (z[1] + z[3]) / 2, ZOOM),
            "attribution": "© les contributeurs OpenStreetMap",
            "json": json.dumps({"vector_layers": [{"id": "batiments", "minzoom": ZOOM, "maxzoom": ZOOM,
                                                   "fields": {"h": "Number", "b": "Number", "t": "Number", "c": "String"}}]})}
    base.executemany("INSERT INTO metadata VALUES (?, ?)", meta.items())
    octets = 0
    for (tx, ty), tuile in tuiles.items():
        donnees = gzip.compress(tuile.encoder(), compresslevel=9, mtime=0)
        octets += len(donnees)
        base.execute("INSERT INTO tiles VALUES (?, ?, ?, ?)", (ZOOM, tx, n - 1 - ty, donnees))
    base.commit()
    base.close()
    r = subprocess.run([PMTILES, "convert", "-q", mbtiles, pmtiles], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode != 0 or not os.path.exists(pmtiles):
        log(r.stdout, r.stderr)
        return 1
    taille = os.path.getsize(pmtiles)
    morceaux, sha = decouper(pmtiles, CLE)
    os.remove(pmtiles)
    try:
        date_osm = (osmium.io.Reader(PBF).header().get("osmosis_replication_timestamp") or "")[:10]
    except Exception:
        date_osm = ""
    version = charger_version()
    version["paquets"][CLE] = {
        "nom": "Bâtiments 3D (volumes)", "type": "vector", "taille": taille, "taille_morceau": 48_000_000,
        "morceaux": morceaux, "sha256": sha, "zoom_min": ZOOM, "zoom_max": ZOOM, "tuiles": len(tuiles),
        "batiments": compteur["bâtiments"] + compteur["parties (building:part)"],
        "osm": date_osm or time.strftime("%Y-%m-%d", time.localtime(os.path.getmtime(PBF))), "source": "OpenStreetMap",
    }
    version["build"] = dt.datetime.now().strftime("%Y-%m-%d %H:%M")
    with open(VERSION, "w", encoding="utf-8") as f:
        json.dump(version, f, ensure_ascii=False, indent=1)

    log("Volumes : %d polygones à extruder dans %d tuiles (zoom %d)" % (len(tous), len(tuiles), ZOOM))
    for k, v in sorted(compteur.items()):
        log("   %-42s %6d" % (k, v))
    log("Les plus hauts :")
    for h, nom, genre, partie in sorted(hauts, reverse=True)[:14]:
        log("   %5.1f m  %-34s %s%s" % (h, nom or "(sans nom)", genre, " · partie" if partie else ""))
    log("Paquet « %s » : %.2f Mo, %d morceau(x), tuiles %.2f Mo gzip (%.0f s)" % (CLE, taille / 1e6, len(morceaux), octets / 1e6, time.time() - t0))
    return 0


if __name__ == "__main__":
    sys.exit(main())
