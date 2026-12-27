// Recette « mode avion » automatisée.
//
// Lance le serveur de développement, ouvre l'application dans un navigateur
// sans interface (Edge ou Chrome, protocole DevTools), attend que le service
// worker ait fini son précache, télécharge le « plan de Soest » (fond de carte
// et adresses) comme le ferait le bouton du panneau Hors ligne, COUPE LE
// SERVEUR, recharge la page et vérifie les critères du mode avion : la carte
// détaillée se lit, on cherche un lieu, on obtient un itinéraire à pied, les
// marchés de Noël donnent leur état.
//
// Usage : node build/recette_hors_ligne.mjs        (Node ≥ 22, aucun paquet à installer)
// Code de sortie 0 si tout passe, 1 sinon.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RACINE = dirname(dirname(fileURLToPath(import.meta.url)));
const PORT = 8163, PORT_DEVTOOLS = 9333;
const NAVIGATEURS = [
  process.env.NAVIGATEUR,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/chromium", "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean);

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/* Pas de fetch() ici : ses connexions gardées ouvertes font planter Node quand
   le serveur d'en face est tué (assertion interne d'undici sous Windows). */
function lireJson(url) {
  return new Promise((ok, ko) => {
    http.get(url, { agent: false }, (r) => {
      let corps = "";
      r.setEncoding("utf8");
      r.on("data", (d) => { corps += d; });
      r.on("end", () => { try { ok(JSON.parse(corps)); } catch (e) { ko(e); } });
    }).on("error", ko);
  });
}
function portOuvert(port) {
  return new Promise((ok) => {
    const s = net.connect({ port, host: "127.0.0.1" });
    s.setTimeout(1500, () => { s.destroy(); ok(false); });
    s.on("connect", () => { s.destroy(); ok(true); });
    s.on("error", () => ok(false));
  });
}

/* Vérifications rejouées dans la page une fois le serveur coupé : chacune
   renvoie une valeur lisible, `true` valant succès. Exportées : la recette de
   la reprise des paquets (recette_reprise.mjs) les rejoue après son passage
   de l'ancien dossier OPFS au nouveau. */
const GARE = "{ lon: 8.1049, lat: 51.5779, nom: 'Bahnhof' }", MARKT = "{ lon: 8.106113, lat: 51.572546, nom: 'Marktplatz' }";
export const VERIFICATIONS = {
  "page servie par le service worker": "!!navigator.serviceWorker.controller",
  "modules chargés": "['Carte', 'Recherche', 'Navigation', 'Routage', 'Sites', 'Itineraires', 'Marches', 'Pieton', 'Interface'].filter((n) => typeof window[n] === 'undefined').join(', ') || true",
  "plan de Soest installé (fond, contexte, adresses)": "Promise.all(['fond', 'contexte', 'adresses'].map((c) => Stockage.etat(c))).then((l) => l.every((e) => e.installe))",
  "paquets rangés dans le dossier OPFS de Soest, aucun dossier commun à l'origine": "navigator.storage.getDirectory().then(async (r) => { const noms = []; for await (const n of r.keys()) noms.push(n); return noms.join(', ') === 'paquets-soest' || noms.join(', '); })",
  "carte détaillée : tuile du centre de Soest lue au zoom 15": "Carte.archive('fond').getZxy(15, 17122, 10886).then((r) => !!r && r.data.byteLength > 2000)",
  "carte : tuile d'ensemble (Europe) lue": "Carte.archive('contexte').getZxy(5, 17, 10).then((r) => !!r && r.data.byteLength > 500)",
  "recherche d'une adresse : « Markt 1 »": "Recherche.chercher('Markt 1 Soest', 5).then((r) => r.some((x) => /Markt/.test(x.libelle) && Math.abs(x.lat - 51.5725) < 0.01))",
  "recherche d'un lieu public : « Patrokli »": "Recherche.chercher('Patrokli', 5).then((r) => r.some((x) => x.type === 'site'))",
  "recherche d'un service : « toilettes »": "Recherche.chercher('toilettes', 5).then((r) => r.length >= 2 && r[0].type === 'toilettes')",
  "itinéraire à pied gare → Markt": `Routage.itineraire(${GARE}, ${MARKT}, { profil: 'court' }).then((it) => it.distance > 600 && it.distance < 1000 && it.etapes.length > 3 && it.moteur === 'hors ligne')`,
  "itinéraire par le panneau (départ position, « Calculer »)": `(async () => {
      Navigation.simulerPosition(8.1049, 51.5779, 8);
      Itineraires.vers(${MARKT});
      await new Promise((r) => setTimeout(r, 400));
      [...document.querySelectorAll('#fiche-corps button')].find((b) => b.textContent.startsWith('Calculer')).click();
      await new Promise((r) => setTimeout(r, 1200));
      const it = Itineraires.courant();
      return !!it && it.moteur === 'hors ligne' && it.distance > 600 && /À pied/.test(document.querySelector('.resume-itineraire').textContent);
    })()`,
  "itinéraire sans escaliers et sans pavés": `Routage.itineraire(${GARE}, ${MARKT}, { profil: 'agreable', sansEscaliers: true, eviterPaves: true }).then((it) => it.mesures.escaliers === 0)`,
  "tour des places du marché": "Marches.charger().then((d) => Routage.tour(null, d.marches[0].lieux.map((l) => ({ lon: l.lon, lat: l.lat, nom: l.nom })), {})).then((it) => it.ordre.length === 4 && it.distance > 300 && it.distance < 1500)",
  "détails piétons lus": "Pieton.charger().then((d) => d.liste.length > 500)",
  /* Le bouton des marchés de Noël n'est dans la barre qu'en saison (marches.js, enSaison) : cinq commandes le reste de l'année. */
  "barre inférieure : cinq commandes d'au moins 48 px, six en saison des marchés de Noël": "(() => { const b = [...document.querySelectorAll('#barre-bas .bouton-barre')].filter((e) => e.offsetParent); return b.length === (document.getElementById('chip-marches').hidden ? 5 : 6) && b.every((e) => { const r = e.getBoundingClientRect(); return r.width >= 48 && r.height >= 48 && r.bottom <= innerHeight; }) || b.length; })()",
  "autour de moi : restaurants classés par distance à pied": `(async () => {
      Navigation.simulerPosition(8.1066, 51.5722, 8);
      Interface.ouvrirAutour('restaurants');
      await new Promise((r) => setTimeout(r, 1500));
      const lignes = [...document.querySelectorAll('#fiche-corps .liste li .distance')].map((e) => e.textContent);
      Panneau.fermer();
      return lignes.length >= 5 && lignes.every((t) => /min/.test(t)) || lignes.join(' / ');
    })()`,
  "recherche en français : « gare » trouve la gare de Soest": "Recherche.chercher('gare', 6).then((r) => r.some((x) => x.libelle === 'Soest' && /Gare/.test(x.detail)))",
  "glyphes latins précachés": "fetch('assets/glyphs/Noto%20Sans%20Regular/0-255.pbf').then((r) => r.arrayBuffer()).then((b) => b.byteLength > 10000)",
  "glyphes d'une écriture jamais affichée : fichier vide, pas d'erreur": "fetch('assets/glyphs/Noto%20Sans%20Regular/19968-20223.pbf').then((r) => r.ok && r.arrayBuffer()).then((b) => b && b.byteLength === 0)",
  "thème : nuit à 16 h 30 le 1er décembre, jour à midi": "!Carte.soleilLeve(new Date('2026-12-01T16:30:00+01:00')) && Carte.soleilLeve(new Date('2026-12-01T12:00:00+01:00'))",
  "pack 3D installé, distinct du plan": "Stockage.etat('volumes').then((e) => e.installe && e.octets > 500000)",
  "pack 3D : tuile du centre de Soest lue, avec ses volumes": "Carte.archive('volumes').getZxy(15, 17122, 10886).then((r) => !!r && r.data.byteLength > 5000)",
  "bouton 3D : couche détaillée affichée, puis éteinte": `(async () => {
      const m = Carte.instance(), b = document.getElementById('btn-3d');
      await new Promise((r) => setTimeout(r, 300));
      b.click();
      await new Promise((r) => setTimeout(r, 300));
      const allume = m.getLayoutProperty('batiments-3d-detail', 'visibility') === 'visible' && m.getLayoutProperty('batiments-3d', 'visibility') === 'none' && b.getAttribute('aria-pressed') === 'true';
      b.click();
      await new Promise((r) => setTimeout(r, 300));
      return allume && m.getLayoutProperty('batiments-3d-detail', 'visibility') === 'none' && b.getAttribute('aria-pressed') === 'false';
    })()`,
  "3D éteinte d'office quand la batterie est faible": `(async () => {
      Carte.definirReglage('troisD', true);
      Carte.batterieFaible(true);
      const eteinte = Carte.reglage('troisD') === false && Carte.etat3D().coupure.auto;
      Carte.batterieFaible(false);
      return eteinte;
    })()`,
  "indicateur : carte disponible": "/carte (disponible|prête)/.test(document.getElementById('chip-horsligne').textContent) || document.getElementById('chip-horsligne').textContent",
  "marchés de Noël : données lues": "Marches.charger().then((d) => d.marches.length >= 1 && d.marches.every((m) => m.source && m.verifie && m.lieux.length > 0))",
  "marchés de Noël : état calculé": "Marches.charger().then((d) => ['ouvert', 'bientot', 'ferme', 'avant', 'termine'].includes(Marches.etat(d.marches[0]).code))",
  "marchés de Noël : trouvés par la recherche": "Recherche.chercher('weihnachtsmarkt', 5).then((r) => r.some((x) => x.type === 'marché'))",
  "lieux publics lus": "Sites.charger().then((d) => d.sites.length > 100)",
  "transports lus": "fetch('data/transports.json').then((r) => r.ok)",
};

async function attendre(condition, delai, libelle) {
  const fin = Date.now() + delai;
  for (;;) {
    try { const v = await condition(); if (v) return v; } catch { /* pas encore prêt */ }
    if (Date.now() > fin) throw new Error("délai dépassé : " + libelle);
    await pause(400);
  }
}

class Onglet {
  constructor(url) { this.ws = new WebSocket(url); this.id = 0; this.attentes = new Map(); }
  ouvrir() {
    this.ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.attentes.has(m.id)) { this.attentes.get(m.id)(m); this.attentes.delete(m.id); }
    });
    return new Promise((ok, ko) => { this.ws.addEventListener("open", ok); this.ws.addEventListener("error", ko); });
  }
  commande(method, params = {}) {
    const id = ++this.id;
    return new Promise((ok, ko) => {
      this.attentes.set(id, (m) => (m.error ? ko(new Error(method + " : " + m.error.message)) : ok(m.result)));
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluer(expression) {
    const r = await this.commande("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
}

async function main() {
  const navigateur = NAVIGATEURS.find((c) => existsSync(c));
  if (!navigateur) throw new Error("aucun navigateur trouvé (variable NAVIGATEUR pour en indiquer un)");
  const attendus = JSON.parse(readFileSync(join(RACINE, "data", "precache.json"), "utf8"));
  const profil = mkdtempSync(join(tmpdir(), "soest-recette-"));
  const serveur = spawn("python", [join(RACINE, "build", "serveur.py"), String(PORT)], { stdio: "ignore" });
  const chrome = spawn(navigateur, ["--headless=new", "--remote-debugging-port=" + PORT_DEVTOOLS, "--user-data-dir=" + profil,
    "--no-first-run", "--disable-gpu", "--window-size=360,800", "about:blank"], { stdio: "ignore" });
  let echecs = 0, onglet = null;
  try {
    const cible = await attendre(async () => {
      const liste = await lireJson(`http://127.0.0.1:${PORT_DEVTOOLS}/json`);
      return liste.find((c) => c.type === "page");
    }, 15000, "navigateur");
    onglet = new Onglet(cible.webSocketDebuggerUrl);
    await onglet.ouvrir();
    await onglet.commande("Page.enable");
    await attendre(() => portOuvert(PORT), 10000, "serveur");

    console.log(`1. En ligne : chargement et précache (${attendus.fichiers.length} fichiers, build ${attendus.build})…`);
    await onglet.commande("Page.navigate", { url: `http://localhost:${PORT}/` });
    const enCache = await attendre(() => onglet.evaluer(`(async () => {
      if (!navigator.serviceWorker.controller) return 0;
      const cle = (await caches.keys()).find((k) => k === 'soest-app-${attendus.build}');
      if (!cle) return 0;
      const n = (await (await caches.open(cle)).keys()).length;
      return n >= ${attendus.fichiers.length} ? n : 0;
    })()`), 120000, "précache du service worker");
    console.log(`   ${enCache} entrées en cache, service worker actif.`);
    const poids = await onglet.evaluer(`(async () => {
      let total = 0;
      for (const cle of ['fond', 'contexte', 'adresses']) { await Stockage.installer(cle, () => {}); total += (await Stockage.etat(cle)).octets; }
      return total;
    })()`);
    console.log(`   Plan de Soest installé dans le stockage privé du navigateur : ${(poids / 1e6).toFixed(1)} Mo.`);
    const poids3D = await onglet.evaluer(`Stockage.installer('volumes', () => {}).then(() => Stockage.etat('volumes')).then((e) => e.octets)`);
    console.log(`   Pack 3D installé à part : ${(poids3D / 1e6).toFixed(1)} Mo.`);

    console.log("2. Serveur coupé, rechargement…");
    serveur.kill();
    await attendre(async () => !(await portOuvert(PORT)), 10000, "arrêt du serveur");
    await onglet.commande("Page.reload");
    await attendre(() => onglet.evaluer("document.readyState === 'complete' && typeof Panneau !== 'undefined'"), 20000, "rechargement hors ligne");
    await pause(1500);

    for (const [nom, expression] of Object.entries(VERIFICATIONS)) {
      let resultat;
      try { resultat = await onglet.evaluer(`Promise.resolve(${expression})`); } catch (e) { resultat = "erreur : " + e.message.split("\n")[0]; }
      const ok = resultat === true;
      if (!ok) echecs++;
      console.log(`   ${ok ? "OK    " : "ÉCHEC "} ${nom}${ok ? "" : " → " + resultat}`);
    }
  } finally {
    serveur.kill();
    try { await onglet?.commande("Browser.close"); } catch { /* déjà fermé */ }
    chrome.kill();
    await pause(800);
    try { rmSync(profil, { recursive: true, force: true }); } catch { /* profil encore verrouillé : laissé au nettoyage du système */ }
  }
  console.log(echecs ? `\n${echecs} vérification(s) en échec.` : "\nTout passe : l'application répond sans réseau.");
  process.exit(echecs ? 1 : 0);
}

// Lancé pour lui-même, pas importé par recette_reprise.mjs.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error("Recette interrompue :", e.message); process.exit(1); });
}
