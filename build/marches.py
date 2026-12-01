# -*- coding: utf-8 -*-
"""Marchés de Noël : calcule le contour et le centre de chaque place.

`data/marches-noel.json` se rédige à la main (dates, horaires, descriptions,
sources : voir README). Ce script n'y touche qu'à trois champs par lieu —
`polygones` (un anneau par partie de la place), `lon`, `lat` — qu'il déduit d'OpenStreetMap d'après le bloc `osm` :

  { "surfaces": [id, …] }                       union de chemins fermés (places, bâtiments)
  { "surfaces": [id], "point_seul": true }      seulement le centre, pas de contour
  { "lignes": [id, …], "mode": "tampon", "tampon": 6 }
                                                rues élargies de 6 m de part et d'autre
  { "lignes": [id, …], "mode": "enveloppe" }    place sans polygone dans OSM : enveloppe
                                                des rues qui la traversent, bâtiments retirés

Les identifiants sont ceux des chemins (ways) OpenStreetMap. Un lieu sans bloc
`osm` garde les `lon`/`lat`/`polygones` saisis à la main.

Usage : python build/marches.py    (extrait Geofabrik dans build/cache/pbf/)
"""
import json
import math
import pathlib
import sys

import osmium
from shapely.geometry import LineString, Polygon, mapping
from shapely.ops import unary_union

RACINE = pathlib.Path(__file__).resolve().parent.parent
PBF = RACINE / "build" / "cache" / "pbf" / "arnsberg-regbez-latest.osm.pbf"
DONNEES = RACINE / "data" / "marches-noel.json"
LAT0 = 51.5711                      # Soest : projection locale en mètres
KX = 111320 * math.cos(math.radians(LAT0))
KY = 111320


def vers_m(lon, lat):
    return (lon * KX, lat * KY)


def vers_deg(x, y):
    return [round(x / KX, 6), round(y / KY, 6)]


class Chemins(osmium.SimpleHandler):
    """Première passe : les chemins demandés, avec leurs coordonnées."""

    def __init__(self, voulus):
        super().__init__()
        self.voulus = voulus
        self.trouves = {}

    def way(self, w):
        if w.id in self.voulus:
            self.trouves[w.id] = [vers_m(n.lon, n.lat) for n in w.nodes if n.location.valid()]


class Batiments(osmium.SimpleHandler):
    """Seconde passe : les bâtiments qui touchent les enveloppes à découper."""

    def __init__(self, zones):
        super().__init__()
        self.zones = zones            # [(minx, miny, maxx, maxy)]
        self.polygones = []

    def way(self, w):
        if "building" not in w.tags or not w.is_closed() or len(w.nodes) < 4:
            return
        try:
            pts = [vers_m(n.lon, n.lat) for n in w.nodes]
        except osmium.InvalidLocationError:
            return
        x, y = pts[0]
        if any(z[0] <= x <= z[2] and z[1] <= y <= z[3] for z in self.zones):
            p = Polygon(pts)
            if p.is_valid and not p.is_empty:
                self.polygones.append(p)


def morceaux(geom):
    """Polygones d'une géométrie, du plus grand au plus petit, miettes (< 30 m²) écartées."""
    liste = [geom] if geom.geom_type == "Polygon" else [g for g in getattr(geom, "geoms", []) if g.geom_type == "Polygon"]
    return sorted((g for g in liste if g.area >= 30), key=lambda g: -g.area)


def anneau(poly):
    return [vers_deg(x, y) for x, y in poly.exterior.coords]


def main():
    donnees = json.loads(DONNEES.read_text(encoding="utf-8"))
    lieux = [l for m in donnees["marches"] for l in m["lieux"] if l.get("osm")]
    voulus = set()
    for l in lieux:
        voulus.update(l["osm"].get("surfaces", []))
        voulus.update(l["osm"].get("lignes", []))
    if not PBF.is_file():
        sys.exit("Extrait absent : %s" % PBF)

    print("Lecture des %d chemins dans %s…" % (len(voulus), PBF.name))
    passe1 = Chemins(voulus)
    passe1.apply_file(str(PBF), locations=True)
    absents = voulus - set(passe1.trouves)
    if absents:
        sys.exit("Chemins introuvables dans l'extrait (supprimés d'OSM ?) : %s" % sorted(absents))

    # géométrie brute de chaque lieu ; les enveloppes attendent les bâtiments
    brut, enveloppes = {}, {}
    for l in lieux:
        spec = l["osm"]
        if spec.get("surfaces"):
            g = unary_union([Polygon(passe1.trouves[i]).buffer(0) for i in spec["surfaces"]])
            if spec.get("tampon"):
                g = g.buffer(spec["tampon"])
            brut[id(l)] = g
        else:
            lignes = unary_union([LineString(passe1.trouves[i]) for i in spec["lignes"]])
            if spec.get("mode") == "enveloppe":
                enveloppes[id(l)] = lignes.convex_hull.buffer(2)
            else:
                brut[id(l)] = lignes.buffer(spec.get("tampon", 5), cap_style=2, join_style=2)

    if enveloppes:
        zones = [tuple(v + d for v, d in zip(e.bounds, (-80, -80, 80, 80))) for e in enveloppes.values()]
        print("Lecture des bâtiments autour de %d place(s) sans polygone…" % len(enveloppes))
        passe2 = Batiments(zones)
        passe2.apply_file(str(PBF), locations=True)
        bati = unary_union(passe2.polygones).buffer(0.5)
        for cle, env in enveloppes.items():
            # ouverture morphologique : supprime les languettes entre deux façades
            brut[cle] = env.difference(bati).buffer(-1.5).buffer(1.5)

    for l in lieux:
        parts = morceaux(brut[id(l)].simplify(0.6))
        if not parts:
            sys.exit("Géométrie vide pour %s" % l["nom"])
        g = parts[0]                  # le repère (pastille, « y aller ») se pose sur la plus grande partie
        c = g.representative_point() if not g.contains(g.centroid) else g.centroid
        l["lon"], l["lat"] = vers_deg(c.x, c.y)
        l.pop("polygone", None)
        l["polygones"] = [] if l["osm"].get("point_seul") else [anneau(p) for p in parts]
        print("  %-30s %5d m²  %s  %s" % (l["nom"], sum(p.area for p in parts), (l["lon"], l["lat"]),
                                          "repère seul" if not l["polygones"] else "%d partie(s)" % len(l["polygones"])))

    texte = json.dumps(donnees, ensure_ascii=False, indent=1)
    # un contour par ligne : le fichier reste lisible et comparable d'une année à l'autre
    import re
    texte = re.sub(r"\[\s*(-?\d+\.\d+),\s*(-?\d+\.\d+)\s*\]", r"[\1, \2]", texte)
    texte = re.sub(r'\[\s*"(\d\d:\d\d)",\s*"(\d\d:\d\d)"\s*\]', r'["\1", "\2"]', texte)
    texte = re.sub(r"\],\s+\[(?=-?\d)", "], [", texte)
    texte = re.sub(r'\],\s+\[(?=")', "], [", texte)
    texte = re.sub(r"\[\s+\[", "[[", texte)
    texte = re.sub(r"\]\s+\]", "]]", texte)
    DONNEES.write_text(texte + "\n", encoding="utf-8")
    print("Écrit :", DONNEES.relative_to(RACINE))


if __name__ == "__main__":
    main()
