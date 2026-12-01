# -*- coding: utf-8 -*-
"""Plan piéton : graphe d'itinéraire à pied et points de détail, depuis OpenStreetMap.

Une seule lecture de l'extrait Geofabrik (pyosmium), deux fichiers précachés :

  data/graphe-pieton.bin   graphe compact (gzip) pour le calcul d'itinéraire sur
                           l'appareil (routage.js) : nœuds = carrefours, arêtes =
                           tronçons avec leur tracé, leur nom et leurs attributs
                           (escalier, revêtement, éclairage, passage, parc…) ;
  data/pieton.json         bancs, toilettes, points d'eau, fontaines, distributeurs,
                           parkings, arceaux à vélos, défibrillateurs, boîtes aux
                           lettres, abris, aires de jeux, taxis, restaurants, cafés
                           et bars (ceux qui ont un nom) + tracé des remparts.

Format du graphe (petit-boutiste, tout aligné sur 4 octets, puis gzip) :
  "SOGRP1\\n\\0" · u32 longueur de l'en-tête · en-tête JSON · puis, aux positions
  données par l'en-tête : noeuds Int32[2N] (lon, lat en millionièmes de degré),
  aretesA Uint32[E], aretesB Uint32[E], traces Uint32[E+1] (indices dans `points`),
  attributs Uint16[E], noms Uint16[E], points Int16[2P] (écarts successifs depuis A,
  points intermédiaires seulement).

Attributs d'une arête (Uint16) :
  bits 0-2  classe : 0 piéton (footway, path, pedestrian, cycleway…), 1 escalier,
            2 zone de rencontre, 3 desserte (residential, service, track…),
            4 tertiaire, 5 secondaire, 6 primaire
  bits 3-4  revêtement : 0 inconnu, 1 lisse, 2 pavés, 3 non revêtu
  bits 5-6  éclairage : 0 inconnu, 1 éclairé, 2 non éclairé
  bit 7     passage couvert (sous un bâtiment, arcade)
  bit 8     dans un parc, un jardin ou un bois
  bit 9     escalier muni d'une rampe ou d'une goulotte (poussette, fauteuil, vélo)
  bit 10    traversée d'une place piétonne (arête ajoutée, absente d'OSM)
  bit 11    déconseillé en fauteuil (wheelchair=no)

Usage : python build/pieton.py
"""
import collections
import gzip
import json
import math
import os
import struct
import sys
import time

import numpy as np
import osmium
import shapely
from shapely.geometry import LineString, Point, Polygon

RACINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PBF = os.path.join(RACINE, "build", "cache", "pbf", "arnsberg-regbez-latest.osm.pbf")
SORTIE_GRAPHE = os.path.join(RACINE, "data", "graphe-pieton.bin")
SORTIE_POINTS = os.path.join(RACINE, "data", "pieton.json")
MARGE = 0.004                      # degrés (~300 à 450 m) autour de l'emprise
LAT0 = 51.5711
KX = 111320 * math.cos(math.radians(LAT0))
KY = 111320

CLASSES = {
    "footway": 0, "path": 0, "pedestrian": 0, "cycleway": 0, "bridleway": 0, "platform": 0,
    "steps": 1,
    "living_street": 2,
    "residential": 3, "service": 3, "track": 3, "unclassified": 3, "road": 3,
    "tertiary": 4, "tertiary_link": 4,
    "secondary": 5, "secondary_link": 5,
    "primary": 6, "primary_link": 6, "trunk": 6, "trunk_link": 6,
}
A_PIED_OUI = ("yes", "designated", "permissive", "destination", "customers", "official")
LISSE = {"asphalt", "paved", "concrete", "paving_stones", "concrete:plates", "concrete:lanes", "metal", "wood", "chipseal", "bricks", "brick"}
PAVES = {"sett", "cobblestone", "unhewn_cobblestone", "cobblestone:flattened"}
NON_REVETU = {"compacted", "fine_gravel", "gravel", "ground", "dirt", "earth", "grass", "sand", "mud", "unpaved",
              "pebblestone", "woodchips", "grass_paver", "rock"}
TYPES_POINTS = ["banc", "toilettes", "eau", "fontaine", "dab", "parking", "velo", "defibrillateur", "boite", "abri", "jeux", "taxi",
                "restaurant", "cafe", "bar"]


def log(*a):
    print(*a, flush=True)


def zone():
    gj = json.load(open(os.path.join(RACINE, "build", "emprise.geojson"), encoding="utf-8"))
    xs = [p[0] for p in gj["geometry"]["coordinates"][0]]
    ys = [p[1] for p in gj["geometry"]["coordinates"][0]]
    return (min(xs) - MARGE, min(ys) - MARGE, max(xs) + MARGE, max(ys) + MARGE)


def metres(lon, lat):
    return (lon * KX, lat * KY)


def attributs_voie(t):
    """Classe et drapeaux d'un chemin `highway`, ou None s'il n'est pas praticable à pied."""
    h = t.get("highway")
    classe = CLASSES.get(h)
    if classe is None:
        return None
    pied = t.get("foot")
    if pied in ("no", "private", "use_sidepath", "discouraged"):
        return None
    if pied not in A_PIED_OUI:
        if t.get("access") in ("no", "private", "military", "agricultural", "forestry", "delivery"):
            return None
        if h in ("trunk", "trunk_link") and t.get("sidewalk") in (None, "no", "none", "separate"):
            return None
        if t.get("motorroad") == "yes":
            return None
    if t.get("indoor") == "yes" or t.get("level") not in (None, "0"):
        return None                                   # couloirs intérieurs, niveaux de parking
    a = classe
    s = t.get("surface")
    a |= (1 if s in LISSE else 2 if s in PAVES else 3 if s in NON_REVETU else 0) << 3
    lit = t.get("lit")
    a |= (0 if lit is None else 2 if lit in ("no", "disused") else 1) << 5
    if t.get("tunnel") == "building_passage" or t.get("covered") in ("yes", "arcade", "colonnade"):
        a |= 1 << 7
    if classe == 1 and any(t.get(k) in ("yes", "automatic", "separate") for k in ("ramp", "ramp:stroller", "ramp:wheelchair", "ramp:bicycle")):
        a |= 1 << 9
    if t.get("wheelchair") == "no":
        a |= 1 << 11
    return a


def point_detail(t):
    """(type, propriétés) d'un objet utile au piéton, ou None."""
    am = t.get("amenity")
    p = {}

    def copier(*cles):
        for c in cles:
            if t.get(c):
                p[c.replace(":", "_")] = t.get(c)[:120]

    if am == "bench":
        return ("banc", p)
    if am == "toilets":
        if t.get("access") in ("private", "no"):
            return None
        copier("fee", "wheelchair", "opening_hours", "changing_table", "name", "access")
        return ("toilettes", p)
    if am == "drinking_water":
        return ("eau", p)
    if am == "fountain":
        copier("name", "drinking_water")
        return ("fontaine", p)
    if am == "atm" or (am == "bank" and t.get("atm") == "yes"):
        copier("operator", "brand", "name", "opening_hours", "wheelchair")
        return ("dab", p)
    if am == "parking":
        if t.get("access") in ("private", "no", "permit", "residents", "delivery", "employees"):
            return None
        copier("name", "capacity", "fee", "parking", "capacity:disabled", "maxstay", "opening_hours", "access")
        return ("parking", p)
    if am == "bicycle_parking":
        if t.get("access") in ("private", "no"):
            return None
        copier("capacity", "covered", "bicycle_parking")
        return ("velo", p)
    if t.get("emergency") == "defibrillator":
        copier("defibrillator:location", "opening_hours", "indoor", "access", "operator")
        return ("defibrillateur", p)
    if am == "post_box":
        copier("collection_times", "operator")
        return ("boite", p)
    if am == "shelter" and t.get("shelter_type") not in ("public_transport",):
        copier("shelter_type", "name")
        return ("abri", p)
    if t.get("leisure") == "playground":
        if t.get("access") in ("private", "no"):
            return None
        copier("name")
        return ("jeux", p)
    if am == "taxi":
        copier("name", "phone")
        return ("taxi", p)
    # Où manger, boire, se réchauffer : seulement les établissements nommés
    genre = ("restaurant" if am in ("restaurant", "fast_food", "food_court")
             else "cafe" if am in ("cafe", "ice_cream") or t.get("shop") in ("bakery", "pastry", "confectionery")
             else "bar" if am in ("pub", "bar", "biergarten") else None)
    if genre and t.get("name"):
        copier("name", "cuisine", "opening_hours", "phone", "wheelchair", "outdoor_seating", "diet:vegetarian", "addr:street", "addr:housenumber")
        site = t.get("website") or t.get("contact:website")
        if site and site.startswith("http"):
            p["website"] = site[:160]
        if not p.get("phone") and t.get("contact:phone"):
            p["phone"] = t.get("contact:phone")[:40]
        return (genre, p)
    return None


class Lecture(osmium.SimpleHandler):
    def __init__(self, z):
        super().__init__()
        self.z = z
        self.voies = []        # (noeuds, coords, attributs, nom, surface_pietonne)
        self.verts = []        # polygones (mètres) : parcs, jardins, bois
        self.points = []       # [type, lon, lat, props]
        self.remparts = []

    def dans(self, lon, lat):
        z = self.z
        return z[0] <= lon <= z[2] and z[1] <= lat <= z[3]

    def node(self, n):
        if len(n.tags) == 0:
            return
        lon, lat = n.location.lon, n.location.lat
        if not self.dans(lon, lat):
            return
        d = point_detail(n.tags)
        if d:
            self.points.append([d[0], round(lon, 6), round(lat, 6), d[1]])

    def way(self, w):
        t = w.tags
        if len(t) == 0:
            return
        try:
            coords = [(n.lon, n.lat) for n in w.nodes]
        except osmium.InvalidLocationError:
            return
        if len(coords) < 2 or not any(self.dans(x, y) for x, y in coords):
            return
        ferme = w.is_closed() and len(coords) >= 4
        if "highway" in t:
            a = attributs_voie(t)
            if a is not None:
                surface = ferme and t.get("area") == "yes" and t.get("highway") in ("pedestrian", "footway", "path", "living_street")
                self.voies.append(([n.ref for n in w.nodes], coords, a, t.get("name", ""), surface))
            return
        if ferme and (t.get("leisure") in ("park", "garden", "nature_reserve") or t.get("landuse") in ("forest", "village_green", "recreation_ground", "meadow")
                      or t.get("natural") in ("wood", "scrub")):
            p = Polygon([metres(x, y) for x, y in coords])
            if p.is_valid and p.area > 400:
                self.verts.append(p)
        if t.get("barrier") == "city_wall" or t.get("historic") == "citywalls":
            self.remparts.append([[round(x, 6), round(y, 6)] for x, y in coords])
        if ferme:
            d = point_detail(t)
            if d:
                lon = sum(c[0] for c in coords[:-1]) / (len(coords) - 1)
                lat = sum(c[1] for c in coords[:-1]) / (len(coords) - 1)
                if self.dans(lon, lat):
                    self.points.append([d[0], round(lon, 6), round(lat, 6), d[1]])


def construire_aretes(voies):
    """Découpe les chemins aux carrefours. Rend (coords par nœud OSM, arêtes)."""
    occurrences = collections.Counter()
    position = {}
    for noeuds, coords, _, _, _ in voies:
        for i, (nid, c) in enumerate(zip(noeuds, coords)):
            occurrences[nid] += 2 if i in (0, len(noeuds) - 1) else 1
            position[nid] = c
    aretes = []   # (a, b, [coords intermédiaires], attributs, nom)

    def ajouter(ids, pts, attr, nom):
        if len(ids) < 2:
            return
        if ids[0] == ids[-1]:
            if len(ids) < 4:
                return
            m = len(ids) // 2             # boucle sur un seul carrefour : coupée en deux
            ajouter(ids[:m + 1], pts[:m + 1], attr, nom)
            ajouter(ids[m:], pts[m:], attr, nom)
            return
        aretes.append((ids[0], ids[-1], pts[1:-1], attr, nom))

    for noeuds, coords, attr, nom, _ in voies:
        debut = 0
        for i in range(1, len(noeuds)):
            if occurrences[noeuds[i]] >= 2 or i == len(noeuds) - 1:
                ajouter(noeuds[debut:i + 1], coords[debut:i + 1], attr, nom)
                debut = i

    # Places piétonnes : OSM n'en donne que le pourtour. On relie entre elles les
    # entrées (nœuds partagés avec une autre voie) quand la ligne droite reste
    # dans la place, pour qu'un itinéraire la traverse au lieu de la contourner.
    traversees = 0
    for noeuds, coords, attr, nom, surface in voies:
        if not surface:
            continue
        poly = Polygon([metres(x, y) for x, y in coords])
        if not poly.is_valid or poly.area < 60:
            continue
        large = poly.buffer(0.4)
        entrees = [(nid, c) for nid, c in list(zip(noeuds, coords))[:-1] if occurrences[nid] >= 3][:40]
        for i in range(len(entrees)):
            for j in range(i + 1, len(entrees)):
                (na, ca), (nb, cb) = entrees[i], entrees[j]
                ligne = LineString([metres(*ca), metres(*cb)])
                if ligne.length < 4 or not large.covers(ligne):
                    continue
                if poly.exterior.distance(ligne.interpolate(0.5, normalized=True)) < 1.0:
                    continue                 # longe le bord : le pourtour suffit
                aretes.append((na, nb, [], (attr & ~7) | (1 << 10), nom))
                traversees += 1
    return position, aretes, traversees


def plus_grande_composante(aretes):
    parent = {}

    def racine(x):
        while parent.setdefault(x, x) != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for a, b, *_ in aretes:
        ra, rb = racine(a), racine(b)
        if ra != rb:
            parent[ra] = rb
    tailles = collections.Counter(racine(a) for a, *_ in aretes)
    principale = tailles.most_common(1)[0][0]
    gardees = [e for e in aretes if racine(e[0]) == principale]
    return gardees, len(aretes) - len(gardees), len(tailles) - 1


def marquer_verts(position, aretes, verts):
    if not verts:
        return aretes
    arbre = shapely.STRtree(verts)
    milieux = []
    for a, b, inter, _, _ in aretes:
        pts = [position[a]] + inter + [position[b]]
        m = pts[len(pts) // 2] if len(pts) > 2 else ((pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2)
        milieux.append(Point(metres(*m)))
    dedans = set(arbre.query(milieux, predicate="within")[0].tolist())
    return [(a, b, inter, attr | (1 << 8) if i in dedans else attr, nom) for i, (a, b, inter, attr, nom) in enumerate(aretes)]


def ecrire_graphe(position, aretes, date_osm, z):
    index = {}
    for a, b, *_ in aretes:
        for n in (a, b):
            if n not in index:
                index[n] = len(index)
    N, E = len(index), len(aretes)
    noeuds = np.zeros(2 * N, dtype="<i4")
    for nid, i in index.items():
        lon, lat = position[nid]
        noeuds[2 * i] = round(lon * 1e6)
        noeuds[2 * i + 1] = round(lat * 1e6)
    noms = [""]
    rang_nom = {"": 0}
    A = np.zeros(E, dtype="<u4")
    B = np.zeros(E, dtype="<u4")
    traces = np.zeros(E + 1, dtype="<u4")
    attributs = np.zeros(E, dtype="<u2")
    idx_noms = np.zeros(E, dtype="<u2")
    points = []
    longueur = 0.0
    par_classe = collections.Counter()
    for e, (a, b, inter, attr, nom) in enumerate(aretes):
        A[e], B[e] = index[a], index[b]
        attributs[e] = attr
        if nom not in rang_nom:
            rang_nom[nom] = len(noms)
            noms.append(nom)
        idx_noms[e] = rang_nom[nom]
        traces[e] = len(points) // 2
        x0, y0 = round(position[a][0] * 1e6), round(position[a][1] * 1e6)
        for lon, lat in inter:
            x, y = round(lon * 1e6), round(lat * 1e6)
            dx, dy = x - x0, y - y0
            pas = max(1, math.ceil(max(abs(dx), abs(dy)) / 32000))   # un écart doit tenir sur 16 bits
            for k in range(1, pas + 1):
                px, py = x0 + round(dx * k / pas), y0 + round(dy * k / pas)
                points.extend((px - (x0 + round(dx * (k - 1) / pas)), py - (y0 + round(dy * (k - 1) / pas))))
            x0, y0 = x, y
        pts = [position[a]] + inter + [position[b]]
        l = sum(math.hypot((pts[i][0] - pts[i - 1][0]) * KX, (pts[i][1] - pts[i - 1][1]) * KY) for i in range(1, len(pts)))
        longueur += l
        par_classe[attr & 7] += l
    traces[E] = len(points) // 2
    if len(noms) > 65535:
        sys.exit("Trop de noms de rues pour un index sur 16 bits")
    points = np.array(points, dtype="<i2")

    blocs = [("noeuds", noeuds), ("aretesA", A), ("aretesB", B), ("traces", traces), ("attributs", attributs), ("noms", idx_noms), ("points", points)]
    entete = {
        "format": "SOGRP1", "date": date_osm, "zone": [round(v, 5) for v in z],
        "noeuds": N, "aretes": E, "points": int(len(points) // 2), "noms": noms,
        "classes": ["pieton", "escalier", "rencontre", "desserte", "tertiaire", "secondaire", "primaire"],
        "blocs": {},
    }

    def assembler():
        brut = json.dumps(entete, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        brut += b" " * ((4 - (8 + 4 + len(brut)) % 4) % 4)
        return b"SOGRP1\n\0" + struct.pack("<I", len(brut)) + brut

    # deux tours : les positions dépendent de la longueur de l'en-tête, qui les contient
    for _ in range(3):
        pos = len(assembler())
        for nom, tab in blocs:
            entete["blocs"][nom] = [pos, int(tab.size)]
            pos += tab.nbytes + (4 - tab.nbytes % 4) % 4
    corps = bytearray(assembler())
    for nom, tab in blocs:
        assert len(corps) == entete["blocs"][nom][0], nom
        corps += tab.tobytes()
        corps += b"\0" * ((4 - len(corps) % 4) % 4)
    compresse = gzip.compress(bytes(corps), compresslevel=9, mtime=0)
    with open(SORTIE_GRAPHE, "wb") as f:
        f.write(compresse)
    return {"noeuds": N, "aretes": E, "points": len(points) // 2, "noms": len(noms) - 1, "km": longueur / 1000,
            "brut": len(corps), "gzip": len(compresse),
            "km_par_classe": {entete["classes"][c]: round(l / 1000, 1) for c, l in sorted(par_classe.items())}}


def date_extrait():
    try:
        h = osmium.io.Reader(PBF).header()
        t = h.get("osmosis_replication_timestamp") or h.get("timestamp") or ""
        if t:
            return t[:10]
    except Exception:
        pass
    return time.strftime("%Y-%m-%d", time.localtime(os.path.getmtime(PBF)))


def main():
    if not os.path.exists(PBF):
        log("Extrait Geofabrik absent :", PBF)
        return 1
    z = zone()
    t0 = time.time()
    lecture = Lecture(z)
    lecture.apply_file(PBF, locations=True)
    log("Lecture : %d voies praticables, %d espaces verts, %d points, %d tronçons de rempart (%.0f s)" % (
        len(lecture.voies), len(lecture.verts), len(lecture.points), len(lecture.remparts), time.time() - t0))

    position, aretes, traversees = construire_aretes(lecture.voies)
    aretes, ecartees, ilots = plus_grande_composante(aretes)
    aretes = marquer_verts(position, aretes, lecture.verts)
    date_osm = date_extrait()
    stats = ecrire_graphe(position, aretes, date_osm, z)
    escaliers = sum(1 for e in aretes if e[3] & 7 == 1)
    log("Graphe : %(noeuds)d nœuds, %(aretes)d arêtes, %(points)d points de tracé, %(noms)d noms, %(km).0f km" % stats)
    log("         %d escaliers, %d traversées de places ajoutées, %d arêtes écartées (%d îlots non reliés)" % (
        escaliers, traversees, ecartees, ilots))
    log("         par classe (km) :", stats["km_par_classe"])
    log("         %s : %.2f Mo brut, %.2f Mo gzip" % (os.path.relpath(SORTIE_GRAPHE, RACINE), stats["brut"] / 1e6, stats["gzip"] / 1e6))

    compte = collections.Counter(p[0] for p in lecture.points)
    points = sorted(lecture.points, key=lambda p: (TYPES_POINTS.index(p[0]), p[2], p[1]))
    sortie = {
        "date": date_osm,
        "types": TYPES_POINTS,
        "points": [[TYPES_POINTS.index(p[0]), p[1], p[2]] + ([p[3]] if p[3] else []) for p in points],
        "remparts": lecture.remparts,
    }
    with open(SORTIE_POINTS, "w", encoding="utf-8", newline="\n") as f:
        json.dump(sortie, f, ensure_ascii=False, separators=(",", ":"))
    log("Points : %s" % ", ".join("%d %s" % (compte[t], t) for t in TYPES_POINTS))
    log("         %s : %.0f Ko" % (os.path.relpath(SORTIE_POINTS, RACINE), os.path.getsize(SORTIE_POINTS) / 1e3))
    return 0


if __name__ == "__main__":
    sys.exit(main())
