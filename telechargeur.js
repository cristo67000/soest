"use strict";
/* Worker de téléchargement des paquets vers l'OPFS.
 *
 * Seul un worker dédié peut ouvrir un fichier OPFS en écriture synchrone
 * (createSyncAccessHandle), ce qui est aussi la seule voie commune à Chrome,
 * Firefox et Safari. Chaque morceau est écrit à sa place ; si une installation
 * a été interrompue, on reprend là où le fichier s'arrête (requête Range).
 * Le manifeste n'est écrit qu'à la toute fin : tant qu'il manque, le paquet
 * est considéré comme absent par stockage.js.
 *
 * Le dossier OPFS où ranger les paquets est donné par stockage.js dans chaque
 * message (`dossier`) : il est propre à l'application, car toutes celles du
 * même compte GitHub Pages partagent une origine, donc un seul OPFS. */
var controleur = null;

self.onmessage = function (ev) {
  var m = ev.data;
  if (m.type === "installer") installer(m);
  else if (m.type === "reprendre") reprendre(m);
  else if (m.type === "annuler" && controleur) controleur.abort();
};

function ecrireTexte(dossier, nom, texte) {
  return dossier.getFileHandle(nom, { create: true }).then(function (fh) {
    return fh.createSyncAccessHandle();
  }).then(function (h) {
    try {
      h.truncate(0);
      h.write(new TextEncoder().encode(texte), { at: 0 });
      h.flush();
    } finally {
      h.close();
    }
  });
}

function lireJson(dossier, nom) {
  return dossier.getFileHandle(nom).then(function (fh) { return fh.getFile(); })
    .then(function (f) { return f.text(); })
    .then(function (t) { try { return JSON.parse(t); } catch (e) { return null; } })
    .catch(function () { return null; });
}

async function installer(m) {
  controleur = new AbortController();
  var signal = controleur.signal;
  try {
    // un stockage.js d'avant ce changement ne donne pas de dossier : ne rien écrire au hasard
    if (!m.dossier) throw new Error("dossier OPFS non précisé (rechargez l'application)");
    var racine = await navigator.storage.getDirectory();
    var paquets = await racine.getDirectoryHandle(m.dossier, { create: true });
    var dossier = await paquets.getDirectoryHandle(m.cle, { create: true });
    /* Reprise ou nouvelle version ? Un morceau déjà présent n'est réutilisable
       que s'il appartient à la version en cours de téléchargement : on le sait
       par le marqueur « en-cours.json » (écrit avant le premier octet, effacé à
       la fin) ou par le manifeste d'une installation complète. Sinon — mise à
       jour vers une autre version, dont les morceaux ont souvent exactement la
       même taille — tout repart de zéro : sans cela, l'ancienne archive restait
       en place sous un manifeste neuf (piège rencontré le 2026-11-01). */
    var cible = m.manifeste.sha256 || "";
    var enCours = await lireJson(dossier, "en-cours.json");
    var ancien = await lireJson(dossier, "manifeste.json");
    var memeVersion = !!cible && ((enCours && enCours.sha256 === cible) || (!enCours && ancien && ancien.sha256 === cible));
    try { await dossier.removeEntry("manifeste.json"); } catch (e) { /* absent */ }
    if (!memeVersion) {
      for await (var ancienNom of dossier.keys()) {
        try { await dossier.removeEntry(ancienNom); } catch (e) { /* tant pis */ }
      }
    }
    await ecrireTexte(dossier, "en-cours.json", JSON.stringify({ sha256: cible, debut: new Date().toISOString() }));

    var total = 0, recu = 0, dernierEnvoi = 0;
    m.morceaux.forEach(function (x) { total += x.taille; });
    function progression(force) {
      var t = Date.now();
      if (force || t - dernierEnvoi > 150) {
        dernierEnvoi = t;
        self.postMessage({ type: "progression", recu: recu, total: total });
      }
    }

    // Morceaux d'une version précédente qui ne sont plus listés : supprimés.
    var attendus = {};
    m.morceaux.forEach(function (x) { attendus[x.nom] = true; });
    for await (var entree of dossier.keys()) {
      if (!attendus[entree] && entree !== "manifeste.json" && entree !== "en-cours.json") {
        try { await dossier.removeEntry(entree); } catch (e) { /* tant pis */ }
      }
    }

    for (var i = 0; i < m.morceaux.length; i++) {
      var morceau = m.morceaux[i];
      var fh = await dossier.getFileHandle(morceau.nom, { create: true });
      var h = await fh.createSyncAccessHandle();
      try {
        var taille = h.getSize();
        if (taille > morceau.taille) { h.truncate(0); taille = 0; }
        recu += taille;
        if (taille < morceau.taille) {
          var entetes = taille > 0 ? { Range: "bytes=" + taille + "-" } : {};
          var r = await fetch(morceau.url, { headers: entetes, signal: signal, cache: "no-store" });
          if (!r.ok) throw new Error("HTTP " + r.status + " sur " + morceau.nom);
          if (r.status !== 206 && taille > 0) {
            // le serveur a ignoré la reprise : on repart du début de ce morceau
            recu -= taille;
            h.truncate(0);
            taille = 0;
          }
          var lecteur = r.body.getReader();
          while (true) {
            var etape = await lecteur.read();
            if (etape.done) break;
            h.write(etape.value, { at: taille });
            taille += etape.value.byteLength;
            recu += etape.value.byteLength;
            progression(false);
          }
          h.flush();
        }
        if (h.getSize() !== morceau.taille) {
          throw new Error("taille inattendue pour " + morceau.nom + " (" + h.getSize() + " au lieu de " + morceau.taille + ")");
        }
      } finally {
        h.close();
      }
      progression(true);
    }

    await ecrireTexte(dossier, "manifeste.json", JSON.stringify(m.manifeste));
    try { await dossier.removeEntry("en-cours.json"); } catch (e) { /* déjà absent */ }
    if (m.versionTexte) {
      try { await ecrireTexte(paquets, "version.json", m.versionTexte); } catch (e) { /* facultatif */ }
    }
    self.postMessage({ type: "termine" });
  } catch (e) {
    self.postMessage({
      type: "erreur",
      message: (e && e.message) || String(e),
      annule: !!(e && e.name === "AbortError")
    });
  }
}

/* ---------- reprise des paquets de l'ancien dossier commun ----------
 *
 * Avant le 2026-12-27, toutes les applications de l'origine rangeaient leurs
 * paquets dans le même dossier « paquets/<clé> ». stockage.js demande ici de
 * ramener dans le dossier de l'application ceux qui portent une somme de
 * contrôle qu'elle a publiée (`m.sha256[cle]`) ; les autres appartiennent à une
 * autre application et restent où ils sont, intacts.
 *
 * Chaque fichier est déplacé (move(), immédiat) ou, à défaut, recopié puis
 * effacé. L'ordre rend l'opération rejouable après une interruption :
 *   1. marqueur « en-cours.json » (sha256) dans le dossier d'arrivée ;
 *   2. morceaux, un par un ;
 *   3. manifeste — écrit en dernier, comme à l'installation : sans lui le
 *      paquet n'existe pas pour stockage.js ;
 *   4. suppression de l'ancien dossier du paquet.
 * Interrompue entre 1 et 3, la reprise retrouve au lancement suivant l'ancien
 * manifeste et le marqueur de même sha256, et déplace ce qui reste. Si entre
 * temps l'utilisateur a relancé l'installation, le téléchargeur a suivi la même
 * règle du marqueur : même sha256, il a complété ; autre sha256, il a tout
 * repris de zéro et c'est sa version qui prime. */
async function lireTexteDans(dossier, nom) {
  try { return await (await (await dossier.getFileHandle(nom)).getFile()).text(); } catch (e) { return null; }
}

async function tailleDans(dossier, nom) {
  try { return (await (await dossier.getFileHandle(nom)).getFile()).size; } catch (e) { return -1; }
}

async function nomsDans(dossier) {
  var noms = [];
  for await (var nom of dossier.keys()) noms.push(nom);
  return noms;
}

/* Un seul onglet à la fois : deux reprises simultanées se voleraient les fichiers. */
function sousVerrou(nom, fn) {
  return (navigator.locks && navigator.locks.request) ? navigator.locks.request(nom, fn) : fn();
}

async function deplacer(source, cible, nom) {
  var fh = await source.getFileHandle(nom);
  // ce que le dossier d'arrivée aurait sous ce nom est un reste (copie interrompue) : la source fait foi
  try { await cible.removeEntry(nom); } catch (e) { /* absent */ }
  if (typeof fh.move === "function") {
    try { await fh.move(cible, nom); return; } catch (e) { /* repli sur la copie */ }
  }
  var fichier = await fh.getFile();
  var h = await (await cible.getFileHandle(nom, { create: true })).createSyncAccessHandle();
  try {
    h.truncate(0);
    var pos = 0;
    while (pos < fichier.size) {
      var bloc = new Uint8Array(await fichier.slice(pos, pos + 8388608).arrayBuffer());
      if (!bloc.byteLength) throw new Error("lecture interrompue de " + nom);
      h.write(bloc, { at: pos });
      pos += bloc.byteLength;
    }
    h.flush();
  } finally {
    h.close();
  }
  await source.removeEntry(nom);
}

/* Vrai si le paquet a été ramené dans le dossier de l'application. */
async function reprendrePaquet(racine, m, cle) {
  var ancien = await racine.getDirectoryHandle(m.ancien);
  var source;
  try { source = await ancien.getDirectoryHandle(cle); } catch (e) { return false; }   // déjà repris par un autre onglet
  var texte = await lireTexteDans(source, "manifeste.json");
  var manifeste = null;
  try { manifeste = texte ? JSON.parse(texte) : null; } catch (e) { manifeste = null; }
  var marqueur = await lireJson(source, "en-cours.json");
  var sha = manifeste ? manifeste.sha256 : (marqueur ? marqueur.sha256 : null);
  var admis = (m.sha256 && m.sha256[cle]) || [];
  if (!sha || admis.indexOf(sha) < 0) return false;                  // paquet d'une autre application : on n'y touche pas
  if (manifeste && !Array.isArray(manifeste.morceaux)) return false; // manifeste d'une forme inconnue : idem

  var nouveau = await racine.getDirectoryHandle(m.dossier, { create: true });
  var cible = await nouveau.getDirectoryHandle(cle, { create: true });
  var enCours = await lireJson(cible, "en-cours.json");
  if ((await tailleDans(cible, "manifeste.json")) >= 0 || (enCours && enCours.sha256 !== sha)) {
    /* Le paquet est déjà installé dans notre dossier, ou une autre version y est
       en cours de téléchargement : c'est elle qui prime, l'ancien est en trop. */
    await ancien.removeEntry(cle, { recursive: true });
    return false;
  }
  if (!enCours) {
    // pas de marqueur : rien de fiable dans le dossier d'arrivée, on repart d'un dossier vide
    var restes = await nomsDans(cible);
    for (var r = 0; r < restes.length; r++) await cible.removeEntry(restes[r], { recursive: true });
    await ecrireTexte(cible, "en-cours.json", JSON.stringify({ sha256: sha, debut: new Date().toISOString(), reprise: true }));
  }

  var noms = await nomsDans(source);
  for (var i = 0; i < noms.length; i++) {
    if (noms[i] !== "manifeste.json") await deplacer(source, cible, noms[i]);
  }

  if (manifeste) {
    var attendus = { "en-cours.json": true };
    for (var j = 0; j < manifeste.morceaux.length; j++) {
      var morceau = manifeste.morceaux[j];
      attendus[morceau.nom] = true;
      if ((await tailleDans(cible, morceau.nom)) !== morceau.taille) {
        /* Paquet incomplet malgré son manifeste : inutilisable. Ce qui est arrivé
           reste sous le marqueur et servira à la réinstallation (même sha256). */
        await ancien.removeEntry(cle, { recursive: true });
        throw new Error("paquet incomplet (" + morceau.nom + ")");
      }
    }
    var presents = await nomsDans(cible);
    for (var k = 0; k < presents.length; k++) {
      if (!attendus[presents[k]]) await cible.removeEntry(presents[k], { recursive: true });
    }
    await ecrireTexte(cible, "manifeste.json", texte);
    try { await cible.removeEntry("en-cours.json"); } catch (e) { /* déjà absent */ }
  }
  // installation interrompue (pas de manifeste) : morceaux partiels et marqueur ont suivi, elle reprendra d'ici
  await ancien.removeEntry(cle, { recursive: true });
  return true;
}

async function reprendre(m) {
  self.postMessage({ type: "reprise-recue" });
  var repris = [], echecs = [];
  try {
    if (!m.dossier || !m.ancien || m.dossier === m.ancien) throw new Error("dossiers OPFS mal précisés");
    await sousVerrou("opfs-" + m.dossier, async function () {
      var racine = await navigator.storage.getDirectory();
      try { await racine.getDirectoryHandle(m.ancien); } catch (e) { return; }   // un autre onglet a tout repris avant nous
      for (var i = 0; i < m.cles.length; i++) {
        try {
          if (await reprendrePaquet(racine, m, m.cles[i])) repris.push(m.cles[i]);
        } catch (e) {
          echecs.push({ cle: m.cles[i], message: (e && e.message) || String(e) });
        }
      }
      if (repris.length && m.versionTexte) {
        try {
          await ecrireTexte(await racine.getDirectoryHandle(m.dossier, { create: true }), "version.json", m.versionTexte);
        } catch (e) { /* facultatif */ }
      }
      /* L'ancien dossier ne sert plus à personne dès qu'il ne contient plus aucun
         paquet (il n'y reste alors que la copie de version.json) : on l'efface. */
      try {
        var ancien = await racine.getDirectoryHandle(m.ancien);
        var vide = true;
        for await (var entree of ancien.values()) { if (entree.kind === "directory") { vide = false; break; } }
        if (vide) await racine.removeEntry(m.ancien, { recursive: true });
      } catch (e) { /* tant pis : quelques octets */ }
    });
    self.postMessage({ type: "reprise", repris: repris, echecs: echecs });
  } catch (e) {
    self.postMessage({ type: "erreur", message: (e && e.message) || String(e) });
  }
}
