// Recette de la reprise des paquets hors ligne.
//
// Jusqu'au 2026-12-27, l'application rangeait ses paquets dans le dossier OPFS
// « paquets », commun à toutes les applications de la même origine (sur GitHub
// Pages : toutes celles du compte). Elle a maintenant son dossier à elle ; au
// premier lancement, les paquets déjà installés y sont ramenés (stockage.js,
// telechargeur.js). Ce script rejoue ce passage pour de bon :
//
//   1. un serveur local sert L'ANCIEN CODE (les fichiers tels qu'ils étaient au
//      commit ANCIEN_CODE, lus dans git) ; un navigateur sans interface y
//      installe des paquets, qui vont donc dans « paquets/ » ;
//   2. le serveur bascule sur le code du dossier de travail, la page est
//      rechargée : la reprise a lieu ;
//   3. on contrôle où sont les fichiers, ce que l'application en dit, et que
//      les octets relus par l'application sont ceux des fichiers publiés.
//
// Scénarios : installation neuve · reprise par déplacement puis mise à jour du
// service worker et SERVEUR COUPÉ · reprise par copie (navigateur sans move())
// · paquet d'une autre application laissé intact · reprise interrompue à
// mi-chemin · installation interrompue du temps de l'ancien dossier · deux
// onglets en même temps · worker d'avant resté en cache.
//
// Usage : node build/recette_reprise.mjs [mot du nom d'un scénario]
//         (Node ≥ 22, git, Edge ou Chrome ; aucun paquet à installer)
// Code de sortie 0 si tout passe, 1 sinon.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const RACINE = dirname(dirname(fileURLToPath(import.meta.url)));

// ---------- propre à cette application ----------
/* Dernier commit où les paquets allaient dans le dossier commun : « l'ancien code ». */
const ANCIEN_CODE = "cab7256";
const PORT = 8164, PORT_DEVTOOLS = 9334;
/* Un point au cœur de la carte : la tuile du fond qui le contient doit se lire. */
const CENTRE = { lon: 8.106113, lat: 51.572546, nom: "Markt de Soest" };

// ---------- lu dans le dépôt ----------
const texte = (rel) => readFileSync(join(RACINE, rel), "utf8");
const DOSSIER = /var DOSSIER_OPFS = "([^"]+)"/.exec(texte("stockage.js"))[1];
const ANCIEN_DOSSIER = /var ANCIEN_DOSSIER_OPFS = "([^"]+)"/.exec(texte("stockage.js"))[1];
const PREFIXE_CACHE = /const PREFIXE = '([^']+)'/.exec(texte("sw.js"))[1];
const VERSION = JSON.parse(texte("data/version.json"));
const PRECACHE = JSON.parse(texte("data/precache.json"));
const CLES = Object.keys(VERSION.paquets);
const PAR_TAILLE = CLES.slice().sort((a, b) => VERSION.paquets[a].taille - VERSION.paquets[b].taille);
/* Paquet dont cette application a publié autrefois une autre version (SHA256_ANCIENS de stockage.js). */
const PERIME = (() => {
  const bloc = /var SHA256_ANCIENS = \{([^}]*)\}/.exec(texte("stockage.js"));
  const m = bloc && /(\w+): \["([0-9a-f]{64})"/.exec(bloc[1]);
  return m ? { cle: m[1], sha256: m[2] } : null;
})();
/* Le plus petit paquet en plusieurs morceaux : c'est sur lui qu'on simule les interruptions. */
const MULTI = PAR_TAILLE.find((c) => VERSION.paquets[c].morceaux.length > 1);

const git = (...args) => execFileSync("git", ["-C", RACINE, ...args], { maxBuffer: 1 << 28 });
/* chemin -> contenu dans l'ancien code (null : le fichier n'existait pas), pour tout ce qui a changé depuis. */
const ANCIENS_FICHIERS = new Map();
for (const rel of git("diff", "--name-only", "-z", ANCIEN_CODE).toString("utf8").split("\0").filter(Boolean)) {
  try { ANCIENS_FICHIERS.set(rel, git("show", `${ANCIEN_CODE}:${rel}`)); } catch { ANCIENS_FICHIERS.set(rel, null); }
}

const NAVIGATEURS = [
  process.env.NAVIGATEUR,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/chromium", "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean);
const ADRESSE = `http://127.0.0.1:${PORT}/`;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const trie = (liste) => liste.slice().sort();
const pareil = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------- serveur : ancien ou nouveau code, requêtes Range, journal ----------
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json",
  ".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp", ".jpg": "image/jpeg",
  ".pbf": "application/x-protobuf", ".txt": "text/plain; charset=utf-8",
};

function demarrerServeur() {
  /* ancien : sert l'ancien code ; figes : fichiers servis dans leur ancienne version quoi qu'il arrive */
  const etat = { ancien: true, figes: new Set(), requetes: [] };
  const prises = new Set();
  const serveur = http.createServer((req, res) => {
    let rel;
    try { rel = decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/+/, ""); } catch { res.writeHead(400).end(); return; }
    if (rel === "" || rel.endsWith("/")) rel += "index.html";
    etat.requetes.push({ chemin: rel, plage: req.headers.range || null });
    const entetes = { "Cache-Control": "no-store", "Accept-Ranges": "bytes", "Content-Type": TYPES[extname(rel).toLowerCase()] || "application/octet-stream" };
    const chemin = normalize(join(RACINE, rel));
    if (!chemin.startsWith(RACINE + sep)) { res.writeHead(403).end(); return; }
    let contenu = null, taille;
    if ((etat.ancien || etat.figes.has(rel)) && ANCIENS_FICHIERS.has(rel)) {
      contenu = ANCIENS_FICHIERS.get(rel);
      if (!contenu) { res.writeHead(404).end(); return; }
      taille = contenu.length;
    } else {
      try { const s = statSync(chemin); if (!s.isFile()) throw new Error("dossier"); taille = s.size; } catch { res.writeHead(404).end(); return; }
    }
    const plage = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
    let debut = 0, fin = taille - 1, code = 200;
    if (plage) {
      debut = Number(plage[1]);
      if (plage[2]) fin = Math.min(Number(plage[2]), taille - 1);
      if (debut >= taille) { res.writeHead(416, { "Content-Range": `bytes */${taille}` }).end(); return; }
      code = 206;
      entetes["Content-Range"] = `bytes ${debut}-${fin}/${taille}`;
    }
    entetes["Content-Length"] = fin - debut + 1;
    res.writeHead(code, entetes);
    if (req.method === "HEAD" || fin < debut) { res.end(); return; }
    if (contenu) res.end(contenu.subarray(debut, fin + 1));
    else createReadStream(chemin, { start: debut, end: fin }).pipe(res);
  });
  serveur.on("connection", (p) => { prises.add(p); p.on("close", () => prises.delete(p)); });
  return new Promise((ok, ko) => {
    serveur.once("error", ko);
    serveur.listen(PORT, "127.0.0.1", () => ok({
      etat,
      /* requêtes reçues depuis `depuis` sur les morceaux du paquet `cle` */
      surPaquet: (cle, depuis = 0) => etat.requetes.slice(depuis).filter((r) => r.chemin.startsWith(`data/${cle}/`)),
      couper: () => new Promise((fini) => { for (const p of prises) p.destroy(); serveur.close(() => fini()); }),
    }));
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

// ---------- navigateur (protocole DevTools) ----------
function devtools(chemin, methode = "GET") {
  return new Promise((ok, ko) => {
    http.request({ host: "127.0.0.1", port: PORT_DEVTOOLS, path: chemin, method: methode, agent: false }, (r) => {
      let corps = "";
      r.setEncoding("utf8");
      r.on("data", (d) => { corps += d; });
      r.on("end", () => { try { ok(JSON.parse(corps)); } catch (e) { ko(e); } });
    }).on("error", ko).end();
  });
}

async function attendre(condition, delai, libelle) {
  const fin = Date.now() + delai;
  for (;;) {
    try { const v = await condition(); if (v) return v; } catch { /* pas encore prêt */ }
    if (Date.now() > fin) throw new Error("délai dépassé : " + libelle);
    await pause(300);
  }
}

class Onglet {
  constructor(url) { this.ws = new WebSocket(url); this.id = 0; this.attentes = new Map(); }
  async ouvrir() {
    this.ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.attentes.has(m.id)) { this.attentes.get(m.id)(m); this.attentes.delete(m.id); }
    });
    await new Promise((ok, ko) => { this.ws.addEventListener("open", ok); this.ws.addEventListener("error", ko); });
    await this.commande("Page.enable");
    return this;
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
  /* Appel d'un outil de `outilsPage`, réinjecté au besoin après un rechargement. */
  essai(appel) {
    return this.evaluer(`(async () => { if (!window.__essai) (${outilsPage})(); return await __essai.${appel}; })()`);
  }
}

/* Outils exécutés dans la page : lecture et retouche directes de l'OPFS, pour
   constater ce que l'application a fait et fabriquer les états à reprendre. */
function outilsPage() {
  const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
  async function dossier(chemin, creer) {
    let d = await navigator.storage.getDirectory();
    for (const nom of chemin) d = await d.getDirectoryHandle(nom, { create: !!creer });
    return d;
  }
  async function fichier(chemin, creer) {
    return (await dossier(chemin.slice(0, -1), creer)).getFileHandle(chemin.at(-1), { create: !!creer });
  }
  window.__essai = {
    /* Noms à la racine de l'OPFS de l'origine. */
    async racine() {
      const noms = [];
      for await (const n of (await navigator.storage.getDirectory()).keys()) noms.push(n);
      return noms.sort();
    },
    /* { paquet: { fichier: taille } } d'un dossier de la racine ; null s'il n'existe pas. */
    async arbre(nom) {
      let d;
      try { d = await dossier([nom]); } catch { return null; }
      const sortie = {};
      for await (const [n, h] of d.entries()) {
        if (h.kind === "file") { sortie[n] = (await h.getFile()).size; continue; }
        sortie[n] = {};
        for await (const [n2, h2] of h.entries()) sortie[n][n2] = h2.kind === "file" ? (await h2.getFile()).size : "dossier";
      }
      return sortie;
    },
    async lireTexte(chemin) { return (await (await fichier(chemin)).getFile()).text(); },
    async ecrireTexte(chemin, contenu) {
      const w = await (await fichier(chemin, true)).createWritable();
      await w.write(contenu);
      await w.close();
    },
    async ecrireOctets(chemin, nombre, valeur) {
      const w = await (await fichier(chemin, true)).createWritable();
      await w.write(new Uint8Array(nombre).fill(valeur));
      await w.close();
    },
    async tronquer(chemin, taille) {
      const w = await (await fichier(chemin)).createWritable({ keepExistingData: true });
      await w.truncate(taille);
      await w.close();
    },
    async supprimer(chemin) { await (await dossier(chemin.slice(0, -1))).removeEntry(chemin.at(-1), { recursive: true }); },
    async deplacer(de, vers) { await (await fichier(de)).move(await dossier(vers.slice(0, -1), true), vers.at(-1)); },
    /* Remplace un champ du manifeste d'un paquet. */
    async retoucherManifeste(chemin, champ, valeur) {
      const m = JSON.parse(await this.lireTexte(chemin));
      m[champ] = valeur;
      await this.ecrireTexte(chemin, JSON.stringify(m));
    },
    async installer(cles) { for (const c of cles) await Stockage.installer(c, () => {}); return true; },
    async etats(cles) {
      const sortie = {};
      for (const c of cles) { const e = await Stockage.etat(c); sortie[c] = { installe: e.installe, perime: e.perime }; }
      return sortie;
    },
    /* sha256 de chaque morceau du paquet, relu par l'application elle-même. */
    async empreintes(cle) {
      const p = (await Stockage.version()).paquets[cle], sortie = [];
      for (let debut = 0; debut < p.taille; debut += p.taille_morceau) {
        sortie.push(hex(await crypto.subtle.digest("SHA-256", await Stockage.lire(cle, debut, Math.min(p.taille_morceau, p.taille - debut)))));
      }
      return sortie;
    },
  };
}

/* Injecté avant le chargement de la page : le worker de téléchargement tourne
   avec un move() qui échoue toujours (et le signale), pour passer par la copie,
   seule voie des navigateurs qui n'ont pas move(). */
function couperMove() {
  const Origine = window.Worker;
  window.__movesRefuses = 0;
  window.Worker = function (url, options) {
    const absolue = new URL(url, location.href).href;
    if (!/telechargeur\.js$/.test(absolue)) return new Origine(url, options);
    const code = "FileSystemFileHandle.prototype.move = function () { self.postMessage({ type: 'essai-move-refuse' });" +
      " return Promise.reject(new Error('move() coupé pour la recette')); }; importScripts(" + JSON.stringify(absolue) + ");";
    const w = new Origine(URL.createObjectURL(new Blob([code], { type: "text/javascript" })), options);
    w.addEventListener("message", (ev) => { if (ev.data && ev.data.type === "essai-move-refuse") window.__movesRefuses++; });
    return w;
  };
}

// ---------- ce qu'on attend ----------
/* { morceau: taille } d'après data/version.json. */
function morceauxAttendus(cle) {
  const p = VERSION.paquets[cle], sortie = {};
  p.morceaux.forEach((chemin, i) => {
    sortie[chemin.split("/").pop()] = i === p.morceaux.length - 1 ? p.taille - i * p.taille_morceau : p.taille_morceau;
  });
  return sortie;
}
/* Le dossier contient ce paquet complet : son manifeste, ses morceaux à la bonne taille, rien d'autre. */
function paquetComplet(arbre, cle) {
  const a = arbre && arbre[cle];
  if (!a || !("manifeste.json" in a)) return false;
  const attendus = morceauxAttendus(cle);
  const noms = Object.keys(a).filter((n) => n !== "manifeste.json");
  return pareil(trie(noms), trie(Object.keys(attendus))) && noms.every((n) => a[n] === attendus[n]);
}
const EMPREINTES_DISQUE = new Map();
async function empreintesDisque(cle) {
  if (!EMPREINTES_DISQUE.has(cle)) {
    const sortie = [];
    for (const rel of VERSION.paquets[cle].morceaux) {
      const h = createHash("sha256");
      await new Promise((ok, ko) => createReadStream(join(RACINE, rel)).on("data", (d) => h.update(d)).on("end", ok).on("error", ko));
      sortie.push(h.digest("hex"));
    }
    EMPREINTES_DISQUE.set(cle, sortie);
  }
  return EMPREINTES_DISQUE.get(cle);
}
function tuileDe(point, z) {
  const n = 2 ** z, lat = (point.lat * Math.PI) / 180;
  return [z, Math.floor(((point.lon + 180) / 360) * n), Math.floor(((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2) * n)];
}

// ---------- étapes communes ----------
async function chargerAncienCode(c) {
  const ancienPrecache = JSON.parse(ANCIENS_FICHIERS.get("data/precache.json").toString("utf8"));
  c.serveur.etat.ancien = true;
  await c.onglet.commande("Page.navigate", { url: ADRESSE });
  await attendrePrecache(c.onglet, ancienPrecache);
  if (await c.onglet.evaluer("typeof Stockage.reprise")  !== "undefined") throw new Error("l'ancien code n'est pas celui attendu");
}

function attendrePrecache(onglet, precache) {
  return attendre(() => onglet.evaluer(`(async () => {
    if (document.readyState !== 'complete' || typeof Stockage === 'undefined' || !navigator.serviceWorker.controller) return 0;
    const cles = (await caches.keys()).filter((k) => k.startsWith('${PREFIXE_CACHE}'));
    if (cles.length !== 1 || cles[0] !== '${PREFIXE_CACHE}${precache.build}') return 0;
    return (await (await caches.open(cles[0])).keys()).length >= ${precache.fichiers.length};
  })()`), 180000, "précache du service worker (build " + precache.build + ")");
}

/* Bascule le serveur sur le code du dossier de travail, recharge, et rend le résultat de la reprise. */
async function passerAuNouveauCode(c, options = {}) {
  c.serveur.etat.ancien = false;
  if (options.sansMove) await c.onglet.commande("Page.addScriptToEvaluateOnNewDocument", { source: `(${couperMove})()` });
  await c.onglet.commande("Page.reload");
  return attendreReprise(c.onglet);
}

async function attendreReprise(onglet) {
  await attendre(() => onglet.evaluer("document.readyState === 'complete' && typeof Stockage !== 'undefined' && typeof Stockage.reprise === 'function'"),
    60000, "chargement du nouveau code");
  return onglet.evaluer("Stockage.reprise()");
}

/* Les octets que l'application relit sont ceux des fichiers publiés, et elle ne les demande pas au serveur. */
async function verifierOctets(c, cles, libelle) {
  const depuis = c.serveur.etat.requetes.length;
  const ecarts = [];
  for (const cle of cles) {
    if (!pareil(await c.onglet.essai(`empreintes(${JSON.stringify(cle)})`), await empreintesDisque(cle))) ecarts.push(cle);
  }
  c.verifier(libelle + " : octets relus identiques aux fichiers publiés (sha256 par morceau)", ecarts.length === 0, ecarts);
  const demandes = cles.flatMap((cle) => c.serveur.surPaquet(cle, depuis));
  c.verifier(libelle + " : lus dans l'OPFS, aucune requête au serveur", demandes.length === 0, demandes.slice(0, 3));
}

// ---------- scénarios ----------
const SCENARIOS = {
  "installation neuve : tout va dans le dossier de l'application": async (c) => {
    const petit = PAR_TAILLE[0];
    c.serveur.etat.ancien = false;
    await c.onglet.commande("Page.navigate", { url: ADRESSE });
    await attendrePrecache(c.onglet, PRECACHE);
    const reprise = await attendreReprise(c.onglet);
    c.verifier("rien à reprendre", pareil(reprise, { repris: [], echecs: [] }), reprise);
    c.verifier("aucun dossier de paquets avant installation", pareil(await c.onglet.essai("racine()"), []), await c.onglet.essai("racine()"));
    await c.onglet.essai(`installer(${JSON.stringify([petit])})`);
    c.verifier(`« ${petit} » installé dans « ${DOSSIER} », pas de dossier commun`,
      pareil(await c.onglet.essai("racine()"), [DOSSIER]) && paquetComplet(await c.onglet.essai(`arbre("${DOSSIER}")`), petit), await c.onglet.essai("racine()"));
    await verifierOctets(c, [petit], petit);
  },

  "reprise par déplacement, mise à jour, puis serveur coupé": async (c) => {
    await chargerAncienCode(c);
    await c.onglet.essai(`installer(${JSON.stringify(CLES)})`);
    const avant = await c.onglet.essai(`arbre("${ANCIEN_DOSSIER}")`);
    c.verifier(`ancien code : ${CLES.length} paquets installés dans le dossier commun « ${ANCIEN_DOSSIER} »`,
      pareil(await c.onglet.essai("racine()"), [ANCIEN_DOSSIER]) && CLES.every((cle) => paquetComplet(avant, cle)), avant);

    const debut = Date.now();
    const reprise = await passerAuNouveauCode(c);
    console.log(`   (nouveau code chargé et reprise terminée en ${Date.now() - debut} ms)`);
    c.verifier("reprise : tous les paquets ramenés, aucun échec", pareil(trie(reprise.repris), trie(CLES)) && reprise.echecs.length === 0, reprise);
    const apres = await c.onglet.essai(`arbre("${DOSSIER}")`);
    c.verifier(`paquets complets dans « ${DOSSIER} », copie de version.json comprise`,
      CLES.every((cle) => paquetComplet(apres, cle)) && apres["version.json"] > 0, apres);
    c.verifier(`dossier commun « ${ANCIEN_DOSSIER} » effacé`, pareil(await c.onglet.essai("racine()"), [DOSSIER]), await c.onglet.essai("racine()"));
    const etats = await c.onglet.essai(`etats(${JSON.stringify(CLES)})`);
    c.verifier("l'application les voit installés et à jour", CLES.every((cle) => etats[cle].installe && !etats[cle].perime), etats);

    console.log("   Mise à jour du service worker par le bandeau…");
    await c.onglet.evaluer("navigator.serviceWorker.getRegistration().then((r) => r.update()).then(() => true)");
    await attendre(() => c.onglet.evaluer("!document.getElementById('mise-a-jour').hidden"), 180000, "bandeau de mise à jour");
    await c.onglet.evaluer("window.__avantMiseAJour = true; document.getElementById('b-mettre-a-jour').click()");
    await attendre(() => c.onglet.evaluer("!window.__avantMiseAJour && document.readyState === 'complete'"), 60000, "rechargement après la mise à jour");
    await attendrePrecache(c.onglet, PRECACHE);
    await attendreReprise(c.onglet);

    console.log("   Serveur coupé, rechargement…");
    await c.serveur.couper();
    await attendre(async () => !(await portOuvert(PORT)), 10000, "arrêt du serveur");
    await c.onglet.commande("Page.reload");
    await attendre(() => c.onglet.evaluer("document.readyState === 'complete' && typeof Panneau !== 'undefined' && typeof Stockage.reprise === 'function'"), 30000, "rechargement hors ligne");
    await pause(1500);
    const [z, x, y] = tuileDe(CENTRE, VERSION.paquets.fond.zoom_max);
    const [ze, xe, ye] = tuileDe(CENTRE, 5);
    const horsLigne = {
      "page servie par le service worker, avec le nouveau code": "!!navigator.serviceWorker.controller && typeof Stockage.reprise === 'function'",
      "seconde reprise : plus rien à faire": "Stockage.reprise().then((r) => r.repris.length === 0 && r.echecs.length === 0)",
      "tous les paquets installés": `__essai.etats(${JSON.stringify(CLES)}).then((e) => Object.values(e).every((x) => x.installe && !x.perime))`,
      [`carte détaillée : tuile ${z}/${x}/${y} (${CENTRE.nom}) lue`]: `Carte.archive('fond').getZxy(${z}, ${x}, ${y}).then((r) => !!r && r.data.byteLength > 1000)`,
      "carte d'ensemble (Europe) lue": `Carte.archive('contexte').getZxy(${ze}, ${xe}, ${ye}).then((r) => !!r && r.data.byteLength > 500)`,
      [`à la racine de l'OPFS : « ${DOSSIER} » seul, pas de dossier commun`]: `__essai.racine().then((r) => r.join(', ') === '${DOSSIER}' || r.join(', '))`,
    };
    await c.onglet.essai("racine()");   // injecte les outils dans la page rechargée
    for (const [nom, expression] of Object.entries({ ...horsLigne, ...(await verificationsDeLApplication()) })) {
      let resultat;
      try { resultat = await c.onglet.evaluer(`Promise.resolve(${expression})`); } catch (e) { resultat = "erreur : " + e.message.split("\n")[0]; }
      c.verifier("hors ligne — " + nom, resultat === true, resultat);
    }
    await verifierOctets(c, CLES, "hors ligne — les " + CLES.length + " paquets");
  },

  "reprise par copie (navigateur sans move())": async (c) => {
    await chargerAncienCode(c);
    await c.onglet.essai(`installer(${JSON.stringify(CLES)})`);
    const debut = Date.now();
    const reprise = await passerAuNouveauCode(c, { sansMove: true });
    console.log(`   (nouveau code chargé et reprise terminée en ${Date.now() - debut} ms)`);
    const refus = await c.onglet.evaluer("window.__movesRefuses");
    c.verifier("move() bien refusé à chaque fichier : la copie a servi", refus >= CLES.length, refus);
    c.verifier("reprise : tous les paquets ramenés, aucun échec", pareil(trie(reprise.repris), trie(CLES)) && reprise.echecs.length === 0, reprise);
    const apres = await c.onglet.essai(`arbre("${DOSSIER}")`);
    c.verifier(`paquets complets dans « ${DOSSIER} »`, CLES.every((cle) => paquetComplet(apres, cle)), apres);
    c.verifier(`dossier commun « ${ANCIEN_DOSSIER} » effacé`, pareil(await c.onglet.essai("racine()"), [DOSSIER]), await c.onglet.essai("racine()"));
    await verifierOctets(c, CLES, "les " + CLES.length + " paquets");
  },

  "paquet d'une autre application : ni lu, ni déplacé, ni écrasé": async (c) => {
    /* Trois paquets dans le dossier commun : un qu'on fait passer pour celui d'une
       autre application (sha256 inconnu), un à nous, et — si l'application en a
       publié — un à nous d'une version périmée. */
    const disponibles = PAR_TAILLE.filter((cle) => !PERIME || cle !== PERIME.cle);
    const etranger = disponibles[0], notre = disponibles[1];
    const installes = [etranger, notre, ...(PERIME ? [PERIME.cle] : [])];
    await chargerAncienCode(c);
    await c.onglet.essai(`installer(${JSON.stringify(installes)})`);
    await c.onglet.essai(`retoucherManifeste(${JSON.stringify([ANCIEN_DOSSIER, etranger, "manifeste.json"])}, "sha256", "${"e".repeat(64)}")`);
    if (PERIME) await c.onglet.essai(`retoucherManifeste(${JSON.stringify([ANCIEN_DOSSIER, PERIME.cle, "manifeste.json"])}, "sha256", "${PERIME.sha256}")`);
    const lireEtranger = async () => ({
      fichiers: (await c.onglet.essai(`arbre("${ANCIEN_DOSSIER}")`))[etranger],
      manifeste: await c.onglet.essai(`lireTexte(${JSON.stringify([ANCIEN_DOSSIER, etranger, "manifeste.json"])})`),
    });
    const temoin = await lireEtranger();

    const reprise = await passerAuNouveauCode(c);
    c.verifier(`reprise : « ${installes.slice(1).join(" », « ")} » ramenés, pas « ${etranger} »`,
      pareil(trie(reprise.repris), trie(installes.slice(1))) && reprise.echecs.length === 0, reprise);
    c.verifier(`« ${ANCIEN_DOSSIER}/${etranger} » (autre application) intact`, pareil(await lireEtranger(), temoin), await lireEtranger());
    const ancien = await c.onglet.essai(`arbre("${ANCIEN_DOSSIER}")`);
    c.verifier("le dossier commun ne garde que lui (et sa copie de version.json)", pareil(trie(Object.keys(ancien)), trie([etranger, "version.json"])), ancien);
    const etats = await c.onglet.essai(`etats(${JSON.stringify(installes)})`);
    c.verifier(`« ${etranger} » : non installé pour cette application`, etats[etranger].installe === false, etats);
    c.verifier(`« ${notre} » : installé et à jour`, etats[notre].installe && !etats[notre].perime, etats);
    if (PERIME) c.verifier(`« ${PERIME.cle} » d'une ancienne version : repris, signalé périmé`, etats[PERIME.cle].installe && etats[PERIME.cle].perime, etats);

    const depuis = c.serveur.etat.requetes.length;
    await c.onglet.evaluer(`Stockage.lire(${JSON.stringify(etranger)}, 0, 16).then((b) => b.byteLength)`);
    c.verifier(`lecture de « ${etranger} » : demandée au serveur, pas prise dans le dossier commun`,
      c.serveur.surPaquet(etranger, depuis).some((r) => r.plage === "bytes=0-15"), c.serveur.surPaquet(etranger, depuis));

    await c.onglet.essai(`installer(${JSON.stringify([etranger])})`);
    c.verifier(`installation de « ${etranger} » : dans « ${DOSSIER} »`, paquetComplet(await c.onglet.essai(`arbre("${DOSSIER}")`), etranger), await c.onglet.essai(`arbre("${DOSSIER}")`));
    c.verifier("… sans toucher à celui de l'autre application", pareil(await lireEtranger(), temoin), await lireEtranger());
    await verifierOctets(c, [etranger, notre], `« ${etranger} » et « ${notre} »`);
    await c.onglet.evaluer(`Stockage.supprimer(${JSON.stringify(etranger)}).then(() => true)`);
    c.verifier(`suppression de « ${etranger} » : retiré de « ${DOSSIER} »`, !(etranger in (await c.onglet.essai(`arbre("${DOSSIER}")`))), await c.onglet.essai(`arbre("${DOSSIER}")`));
    c.verifier("… celui de l'autre application toujours intact", pareil(await lireEtranger(), temoin), await lireEtranger());

    await c.onglet.commande("Page.reload");
    await pause(300);
    const seconde = await attendreReprise(c.onglet);
    c.verifier("lancement suivant : rien à reprendre, rien de touché", pareil(seconde, { repris: [], echecs: [] }) && pareil(await lireEtranger(), temoin), seconde);
  },

  "reprise interrompue à mi-chemin : terminée au lancement suivant": async (c) => {
    const noms = Object.keys(morceauxAttendus(MULTI));
    await chargerAncienCode(c);
    await c.onglet.essai(`installer(${JSON.stringify([MULTI])})`);
    /* L'état que laisse une reprise coupée après le premier morceau : marqueur et
       premier morceau arrivés, début de copie du deuxième, le reste et le manifeste
       encore dans le dossier commun. */
    await c.onglet.essai(`ecrireTexte(${JSON.stringify([DOSSIER, MULTI, "en-cours.json"])}, ${JSON.stringify(JSON.stringify({ sha256: VERSION.paquets[MULTI].sha256, reprise: true }))})`);
    await c.onglet.essai(`deplacer(${JSON.stringify([ANCIEN_DOSSIER, MULTI, noms[0]])}, ${JSON.stringify([DOSSIER, MULTI, noms[0]])})`);
    await c.onglet.essai(`ecrireOctets(${JSON.stringify([DOSSIER, MULTI, noms[1]])}, 1000, 255)`);
    const etatDepart = { ancien: (await c.onglet.essai(`arbre("${ANCIEN_DOSSIER}")`))[MULTI], nouveau: (await c.onglet.essai(`arbre("${DOSSIER}")`))[MULTI] };
    c.verifier(`état de départ : « ${noms[0]} » déjà déplacé, « ${noms[1]} » à moitié copié, pas de manifeste à l'arrivée`,
      !(noms[0] in etatDepart.ancien) && etatDepart.nouveau[noms[1]] === 1000 && !("manifeste.json" in etatDepart.nouveau), etatDepart);

    const reprise = await passerAuNouveauCode(c);
    c.verifier(`reprise : « ${MULTI} » terminé`, pareil(reprise, { repris: [MULTI], echecs: [] }), reprise);
    c.verifier(`paquet complet dans « ${DOSSIER} », marqueur retiré`, paquetComplet(await c.onglet.essai(`arbre("${DOSSIER}")`), MULTI), await c.onglet.essai(`arbre("${DOSSIER}")`));
    c.verifier(`dossier commun « ${ANCIEN_DOSSIER} » effacé`, pareil(await c.onglet.essai("racine()"), [DOSSIER]), await c.onglet.essai("racine()"));
    await verifierOctets(c, [MULTI], MULTI);
  },

  "installation interrompue dans l'ancien dossier : reprise, puis achevée par le réseau": async (c) => {
    const attendus = morceauxAttendus(MULTI), noms = Object.keys(attendus);
    const dernier = noms.at(-1), moitie = Math.floor(attendus[dernier] / 2);
    await chargerAncienCode(c);
    await c.onglet.essai(`installer(${JSON.stringify([MULTI])})`);
    /* Ce que laisse un téléchargement coupé : pas de manifeste, le marqueur, un dernier morceau incomplet. */
    await c.onglet.essai(`supprimer(${JSON.stringify([ANCIEN_DOSSIER, MULTI, "manifeste.json"])})`);
    await c.onglet.essai(`ecrireTexte(${JSON.stringify([ANCIEN_DOSSIER, MULTI, "en-cours.json"])}, ${JSON.stringify(JSON.stringify({ sha256: VERSION.paquets[MULTI].sha256 }))})`);
    await c.onglet.essai(`tronquer(${JSON.stringify([ANCIEN_DOSSIER, MULTI, dernier])}, ${moitie})`);

    const reprise = await passerAuNouveauCode(c);
    c.verifier(`reprise : « ${MULTI} » ramené tel quel`, pareil(reprise, { repris: [MULTI], echecs: [] }), reprise);
    const apres = (await c.onglet.essai(`arbre("${DOSSIER}")`))[MULTI];
    c.verifier("morceaux partiels et marqueur à l'arrivée, pas de manifeste",
      apres && !("manifeste.json" in apres) && apres["en-cours.json"] > 0 && apres[dernier] === moitie && apres[noms[0]] === attendus[noms[0]], apres);
    const etats = await c.onglet.essai(`etats(${JSON.stringify([MULTI])})`);
    c.verifier("l'application le voit non installé", etats[MULTI].installe === false, etats);

    const depuis = c.serveur.etat.requetes.length;
    await c.onglet.essai(`installer(${JSON.stringify([MULTI])})`);
    /* Le téléchargeur demande un morceau entier ou sa fin (« bytes=N- ») ; les plages
       fermées sont les tuiles que la carte lit en ligne tant que le paquet manque. */
    const demandes = c.serveur.surPaquet(MULTI, depuis).filter((r) => !/^bytes=\d+-\d+$/.test(r.plage || ""));
    c.verifier(`installation reprise où elle s'était arrêtée : un seul téléchargement, « ${dernier} » à partir de l'octet ${moitie}`,
      demandes.length === 1 && demandes[0].chemin.endsWith(dernier) && demandes[0].plage === `bytes=${moitie}-`, demandes);
    c.verifier(`paquet complet dans « ${DOSSIER} »`, paquetComplet(await c.onglet.essai(`arbre("${DOSSIER}")`), MULTI), await c.onglet.essai(`arbre("${DOSSIER}")`));
    await verifierOctets(c, [MULTI], MULTI);
  },

  "deux onglets en même temps : une seule reprise, rien de perdu": async (c) => {
    await chargerAncienCode(c);
    await c.onglet.essai(`installer(${JSON.stringify(CLES)})`);
    c.serveur.etat.ancien = false;
    /* La copie (move() coupé) laisse au second onglet le temps d'arriver pendant que le premier travaille. */
    const second = await new Onglet((await devtools("/json/new?about:blank", "PUT")).webSocketDebuggerUrl).ouvrir();
    for (const o of [c.onglet, second]) await o.commande("Page.addScriptToEvaluateOnNewDocument", { source: `(${couperMove})()` });
    await Promise.all([c.onglet.commande("Page.reload"), second.commande("Page.navigate", { url: ADRESSE })]);
    const reprises = await Promise.all([attendreReprise(c.onglet), attendreReprise(second)]);
    const repris = reprises.flatMap((r) => r.repris), echecs = reprises.flatMap((r) => r.echecs);
    c.verifier("chaque paquet repris une fois, par l'un ou l'autre onglet, aucun échec",
      pareil(trie(repris), trie(CLES)) && echecs.length === 0, reprises);
    const apres = await second.essai(`arbre("${DOSSIER}")`);
    c.verifier(`paquets complets dans « ${DOSSIER} », dossier commun effacé`,
      CLES.every((cle) => paquetComplet(apres, cle)) && pareil(await second.essai("racine()"), [DOSSIER]), apres);
    for (const [nom, o] of [["premier", c.onglet], ["second", second]]) {
      const etats = await o.essai(`etats(${JSON.stringify(CLES)})`);
      c.verifier(`${nom} onglet : tous les paquets installés`, CLES.every((cle) => etats[cle].installe && !etats[cle].perime), etats);
    }
    await verifierOctets({ ...c, onglet: second }, CLES, "second onglet — les " + CLES.length + " paquets");
  },

  "telechargeur.js d'avant resté en cache : pas de blocage, reprise au lancement suivant": async (c) => {
    /* Hors ligne, le service worker peut servir le nouveau stockage.js avec l'ancien
       worker, qui ignore la demande de reprise : la carte ne doit pas rester en attente,
       et les paquets ne doivent pas être perdus. */
    const petits = PAR_TAILLE.slice(0, 2);
    await chargerAncienCode(c);
    await c.onglet.essai(`installer(${JSON.stringify(petits)})`);
    const temoin = await c.onglet.essai(`arbre("${ANCIEN_DOSSIER}")`);
    c.serveur.etat.figes.add("telechargeur.js");
    const debut = Date.now();
    const reprise = await passerAuNouveauCode(c);
    const duree = Date.now() - debut;
    c.verifier("la reprise rend la main au bout de cinq secondes, un échec par paquet",
      duree > 4000 && duree < 15000 && reprise.repris.length === 0 && pareil(trie(reprise.echecs.map((e) => e.cle)), trie(petits)), { duree, reprise });
    const message = await c.onglet.evaluer("(() => { const z = document.getElementById('message'); return z.hidden ? '' : z.textContent; })()");
    c.verifier("l'application le dit : « Cartes hors ligne indisponibles… »", /^Cartes hors ligne indisponibles/.test(message), message);
    c.verifier("paquets intacts dans le dossier commun", pareil(await c.onglet.essai(`arbre("${ANCIEN_DOSSIER}")`), temoin), await c.onglet.essai(`arbre("${ANCIEN_DOSSIER}")`));
    let etats = await c.onglet.essai(`etats(${JSON.stringify(petits)})`);
    c.verifier("en attendant, ils ne sont pas lus : non installés pour l'application", petits.every((cle) => !etats[cle].installe), etats);

    c.serveur.etat.figes.clear();
    await c.onglet.commande("Page.reload");
    await pause(300);
    const seconde = await attendreReprise(c.onglet);
    c.verifier("lancement suivant, bon worker : paquets repris", pareil(trie(seconde.repris), trie(petits)) && seconde.echecs.length === 0, seconde);
    etats = await c.onglet.essai(`etats(${JSON.stringify(petits)})`);
    c.verifier("installés, dossier commun effacé", petits.every((cle) => etats[cle].installe) && pareil(await c.onglet.essai("racine()"), [DOSSIER]), etats);
    await verifierOctets(c, petits, "« " + petits.join(" », « ") + " »");
  },
};

/* Les vérifications propres à l'application, quand elle a sa recette « mode avion ». */
async function verificationsDeLApplication() {
  if (!existsSync(join(RACINE, "build", "recette_hors_ligne.mjs"))) return {};
  return (await import("./recette_hors_ligne.mjs")).VERIFICATIONS;
}

// ---------- déroulement ----------
async function jouer(nom, scenario, navigateur) {
  console.log("\n=== " + nom);
  const profil = mkdtempSync(join(tmpdir(), "recette-reprise-"));
  const serveur = await demarrerServeur();
  const chrome = spawn(navigateur, ["--headless=new", "--remote-debugging-port=" + PORT_DEVTOOLS, "--user-data-dir=" + profil,
    "--no-first-run", "--disable-gpu", "--window-size=360,800", "about:blank"], { stdio: "ignore" });
  let echecs = 0, onglet = null;
  const verifier = (libelle, ok, detail) => {
    if (!ok) echecs++;
    console.log(`   ${ok ? "OK    " : "ÉCHEC "} ${libelle}${ok ? "" : " → " + JSON.stringify(detail)}`);
  };
  try {
    const cible = await attendre(async () => (await devtools("/json")).find((x) => x.type === "page"), 15000, "navigateur");
    onglet = await new Onglet(cible.webSocketDebuggerUrl).ouvrir();
    await scenario({ onglet, serveur, verifier });
  } catch (e) {
    echecs++;
    console.log("   ÉCHEC  scénario interrompu → " + e.message.split("\n")[0]);
  } finally {
    try { await onglet?.commande("Browser.close"); } catch { /* déjà fermé */ }
    chrome.kill();
    await serveur.couper();
    await attendre(async () => !(await portOuvert(PORT_DEVTOOLS)), 10000, "arrêt du navigateur").catch(() => {});
    await pause(500);
    try { rmSync(profil, { recursive: true, force: true }); } catch { /* profil encore verrouillé : laissé au nettoyage du système */ }
  }
  return echecs;
}

async function main() {
  const navigateur = NAVIGATEURS.find((x) => existsSync(x));
  if (!navigateur) throw new Error("aucun navigateur trouvé (variable NAVIGATEUR pour en indiquer un)");
  if (!ANCIENS_FICHIERS.get("stockage.js")) throw new Error("stockage.js n'a pas changé depuis " + ANCIEN_CODE + " : rien à éprouver");
  if (!ANCIENS_FICHIERS.get("sw.js") || !ANCIENS_FICHIERS.get("data/precache.json")) {
    throw new Error("le build n'a pas changé depuis " + ANCIEN_CODE + " : lancer d'abord python build/manifeste.py");
  }
  const ancienne = JSON.parse(ANCIENS_FICHIERS.get("data/version.json").toString("utf8"));
  const changes = CLES.filter((cle) => !ancienne.paquets[cle] || ancienne.paquets[cle].sha256 !== VERSION.paquets[cle].sha256);
  if (changes.length) throw new Error("paquets republiés depuis " + ANCIEN_CODE + " (" + changes.join(", ") + ") : la recette suppose les mêmes octets");
  const filtre = (process.argv[2] || "").toLowerCase();
  const choisis = Object.entries(SCENARIOS).filter(([nom]) => nom.toLowerCase().includes(filtre));
  console.log(`Ancien code : ${ANCIEN_CODE} (dossier « ${ANCIEN_DOSSIER} ») · nouveau : dossier de travail (dossier « ${DOSSIER} », build ${PRECACHE.build})`);
  console.log(`Paquets : ${CLES.join(", ")} · interruptions simulées sur « ${MULTI} »${PERIME ? ` · ancienne version connue de « ${PERIME.cle} »` : ""}`);
  let echecs = 0;
  for (const [nom, scenario] of choisis) echecs += await jouer(nom, scenario, navigateur);
  console.log(echecs ? `\n${echecs} vérification(s) en échec.` : `\nTout passe (${choisis.length} scénario(s)) : les paquets déjà installés suivent l'application dans son dossier.`);
  process.exit(echecs ? 1 : 0);
}

main().catch((e) => { console.error("Recette interrompue :", e.message); process.exit(1); });
