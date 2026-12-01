"use strict";
/* Marchés de Noël : places dessinées sur la carte, état « ouvert / ferme
 * bientôt / fermé » calculé sur l'appareil, fiches avec horaires et sources.
 *
 * Tout vient de data/marches-noel.json, rédigé à la main d'après les sites des
 * organisateurs (dates, horaires par jour, exceptions, source et date de
 * vérification) ; build/marches.py n'y ajoute que le contour des places. Le
 * fichier fait partie de l'application (précaché) : rien ne dépend du réseau.
 *
 * La couche se met en avant toute seule de quinze jours avant le premier
 * marché jusqu'au dernier soir ; hors saison elle reste accessible par la
 * recherche et les réglages. Les heures sont celles de l'Allemagne, quel que
 * soit le fuseau du téléphone. */
var Marches = (function () {
  var carte = Carte.instance();
  var URL_DONNEES = "data/marches-noel.json";
  var CLE_PREF = "soest.marches";          // { saison, visible } : choix explicite de l'utilisateur
  var CLE_ANNONCE = "soest.marchesAnnonce"; // saison déjà annoncée par un message
  var JOURS = ["lun", "mar", "mer", "jeu", "ven", "sam", "dim"];
  var JOURS_FR = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];
  var MOIS_FR = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
  var AVANCE_JOURS = 14;      // mise en avant avant l'ouverture du premier marché
  var SEUIL_FERMETURE = 30;   // minutes : « ferme dans … »
  var COULEURS = { ouvert: "#15803d", bientot: "#b45309", ferme: "#6b7280" };
  var MOTS_GENERAUX = ["noel", "marche de noel", "marches de noel", "weihnachtsmarkt", "weihnachten", "weihnacht", "christmas", "xmas", "avent", "advent"];
  var donnees = null, chargement = null;
  var badgesVivants = [];     // { pastille, detail, marche } tenus à jour chaque demi-minute
  var signature = "";         // états dessinés : on ne redessine que s'ils changent
  var chip = document.getElementById("chip-marches");

  // ---------- temps (heure d'Allemagne) ----------
  function deux(n) { return (n < 10 ? "0" : "") + n; }
  var formats = {};
  /* { iso: "2026-12-01", minute: minutes depuis minuit } dans le fuseau du marché. */
  function heureLocale(date, fuseau) {
    try {
      var f = formats[fuseau] || (formats[fuseau] = new Intl.DateTimeFormat("en-GB", {
        timeZone: fuseau, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }));
      var p = {};
      f.formatToParts(date).forEach(function (x) { p[x.type] = x.value; });
      return { iso: p.year + "-" + p.month + "-" + p.day, minute: (parseInt(p.hour, 10) % 24) * 60 + parseInt(p.minute, 10) };
    } catch (e) {
      // navigateur sans fuseaux : heure de l'appareil
      return { iso: date.getFullYear() + "-" + deux(date.getMonth() + 1) + "-" + deux(date.getDate()), minute: date.getHours() * 60 + date.getMinutes() };
    }
  }
  function instant(maintenant) {
    return heureLocale(maintenant || new Date(), (donnees && donnees.fuseau) || "Europe/Berlin");
  }
  function midi(iso) { return new Date(iso + "T12:00:00Z"); }
  function jourSemaine(iso) { return (midi(iso).getUTCDay() + 6) % 7; }   // 0 = lundi
  function ajouterJours(iso, n) { var d = midi(iso); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function ecartJours(a, b) { return Math.round((midi(b) - midi(a)) / 86400000); }

  function minutes(hhmm) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm).trim());
    return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null;
  }
  function texteHeure(min) { var h = Math.floor(min / 60), m = min % 60; return h + " h" + (m ? " " + deux(m) : ""); }
  function texteDate(iso, avecAnnee) {
    var p = iso.split("-"), j = parseInt(p[2], 10);
    return (j === 1 ? "1er" : j) + " " + MOIS_FR[parseInt(p[1], 10) - 1] + (avecAnnee ? " " + p[0] : "");
  }
  function majuscule(t) { return t.charAt(0).toUpperCase() + t.slice(1); }
  function textePlages(plages) {
    return plages.length ? plages.map(function (p) { return texteHeure(p[0]) + " – " + texteHeure(p[1]); }).join(", ") : "fermé";
  }

  // ---------- horaires et état ----------
  /* Plages d'ouverture d'un jour, en minutes : l'exception datée l'emporte sur
     le jour de la semaine ; hors des dates du marché, rien. */
  function plagesDu(marche, iso) {
    if (iso < marche.debut || iso > marche.fin) return [];
    var exceptions = marche.exceptions || {};
    var brut = Object.prototype.hasOwnProperty.call(exceptions, iso) ? exceptions[iso] : (marche.horaires || {})[JOURS[jourSemaine(iso)]];
    return (brut || []).map(function (p) { return [minutes(p[0]), minutes(p[1])]; })
      .filter(function (p) { return p[0] !== null && p[1] !== null && p[1] > p[0]; })
      .sort(function (a, b) { return a[0] - b[0]; });
  }

  /* { code, libelle, detail } ; code : ouvert | bientot | ferme | avant | termine. */
  function etat(marche, maintenant) {
    var t = instant(maintenant);
    if (t.iso > marche.fin) return { code: "termine", libelle: "Terminé", detail: "depuis le " + texteDate(marche.fin) };
    var plages = plagesDu(marche, t.iso), i;
    for (i = 0; i < plages.length; i++) {
      if (t.minute >= plages[i][0] && t.minute < plages[i][1]) {
        var reste = plages[i][1] - t.minute;
        if (reste <= SEUIL_FERMETURE) return { code: "bientot", libelle: "Ferme dans " + reste + " min", detail: "à " + texteHeure(plages[i][1]) };
        return { code: "ouvert", libelle: "Ouvert", detail: "ferme à " + texteHeure(plages[i][1]) };
      }
    }
    for (i = 0; i < plages.length; i++) {
      if (plages[i][0] > t.minute) {
        var attente = plages[i][0] - t.minute;
        return { code: "ferme", libelle: "Fermé", detail: attente <= 60 ? "ouvre dans " + attente + " min" : "ouvre à " + texteHeure(plages[i][0]) };
      }
    }
    var avant = t.iso < marche.debut;
    var depart = avant ? Math.max(1, ecartJours(t.iso, marche.debut)) : 1;
    for (var n = depart; n < depart + 60; n++) {
      var jour = ajouterJours(t.iso, n);
      if (jour > marche.fin) break;
      var p = plagesDu(marche, jour);
      if (!p.length) continue;
      var quand = n === 1 ? "demain" : n < 7 ? JOURS_FR[jourSemaine(jour)] : "le " + texteDate(jour);
      if (avant) return { code: "avant", libelle: "Pas encore ouvert", detail: "à partir " + (n === 1 ? "de demain" : n < 7 ? "de " + quand : "du " + texteDate(jour)) + ", " + texteHeure(p[0][0]) };
      return { code: "ferme", libelle: "Fermé", detail: "ouvre " + quand + " à " + texteHeure(p[0][0]) };
    }
    if (avant) return { code: "avant", libelle: "Pas encore ouvert", detail: "à partir du " + texteDate(marche.debut, true) };
    return { code: "termine", libelle: "Terminé", detail: "depuis le " + texteDate(marche.fin) };
  }
  function classe(code) { return code === "ouvert" || code === "bientot" ? code : "ferme"; }

  /* Places à contourner pour un itinéraire « au calme ». Faute de mesure de
     fréquentation, c'est une estimation assumée : un marché ouvert est dit à
     l'affluence du vendredi au dimanche, et les autres jours à partir de 16 h.
     Rend { zones: [anneaux], noms: [marchés concernés] }. */
  function affluence(maintenant) {
    var resultat = { zones: [], noms: [] };
    if (!donnees) return resultat;
    var t = instant(maintenant), jour = jourSemaine(t.iso);
    donnees.marches.forEach(function (m) {
      var code = etat(m, maintenant).code;
      if (code !== "ouvert" && code !== "bientot") return;
      if (jour < 4 && t.minute < 16 * 60) return;
      resultat.noms.push(m.nom);
      m.lieux.forEach(function (l) { (l.polygones || []).forEach(function (a) { resultat.zones.push(a); }); });
    });
    return resultat;
  }

  function texteJours(jours) {
    if (jours.length === 7) return "tous les jours";
    var morceaux = [], i = 0;
    while (i < jours.length) {
      var j = i;
      while (j + 1 < jours.length && jours[j + 1] === jours[j] + 1) j++;
      if (j > i + 1) morceaux.push("du " + JOURS_FR[jours[i]] + " au " + JOURS_FR[jours[j]]);
      else if (j === i + 1) morceaux.push(JOURS_FR[jours[i]] + " et " + JOURS_FR[jours[j]]);
      else morceaux.push(JOURS_FR[jours[i]]);
      i = j + 1;
    }
    return morceaux.join(", ");
  }
  /* Semaine type en quelques lignes : « Du lundi au jeudi, dimanche : 11 h – 20 h ». */
  function resumeSemaine(marche) {
    var groupes = [], parCle = {};
    JOURS.forEach(function (cle, i) {
      var plages = ((marche.horaires || {})[cle] || []).map(function (p) { return [minutes(p[0]), minutes(p[1])]; });
      var k = JSON.stringify(plages);
      if (!parCle[k]) { parCle[k] = { plages: plages, jours: [] }; groupes.push(parCle[k]); }
      parCle[k].jours.push(i);
    });
    if (groupes.length === 1 && !groupes[0].plages.length) return [];
    return groupes.map(function (g) { return majuscule(texteJours(g.jours)) + " : " + textePlages(g.plages); });
  }
  /* Jours particuliers encore à venir (ou tous, pour un marché sans semaine type). */
  function lignesExceptions(marche, isoAujourdhui) {
    var exceptions = marche.exceptions || {};
    var sansSemaine = resumeSemaine(marche).length === 0;
    return Object.keys(exceptions).sort().filter(function (iso) { return sansSemaine || iso >= isoAujourdhui; }).map(function (iso) {
      return majuscule(JOURS_FR[jourSemaine(iso)]) + " " + texteDate(iso) + " : " + textePlages(plagesDu(marche, iso));
    });
  }

  // ---------- données ----------
  function charger() {
    if (donnees) return Promise.resolve(donnees);
    if (chargement) return chargement;
    chargement = fetch(URL_DONNEES).then(function (r) {
      if (!r.ok) throw new Error("marches-noel.json : HTTP " + r.status);
      return r.json();
    }).then(function (d) {
      d.marches = (d.marches || []).filter(function (m) { return m && m.debut && m.fin && m.lieux && m.lieux.length; });
      donnees = d;
      return d;
    }).catch(function (e) { chargement = null; throw e; });
    return chargement;
  }

  function enSaison(maintenant) {
    if (!donnees || !donnees.marches.length) return false;
    var t = instant(maintenant).iso;
    var debut = donnees.marches.map(function (m) { return m.debut; }).sort()[0];
    var fin = donnees.marches.map(function (m) { return m.fin; }).sort().pop();
    return t >= ajouterJours(debut, -AVANCE_JOURS) && t <= fin;
  }
  function preference() {
    try {
      var p = JSON.parse(localStorage.getItem(CLE_PREF) || "null");
      return p && donnees && p.saison === donnees.saison ? p : null;   // un choix ne vaut que pour sa saison
    } catch (e) { return null; }
  }
  function visible() {
    var p = preference();
    return p ? !!p.visible : enSaison();
  }
  function definirVisible(v) {
    try { localStorage.setItem(CLE_PREF, JSON.stringify({ saison: donnees ? donnees.saison : null, visible: !!v })); } catch (e) { /* mode privé */ }
    appliquerReglages();
  }

  // ---------- carte ----------
  function geojson(d, maintenant) {
    var feats = [];
    d.marches.forEach(function (m, im) {
      var c = classe(etat(m, maintenant).code);
      m.lieux.forEach(function (l, il) {
        var props = { m: im, l: il, nom: l.nom, etat: c, icone: "marche-" + c, rang: im * 10 + il };
        var anneaux = (l.polygones || []).filter(function (a) { return a && a.length > 3; });
        if (anneaux.length) feats.push({ type: "Feature", properties: props, geometry: { type: "MultiPolygon", coordinates: anneaux.map(function (a) { return [a]; }) } });
        if (typeof l.lon === "number" && typeof l.lat === "number") feats.push({ type: "Feature", properties: props, geometry: { type: "Point", coordinates: [l.lon, l.lat] } });
      });
    });
    return { type: "FeatureCollection", features: feats };
  }
  function signatureEtats(d, maintenant) {
    return d.marches.map(function (m) { return classe(etat(m, maintenant).code); }).join(",");
  }

  /* Disque de la couleur de l'état, liseré blanc, sapin au centre. */
  function dessinerIcone(couleur) {
    var taille = 34, ratio = 2;
    var c = document.createElement("canvas");
    c.width = c.height = taille * ratio;
    var g = c.getContext("2d");
    g.scale(ratio, ratio);
    g.beginPath();
    g.arc(taille / 2, taille / 2, taille / 2 - 2, 0, Math.PI * 2);
    g.fillStyle = couleur;
    g.fill();
    g.lineWidth = 2.5;
    g.strokeStyle = "#ffffff";
    g.stroke();
    g.font = "18px 'Segoe UI Emoji', 'Apple Color Emoji', 'Noto Color Emoji', 'Noto Sans', sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = "#ffffff";
    g.fillText("🎄", taille / 2, taille / 2 + 1);
    return { data: g.getImageData(0, 0, taille * ratio, taille * ratio), ratio: ratio };
  }

  var COULEUR_ETAT = ["match", ["get", "etat"], "ouvert", COULEURS.ouvert, "bientot", COULEURS.bientot, COULEURS.ferme];

  function poserCouches(m) {
    Object.keys(COULEURS).forEach(function (cle) {
      if (m.hasImage("marche-" + cle)) return;
      var ic = dessinerIcone(COULEURS[cle]);
      m.addImage("marche-" + cle, ic.data, { pixelRatio: ic.ratio });
    });
    if (m.getSource("marches")) { appliquerReglages(); return; }
    var avant = m.getLayer("reperes-modules") ? "reperes-modules" : undefined;
    var texteClair = Carte.themeSombre() && !Carte.fondTopo();
    m.addSource("marches", { type: "geojson", data: donnees ? geojson(donnees) : { type: "FeatureCollection", features: [] } });
    m.addLayer({ id: "marches-surface", type: "fill", source: "marches", minzoom: 13, filter: ["!=", ["geometry-type"], "Point"],
                 layout: { visibility: "none" },
                 /* voile clair plutôt que vert : sur la carte topographique, le vert
                    désigne déjà les zones piétonnes et les parcs ; l'état se lit
                    sur le contour et sur la pastille au sapin */
                 paint: { "fill-color": ["match", ["get", "etat"], "ferme", "#9ca3af", "#ffffff"],
                          "fill-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0.6, 18, 0.42] } }, avant);
    m.addLayer({ id: "marches-bord-fond", type: "line", source: "marches", minzoom: 13, filter: ["!=", ["geometry-type"], "Point"],
                 layout: { visibility: "none", "line-join": "round" },
                 paint: { "line-color": "#ffffff", "line-width": 7, "line-opacity": 0.9 } }, avant);
    m.addLayer({ id: "marches-bord", type: "line", source: "marches", minzoom: 13, filter: ["!=", ["geometry-type"], "Point"],
                 layout: { visibility: "none", "line-join": "round" },
                 paint: { "line-color": COULEUR_ETAT, "line-width": 3.5 } }, avant);
    /* Seules étiquettes ajoutées à la carte : les quelques places des marchés,
       en gris neutre à halo, à partir du zoom 15,5. */
    m.addLayer({ id: "marches-icones", type: "symbol", source: "marches", minzoom: 9, filter: ["==", ["geometry-type"], "Point"],
                 layout: {
                   visibility: "none",
                   "icon-image": ["get", "icone"], "icon-size": ["interpolate", ["linear"], ["zoom"], 9, 0.7, 15, 1, 18, 1.15],
                   "icon-allow-overlap": ["step", ["zoom"], false, 15, true], "icon-padding": 2, "symbol-sort-key": ["get", "rang"],
                   "text-field": ["step", ["zoom"], "", 15.5, ["get", "nom"]], "text-font": ["Noto Sans Medium"], "text-size": 13.5,
                   "text-offset": [0, 1.35], "text-anchor": "top", "text-max-width": 9, "text-optional": true
                 },
                 paint: { "text-color": texteClair ? "#f3f4f6" : "#1f2937", "text-halo-color": texteClair ? "#111827" : "#ffffff", "text-halo-width": 1.8 } }, avant);
    charger().then(function (d) {
      var src = m.getSource("marches");
      if (src) src.setData(geojson(d));
      signature = signatureEtats(d);
      appliquerReglages();
    }).catch(function (e) { console.warn("marchés :", e.message); });
  }
  Carte.surStyle(poserCouches);

  function appliquerReglages() {
    var v = visible() ? "visible" : "none";
    ["marches-surface", "marches-bord-fond", "marches-bord", "marches-icones"].forEach(function (id) {
      if (carte.getLayer(id)) carte.setLayoutProperty(id, "visibility", v);
    });
    majChip();
  }

  ["marches-icones", "marches-surface"].forEach(function (couche) {
    carte.on("click", couche, function (ev) {
      if (!ev.features || !ev.features.length || ev.originalEvent._marche) return;
      ev.originalEvent._marche = true;       // l'icône et la surface se recouvrent : une seule fiche
      ev.originalEvent.cancelBubble = true;
      var p = ev.features[0].properties;
      Carte.marquer();
      ouvrirFicheLieu(p.m, p.l);
    });
    carte.on("mouseenter", couche, function () { carte.getCanvas().style.cursor = "pointer"; });
    carte.on("mouseleave", couche, function () { carte.getCanvas().style.cursor = ""; });
  });

  function cadrer(marche) {
    var lons = marche.lieux.map(function (l) { return l.lon; }), lats = marche.lieux.map(function (l) { return l.lat; });
    var etroit = window.innerWidth <= 640;
    carte.fitBounds([[Math.min.apply(null, lons), Math.min.apply(null, lats)], [Math.max.apply(null, lons), Math.max.apply(null, lats)]],
      { padding: { top: 130, left: 50, right: etroit ? 50 : 470, bottom: etroit ? Math.round(window.innerHeight * 0.55) : 60 }, maxZoom: 17.5, duration: 900 });
  }

  // ---------- éléments de fiche ----------
  function lien(url, texte) {
    var a = document.createElement("a");
    if (/^https:\/\//.test(url)) { a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer"; }
    a.textContent = texte;
    return a;
  }
  function hote(url) { return String(url).replace(/^https?:\/\/(www\.)?/, "").replace(/\/.*$/, ""); }

  /* Pastille d'état tenue à jour tant qu'elle est à l'écran. */
  function blocEtat(marche) {
    var el = Panneau.element;
    var bloc = el("div", "etiquettes");
    var pastille = el("span", "badge-marche");
    var detail = el("span", "detail-etat");
    bloc.appendChild(pastille);
    bloc.appendChild(detail);
    var suivi = { pastille: pastille, detail: detail, marche: marche };
    peindreBadge(suivi);
    badgesVivants.push(suivi);
    return bloc;
  }
  function peindreBadge(b, maintenant) {
    var e = etat(b.marche, maintenant);
    b.pastille.className = "badge-marche " + classe(e.code);
    b.pastille.textContent = e.libelle;
    b.detail.textContent = e.detail;
  }

  function blocHoraires(marche, corps) {
    var el = Panneau.element;
    var aujourdhui = instant().iso;
    corps.appendChild(el("p", "", "Du " + texteDate(marche.debut) + " au " + texteDate(marche.fin, true)));
    if (aujourdhui >= marche.debut && aujourdhui <= marche.fin) {
      corps.appendChild(el("p", "marche-aujourdhui", "Aujourd'hui (" + JOURS_FR[jourSemaine(aujourdhui)] + ") : " + textePlages(plagesDu(marche, aujourdhui))));
    }
    var lignes = resumeSemaine(marche).concat(lignesExceptions(marche, aujourdhui));
    if (lignes.length) {
      var ul = el("ul", "horaires-resume");
      lignes.forEach(function (l) { ul.appendChild(el("li", "", l)); });
      corps.appendChild(ul);
    }
    if (marche.restauration) corps.appendChild(el("p", "note", marche.restauration));
    if (marche.entree) corps.appendChild(el("p", "note", marche.entree + "."));
  }

  function blocSources(marche, corps) {
    var el = Panneau.element;
    var p = el("p", "note", "Source : ");
    p.appendChild(lien(marche.source, hote(marche.source)));
    (marche.sources_complementaires || []).forEach(function (u, i) {
      p.appendChild(document.createTextNode(", "));
      p.appendChild(lien(u, i === 0 ? "programme" : "plan"));
    });
    p.appendChild(document.createTextNode(" (" + (marche.organisateur || "organisateur") + "). Vérifié le " + texteDate(marche.verifie, true) +
      " : les horaires peuvent changer (météo, affluence)."));
    corps.appendChild(p);
  }

  function distanceVers(l) {
    var p = window.Navigation && Navigation.position();
    return p ? Navigation.distanceTexte(Navigation.distance(p.lon, p.lat, l.lon, l.lat)) : "";
  }
  function yAller(l) {
    if (window.Itineraires) Itineraires.vers({ lon: l.lon, lat: l.lat, nom: l.nom });
    else if (window.Navigation) Navigation.cibler({ lon: l.lon, lat: l.lat, nom: l.nom });
  }

  // ---------- fiches ----------
  function ouvrirFicheLieu(im, il) {
    charger().then(function (d) {
      var m = d.marches[im], l = m && m.lieux[il];
      if (!l) return;
      var el = Panneau.element;
      badgesVivants = [];
      var corps = Panneau.ouvrir(l.nom, m.nom + (l.traduction ? " · " + l.traduction : ""), "marche", { langue: "de" });
      corps.appendChild(blocEtat(m));
      if (l.description) corps.appendChild(el("p", "description-site", l.description));
      var actions = el("div", "actions");
      actions.appendChild(Panneau.bouton("Y aller" + (distanceVers(l) ? " · " + distanceVers(l) : ""), function () { yAller(l); }, "primaire"));
      actions.appendChild(Panneau.bouton(m.lieux.length > 1 ? "Les " + m.lieux.length + " lieux du marché" : "Détails du marché", function () { ouvrirFicheMarche(im, true); }));
      if (window.Lieux) actions.appendChild(Panneau.bouton("Ajouter à mes lieux", function () { Lieux.nouveau({ lon: l.lon, lat: l.lat, nom: l.nom, adresse: m.commune || "" }); }));
      corps.appendChild(actions);
      corps.appendChild(el("h3", "", "Horaires"));
      blocHoraires(m, corps);
      blocSources(m, corps);
    });
  }

  function ouvrirFicheMarche(im, sansCadrage) {
    charger().then(function (d) {
      var m = d.marches[im];
      if (!m) return;
      var el = Panneau.element;
      var aujourdhui = instant().iso;
      badgesVivants = [];
      var corps = Panneau.ouvrir(m.nom, (m.traduction ? m.traduction + " · " : "") + (m.commune || ""), "marche", { langue: "de" });
      corps.appendChild(blocEtat(m));
      blocHoraires(m, corps);
      if (m.description) corps.appendChild(el("p", "description-site", m.description));

      corps.appendChild(el("h3", "", m.lieux.length > 1 ? "Les " + m.lieux.length + " lieux" : "Le lieu"));
      var ul = el("ul", "liste liste-marches");
      m.lieux.forEach(function (l, il) {
        var li = document.createElement("li");
        li.tabIndex = 0;
        li.setAttribute("role", "button");
        var texte = el("div", "texte");
        texte.appendChild(el("div", "", l.nom));
        texte.appendChild(el("small", "", [l.traduction, distanceVers(l)].filter(Boolean).join(" · ")));
        li.appendChild(texte);
        function ouvrir() { Carte.allerA(l.lon, l.lat, 17.5); ouvrirFicheLieu(im, il); }
        li.addEventListener("click", ouvrir);
        li.addEventListener("keydown", function (ev) { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); ouvrir(); } });
        ul.appendChild(li);
      });
      corps.appendChild(ul);
      if (m.lieux.length > 1 && window.Routage && window.Itineraires && Itineraires.tour) {
        var actionsTour = el("div", "actions");
        actionsTour.appendChild(Panneau.bouton("Tour des " + m.lieux.length + " lieux à pied", function () {
          Panneau.message("Calcul du tour…");
          Itineraires.tour(m.lieux.map(function (l) { return { lon: l.lon, lat: l.lat, nom: l.nom }; }), "Tour · " + m.nom)
            .then(function (it) { Panneau.message("Tour prêt : " + it.ordre.map(function (o) { return o.nom; }).join(" → "), 5000); })
            .catch(function (e) { Panneau.message("Tour impossible : " + e.message, 5000); });
        }, "primaire"));
        corps.appendChild(actionsTour);
        corps.appendChild(el("p", "note", "Ordre de visite le plus court, calculé sur l'appareil ; part de votre position si elle est connue."));
      }

      var aVenir = (m.rendez_vous || []).filter(function (r) { return r.date >= aujourdhui; });
      if (aVenir.length) {
        corps.appendChild(el("h3", "", "Rendez-vous"));
        var liste = el("ul", "horaires-resume");
        aVenir.forEach(function (r) {
          var quand = majuscule(JOURS_FR[jourSemaine(r.date)]) + " " + texteDate(r.date) +
            (r.heure ? ", " + texteHeure(minutes(r.heure)) + (r.fin ? " – " + texteHeure(minutes(r.fin)) : "") : "");
          liste.appendChild(el("li", "", quand + " : " + r.titre + (r.lieu ? " (" + r.lieu + ")" : "")));
        });
        corps.appendChild(liste);
      }
      (m.notes || []).forEach(function (n) { corps.appendChild(el("p", "note", n)); });
      blocSources(m, corps);
      if (!sansCadrage) cadrer(m);
    });
  }

  /* Vue d'ensemble : tous les marchés de la saison. */
  function ouvrirPanneau() {
    charger().then(function (d) {
      var el = Panneau.element;
      badgesVivants = [];
      var corps = Panneau.ouvrir(d.titre || "Marchés de Noël", "Soest et environs · horaires calculés sur l'appareil", "marches");
      d.marches.forEach(function (m, im) {
        var bloc = el("div", "paquet bloc-marche");
        var titre = el("div", "titre");
        titre.appendChild(el("span", "", m.nom));
        titre.appendChild(el("span", "note", m.commune || ""));
        bloc.appendChild(titre);
        bloc.appendChild(blocEtat(m));
        bloc.appendChild(el("p", "note", "Du " + texteDate(m.debut) + " au " + texteDate(m.fin, true) + " · " +
          m.lieux.map(function (l) { return l.nom; }).join(", ")));
        var actions = el("div", "actions");
        actions.appendChild(Panneau.bouton("Horaires et lieux", function () { ouvrirFicheMarche(im); }, "primaire"));
        actions.appendChild(Panneau.bouton("Y aller", function () { yAller(m.lieux[0]); }));
        bloc.appendChild(actions);
        corps.appendChild(bloc);
      });
      corps.appendChild(Panneau.interrupteur("Afficher les marchés sur la carte", visible(), definirVisible,
        "Contour des places et pastille au sapin selon l'état : vert ouvert, orange fermeture dans moins de " + SEUIL_FERMETURE + " minutes, gris fermé."));
      corps.appendChild(el("p", "note", "Seuls figurent les marchés dont les dates et les horaires ont été relevés sur le site de leur organisateur (vérification du " +
        texteDate(d.verifie, true) + "). " + (d.contours || "")));
    }).catch(function () { Panneau.message("Données des marchés indisponibles"); });
  }

  // ---------- mise en avant ----------
  function majChip() {
    if (!chip || !donnees) return;
    var saison = enSaison();
    chip.hidden = !saison;
    if (!saison) return;
    var e = etat(donnees.marches[0]);
    chip.className = "bouton-barre barre-marches " + classe(e.code);
    chip.setAttribute("aria-label", (donnees.titre || "Marchés de Noël") + " : " + donnees.marches[0].nom + ", " + e.libelle.toLowerCase() + (e.detail ? ", " + e.detail : ""));
    chip.querySelector(".chip-etat").textContent = e.code === "ouvert" ? "ouvert" : e.code === "bientot" ? e.libelle.toLowerCase() : e.code === "avant" ? "bientôt" : "fermé";
  }

  /* « ouvert, ferme à 20 h » : état du premier marché, pour le menu Plus. */
  function resumeEtat() {
    if (!donnees || !donnees.marches.length) return "";
    var e = etat(donnees.marches[0]);
    return e.libelle.toLowerCase() + (e.detail ? ", " + e.detail : "");
  }

  function rafraichir() {
    if (!donnees) return;
    badgesVivants = badgesVivants.filter(function (b) { return b.pastille.isConnected; });
    badgesVivants.forEach(function (b) { peindreBadge(b); });
    majChip();
    var s = signatureEtats(donnees);
    if (s !== signature) {
      signature = s;
      var src = carte.getSource("marches");
      if (src) src.setData(geojson(donnees));
    }
  }
  setInterval(rafraichir, 30000);
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") rafraichir(); });

  if (chip) chip.addEventListener("click", ouvrirPanneau);
  charger().then(function (d) {
    appliquerReglages();
    if (enSaison() && visible()) {
      try {
        if (localStorage.getItem(CLE_ANNONCE) !== String(d.saison)) {
          localStorage.setItem(CLE_ANNONCE, String(d.saison));
          Panneau.message((d.titre || "Marchés de Noël") + " : bouton « Marchés », en bas, pour les horaires et les places", 6000);
        }
      } catch (e) { /* mode privé */ }
    }
  }).catch(function (e) { console.warn("marchés :", e.message); });

  // ---------- recherche ----------
  function normaliser(s) { return Recherche.normaliser(String(s || "").replace(/ß/g, "ss")); }
  Recherche.enregistrer({
    nom: "marches", priorite: 16,
    chercher: function (q) {
      var n = normaliser(q);
      if (n.length < 3 || Recherche.analyserCoordonnees(q)) return Promise.resolve([]);
      return charger().then(function (d) {
        var general = MOTS_GENERAUX.some(function (mot) { return mot.indexOf(n) === 0 || n.indexOf(mot) !== -1; });
        var score = enSaison() ? 5 : 21;
        var resultats = [];
        d.marches.forEach(function (m, im) {
          var e = etat(m);
          var detailEtat = e.libelle.toLowerCase() + (e.detail ? ", " + e.detail : "");
          if (general || normaliser(m.nom).indexOf(n) !== -1 || normaliser(m.traduction).indexOf(n) !== -1) {
            resultats.push({ libelle: m.nom, detail: (m.commune || "") + " · " + detailEtat, type: "marché", lon: m.lieux[0].lon, lat: m.lieux[0].lat, score: score + im,
                             action: function () { ouvrirFicheMarche(im); } });
          }
          m.lieux.forEach(function (l, il) {
            if (normaliser(l.nom).indexOf(n) === -1) return;
            resultats.push({ libelle: l.nom, detail: m.nom + " · " + detailEtat, type: "marché", lon: l.lon, lat: l.lat, score: score + 3 + im,
                             action: function () { Carte.allerA(l.lon, l.lat, 17.5); ouvrirFicheLieu(im, il); } });
          });
        });
        return resultats.slice(0, 5);
      }).catch(function () { return []; });
    }
  });

  return {
    charger: charger, etat: etat, resumeEtat: resumeEtat, affluence: affluence, plagesDu: plagesDu, resumeSemaine: resumeSemaine, enSaison: enSaison,
    visible: visible, definirVisible: definirVisible, appliquerReglages: appliquerReglages,
    ouvrirPanneau: ouvrirPanneau, ouvrirFicheMarche: ouvrirFicheMarche, ouvrirFicheLieu: ouvrirFicheLieu
  };
})();
