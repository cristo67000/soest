// Tests du calcul d'itinéraire piéton (routage.js) sur le vrai graphe.
// Usage : node build/test_routage.mjs      — code de sortie 1 au premier échec.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const RACINE = dirname(dirname(fileURLToPath(import.meta.url)));
const Routage = createRequire(import.meta.url)(join(RACINE, "routage.js"));
const brut = gunzipSync(readFileSync(join(RACINE, "data", "graphe-pieton.bin")));
const t0 = performance.now();
const g = Routage.installer(brut.buffer.slice(brut.byteOffset, brut.byteOffset + brut.byteLength));
console.log(`Graphe du ${g.date} : ${g.N} nœuds, ${g.E} arêtes, préparé en ${Math.round(performance.now() - t0)} ms\n`);

// Repères de Soest (OpenStreetMap)
const GARE = { lon: 8.1049, lat: 51.5779, nom: "Bahnhof" };
const MARKT = { lon: 8.106113, lat: 51.572546, nom: "Marktplatz" };
const PETRI = { lon: 8.107087, lat: 51.571775, nom: "Petrikirchhof" };
const DOM = { lon: 8.10818, lat: 51.57187, nom: "Domplatz" };
const VREITHOF = { lon: 8.108368, lat: 51.572337, nom: "Vreithof" };
const OSTHOFENTOR = { lon: 8.1168, lat: 51.5726, nom: "Osthofentor" };
const SASSENDORF = { lon: 8.16784, lat: 51.586928, nom: "Sälzerplatz" };
const marches = JSON.parse(readFileSync(join(RACINE, "data", "marches-noel.json"), "utf8"));
const PLACES_SOEST = marches.marches[0].lieux.flatMap((l) => l.polygones);

let echecs = 0;
function verifier(nom, condition, detail) {
  if (!condition) echecs++;
  console.log(`${condition ? "OK    " : "ÉCHEC "} ${nom}${detail ? " — " + detail : ""}`);
}
function volDoiseau(a, b) {
  return Math.hypot((a.lon - b.lon) * 111320 * Math.cos(a.lat * Math.PI / 180), (a.lat - b.lat) * 111320);
}
function resume(it) {
  return `${it.distance} m, ${Math.round(it.duree / 60)} min, ${it.etapes.length} étapes, ${it.mesures.escaliers} escalier(s), ${it.mesures.paves} m de pavés`;
}
function continu(it) {
  let pire = 0;
  for (let i = 1; i < it.geometrie.length; i++) {
    pire = Math.max(pire, volDoiseau({ lon: it.geometrie[i - 1][0], lat: it.geometrie[i - 1][1] }, { lon: it.geometrie[i][0], lat: it.geometrie[i][1] }));
  }
  return pire;
}

// 1. Gare → Markt : plausible, continu, étapes cohérentes
let t = performance.now();
const court = Routage.calculer(GARE, MARKT, { profil: "court" });
const ms = performance.now() - t;
const droit = volDoiseau(GARE, MARKT);
verifier("gare → Markt : distance plausible", court.distance >= droit && court.distance < droit * 1.6, `${resume(court)} (vol d'oiseau ${Math.round(droit)} m)`);
verifier("gare → Markt : calcul rapide", ms < 400, `${ms.toFixed(0)} ms`);
verifier("tracé continu (aucun saut > 120 m)", continu(court) < 120, `plus long segment ${continu(court).toFixed(0)} m`);
verifier("le tracé part du départ et finit à l'arrivée",
  volDoiseau({ lon: court.geometrie[0][0], lat: court.geometrie[0][1] }, GARE) < 60 &&
  volDoiseau({ lon: court.geometrie.at(-1)[0], lat: court.geometrie.at(-1)[1] }, MARKT) < 60);
verifier("étapes : départ, arrivée, somme des distances",
  court.etapes[0].type === "depart" && court.etapes.at(-1).type === "arrivee" &&
  Math.abs(court.etapes.reduce((s, e) => s + e.distance, 0) - court.distance) <= court.etapes.length,
  court.etapes.map((e) => e.instruction).join(" → "));
verifier("étapes : indices croissants dans le tracé", court.etapes.every((e, i, l) => i === 0 || e._idx >= l[i - 1]._idx));

// 2. Aller et retour symétriques (graphe non orienté)
const retour = Routage.calculer(MARKT, GARE, { profil: "court" });
verifier("aller = retour", Math.abs(retour.distance - court.distance) <= 2, `${court.distance} m / ${retour.distance} m`);

// 3. Le profil agréable n'est jamais plus court que le plus court
const agreable = Routage.calculer(GARE, MARKT, { profil: "agreable" });
verifier("agréable ≥ court", agreable.distance >= court.distance - 1, resume(agreable));

// 4. Sans escaliers : aucun escalier sur un trajet qui en prend un sinon
let avecEscalier = null;
const g2 = Routage.graphe();
const sansMarche = (n) => {      // le nœud touche-t-il autre chose qu'un escalier ?
  for (let k = g2.debut[n]; k < g2.debut[n + 1]; k++) if ((g2.attr[g2.voisines[k]] & 7) !== 1) return true;
  return false;
};
for (let e = 0; e < g2.E && !avecEscalier; e++) {
  if ((g2.attr[e] & 7) !== 1 || g2.longueur[e] < 4 || !sansMarche(g2.A[e]) || !sansMarche(g2.B[e])) continue;
  const a = { lon: g2.noeuds[2 * g2.A[e]] / 1e6, lat: g2.noeuds[2 * g2.A[e] + 1] / 1e6 };
  const b = { lon: g2.noeuds[2 * g2.B[e]] / 1e6, lat: g2.noeuds[2 * g2.B[e] + 1] / 1e6 };
  if (volDoiseau(a, MARKT) > 900) continue;
  const it = Routage.calculer(a, b, { profil: "court" });
  if (it.mesures.escaliers > 0) avecEscalier = { a, b, it };
}
verifier("un trajet de test emprunte un escalier", !!avecEscalier, avecEscalier ? resume(avecEscalier.it) : "aucun escalier trouvé près du centre");
if (avecEscalier) {
  let sans = null, message = "";
  try { sans = Routage.calculer(avecEscalier.a, avecEscalier.b, { profil: "court", sansEscaliers: true }); } catch (e) { message = e.code + " : " + e.message; }
  verifier("option sans escaliers : détour sans escalier, ou refus explicite",
    sans ? sans.mesures.escaliers === 0 && sans.distance >= avecEscalier.it.distance : /aucun|hors-zone/.test(message),
    sans ? resume(sans) : message);
}

// 5. Éviter les places du marché : le trajet Petrikirchhof-nord → Vreithof ne coupe plus par les places
const A = { lon: 8.1050, lat: 51.5722 }, B = { lon: 8.1092, lat: 51.5722 };   // de part et d'autre des places
const contourne = Routage.calculer(A, B, { profil: "court", zones: PLACES_SOEST });
const libre = Routage.calculer(A, B, { profil: "court", zones: PLACES_SOEST, zonesInformatives: true });
verifier("sans contournement, le plus court passe par les places", libre.mesures.zones > 60, `${libre.distance} m dont ${libre.mesures.zones} m dans les places`);
verifier("places contournées : nettement moins de mètres dans les places, détour raisonnable",
  contourne.mesures.zones < libre.mesures.zones * 0.6 && contourne.distance >= libre.distance && contourne.distance < libre.distance * 2,
  `${contourne.distance} m dont ${contourne.mesures.zones} m dans les places`);

// 6. Traversée d'une place piétonne en ligne droite
const traversee = Routage.calculer({ lon: 8.10700, lat: 51.57190 }, { lon: 8.10735, lat: 51.57165 }, { profil: "court" });
verifier("courte liaison dans le Petrikirchhof", traversee.distance < 120, resume(traversee));

// 7. Longue distance et hors zone
t = performance.now();
const loin = Routage.calculer(MARKT, SASSENDORF, { profil: "court" });
verifier("Soest → Bad Sassendorf (≈ 5 km)", loin.distance > volDoiseau(MARKT, SASSENDORF) && loin.distance < volDoiseau(MARKT, SASSENDORF) * 1.5,
  `${resume(loin)}, ${(performance.now() - t).toFixed(0)} ms`);
let codeHorsZone = "";
try { Routage.calculer(MARKT, { lon: 7.6, lat: 51.96 }, {}); } catch (e) { codeHorsZone = e.code; }
verifier("point hors du réseau : erreur « hors-zone »", codeHorsZone === "hors-zone");
verifier("départ = arrivée", Routage.calculer(MARKT, MARKT, {}).distance === 0);

// 8. Tour des quatre places depuis la gare
t = performance.now();
const tourPlaces = await Routage.tour(GARE, [DOM, MARKT, VREITHOF, PETRI], { profil: "court" });
const somme = [GARE, ...tourPlaces.ordre].reduce((s, p, i, l) => (i ? s + Routage.calculer(l[i - 1], p, { profil: "court" }).distance : 0), 0);
verifier("tour des marchés : passe par les 4 places, distance = somme des tronçons",
  tourPlaces.ordre.length === 4 && Math.abs(tourPlaces.distance - somme) <= 4 && tourPlaces.etapes.filter((e) => e.type === "halte").length === 3,
  `${tourPlaces.ordre.map((p) => p.nom).join(" → ")}, ${tourPlaces.distance} m, ${(performance.now() - t).toFixed(0)} ms`);
const naif = [GARE, DOM, MARKT, VREITHOF, PETRI].reduce((s, p, i, l) => (i ? s + Routage.calculer(l[i - 1], p, { profil: "court" }).distance : 0), 0);
verifier("tour : pas plus long que l'ordre donné", tourPlaces.distance <= naif + 4, `ordre donné : ${naif} m`);

// 9. Vieille ville → porte est, avec toutes les options
const complet = Routage.calculer(MARKT, OSTHOFENTOR, { profil: "agreable", sansEscaliers: true, eviterPaves: true, eclaire: true, zones: PLACES_SOEST });
verifier("toutes options cumulées", complet.distance > 0 && complet.mesures.escaliers === 0, resume(complet));
console.log("\nExemple de feuille de route (gare → Markt, agréable) :");
agreable.etapes.forEach((e) => console.log(`   ${String(e.distance).padStart(4)} m  ${e.instruction}`));

console.log(echecs ? `\n${echecs} test(s) en échec.` : "\nTous les tests passent.");
process.exit(echecs ? 1 : 0);
