"use strict";
/* Itinéraires : à pied, calcul sur l'appareil sans réseau (routage.js, graphe
 * OpenStreetMap précaché) avec ses options — plus court ou plus agréable, sans
 * escaliers, sans pavés, rues éclairées, places du marché contournées à
 * l'affluence ; en voiture et à vélo, calcul en ligne (Valhalla public de
 * FOSSGIS, repli OSRM pour la voiture). Affichage, suivi guidé pas à pas avec
 * recalcul quand on s'écarte, et mémorisation sur l'appareil. Les points de départ et d'arrivée viennent de
 * la position, d'un lieu enregistré, d'une adresse, ou d'un clic sur la carte. */
var Itineraires = (function () {
  var carte = Carte.instance();
  var VALHALLA = "https://valhalla1.openstreetmap.de/route";
  var OSRM = "https://router.project-osrm.org/route/v1/driving/";
  var MODES = [["pedestrian", "À pied", "🚶"], ["bicycle", "Vélo", "🚲"], ["auto", "Voiture", "🚗"]];
  var CLE_OPTIONS = "soest.optionsPieton";
  var OPTIONS_DEFAUT = { profil: "court", sansEscaliers: false, eviterPaves: false, eviterMarches: true, eclaire: false };
  var optionsPieton = (function () {
    try { return Object.assign({}, OPTIONS_DEFAUT, JSON.parse(localStorage.getItem(CLE_OPTIONS) || "{}")); }
    catch (e) { return Object.assign({}, OPTIONS_DEFAUT); }
  })();
  function definirOption(nom, valeur) {
    optionsPieton[nom] = valeur;
    try { localStorage.setItem(CLE_OPTIONS, JSON.stringify(optionsPieton)); } catch (e) { /* mode privé */ }
  }
  var BASE = "soest-itineraires", STORE = "itineraires";
  var baseOuverte = null;
  var depart = null, arrivee = null;      // { lon, lat, nom }
  var mode = localStorage.getItem("soest.modeItineraire") || "pedestrian";   // l'application sert d'abord à marcher
  var dernierRecalcul = 0;
  var courant = null;                     // itinéraire affiché
  var suivi = null;                       // { itineraire, prochaineEtape }
  var choixEnCours = null;                // "depart" | "arrivee" quand on attend un clic carte
  var controleur = null;

  // ---------- IndexedDB ----------
  function ouvrirBase() {
    if (baseOuverte) return baseOuverte;
    baseOuverte = new Promise(function (resolve, reject) {
      var req = indexedDB.open(BASE, 1);
      req.onupgradeneeded = function () { req.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true }); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
    return baseOuverte;
  }
  function magasin(m) { return ouvrirBase().then(function (db) { return db.transaction(STORE, m).objectStore(STORE); }); }
  function attendre(req) { return new Promise(function (res, rej) { req.onsuccess = function () { res(req.result); }; req.onerror = function () { rej(req.error); }; }); }
  function tous() { return magasin("readonly").then(function (m) { return attendre(m.getAll()); }); }

  // ---------- géométrie ----------
  function decoderPolyligne(s, precision) {
    var facteur = Math.pow(10, precision || 6), pts = [], i = 0, lat = 0, lon = 0;
    while (i < s.length) {
      var b, shift = 0, result = 0;
      do { b = s.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      lat += (result & 1) ? ~(result >> 1) : (result >> 1);
      shift = 0; result = 0;
      do { b = s.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      lon += (result & 1) ? ~(result >> 1) : (result >> 1);
      pts.push([lon / facteur, lat / facteur]);
    }
    return pts;
  }
  function longueur(pts) {
    var d = 0;
    for (var i = 1; i < pts.length; i++) d += Navigation.distance(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
    return d;
  }

  // ---------- calcul ----------
  /* Options du calcul piéton à cet instant : les places des marchés ne sont
     des zones à contourner que si l'option est cochée ET qu'un marché est
     estimé à l'affluence (Marches.affluence). */
  function optionsCalcul(sansZones) {
    var o = { profil: optionsPieton.profil, sansEscaliers: optionsPieton.sansEscaliers, eviterPaves: optionsPieton.eviterPaves, eclaire: optionsPieton.eclaire };
    var aff = !sansZones && optionsPieton.eviterMarches && window.Marches && Marches.affluence ? Marches.affluence() : null;
    if (aff && aff.zones.length) { o.zones = aff.zones; o.marches = aff.noms; }
    return o;
  }

  /* À pied, sur l'appareil. Sans escalier possible → on le dit et on propose
     le trajet avec escaliers plutôt que rien. */
  function horsLigne(de, vers) {
    var o = optionsCalcul();
    return Routage.itineraire(de, vers, o).catch(function (e) {
      if (e.code !== "aucun" || !o.sansEscaliers) throw e;
      return Routage.itineraire(de, vers, Object.assign({}, o, { sansEscaliers: false })).then(function (it) {
        it.avertissement = "Aucun trajet sans escalier entre ces deux points : celui-ci en comporte " + it.mesures.escaliers + ".";
        return it;
      });
    }).then(function (it) {
      it.options = { profil: o.profil, sansEscaliers: o.sansEscaliers, eviterPaves: o.eviterPaves, eclaire: o.eclaire };
      it.marchesEvites = o.marches || null;
      it.vers = { lon: vers.lon, lat: vers.lat, nom: vers.nom };
      return it;
    });
  }

  function calculer() {
    if (!depart || !arrivee) return Promise.reject(new Error("départ et arrivée nécessaires"));
    if (mode === "pedestrian" && window.Routage) {
      return horsLigne(depart, arrivee).catch(function (e) {
        // hors de la zone du graphe (ou graphe illisible) : le serveur en ligne, s'il y a du réseau
        if (!navigator.onLine) throw new Error(e.message + (e.code === "hors-zone" ? " (hors de la zone couverte sans réseau)" : ""));
        return enLigne();
      });
    }
    return enLigne();
  }

  function enLigne() {
    if (!navigator.onLine) return Promise.reject(new Error("pas de réseau : seuls les itinéraires à pied et les itinéraires enregistrés sont disponibles"));
    if (controleur) controleur.abort();
    controleur = new AbortController();
    var signal = controleur.signal;
    return viaValhalla(signal).catch(function (e) {
      if (e.name === "AbortError") throw e;
      if (mode !== "auto") throw e;
      return viaOsrm(signal);
    });
  }

  function viaValhalla(signal) {
    var corps = {
      locations: [{ lat: depart.lat, lon: depart.lon }, { lat: arrivee.lat, lon: arrivee.lon }],
      costing: mode, directions_options: { units: "kilometers", language: "fr-FR" }, id: "soest"
    };
    return fetch(VALHALLA, { method: "POST", body: JSON.stringify(corps), headers: { "Content-Type": "application/json" }, signal: signal })
      .then(function (r) { if (!r.ok) throw new Error("Valhalla HTTP " + r.status); return r.json(); })
      .then(function (j) {
        var leg = j.trip && j.trip.legs && j.trip.legs[0];
        if (!leg) throw new Error("réponse Valhalla sans tronçon");
        var pts = decoderPolyligne(leg.shape, 6);
        var etapes = (leg.maneuvers || []).map(function (m) {
          var p = pts[Math.min(m.begin_shape_index || 0, pts.length - 1)];
          return { instruction: m.instruction || "", distance: Math.round((m.length || 0) * 1000), duree: Math.round(m.time || 0),
                   lon: p[0], lat: p[1], type: m.type, rue: (m.street_names || [])[0] || "" };
        });
        return { mode: mode, distance: Math.round(leg.summary.length * 1000), duree: Math.round(leg.summary.time), geometrie: pts, etapes: etapes, moteur: "Valhalla" };
      });
  }

  function viaOsrm(signal) {
    var url = OSRM + depart.lon + "," + depart.lat + ";" + arrivee.lon + "," + arrivee.lat + "?overview=full&geometries=polyline&steps=true";
    return fetch(url, { signal: signal }).then(function (r) { if (!r.ok) throw new Error("OSRM HTTP " + r.status); return r.json(); })
      .then(function (j) {
        var route = j.routes && j.routes[0];
        if (!route) throw new Error("aucun itinéraire");
        var pts = decoderPolyligne(route.geometry, 5);
        var etapes = [];
        (route.legs || []).forEach(function (leg) {
          (leg.steps || []).forEach(function (s) {
            etapes.push({ instruction: phraseOsrm(s), distance: Math.round(s.distance), duree: Math.round(s.duration),
                          lon: s.maneuver.location[0], lat: s.maneuver.location[1], type: s.maneuver.type, rue: s.name || "" });
          });
        });
        return { mode: "auto", distance: Math.round(route.distance), duree: Math.round(route.duration), geometrie: pts, etapes: etapes, moteur: "OSRM" };
      });
  }
  function phraseOsrm(s) {
    var m = s.maneuver, rue = s.name ? " sur " + s.name : "";
    var dir = { left: "à gauche", right: "à droite", "slight left": "légèrement à gauche", "slight right": "légèrement à droite",
                "sharp left": "franchement à gauche", "sharp right": "franchement à droite", straight: "tout droit", uturn: "demi-tour" }[m.modifier] || "";
    switch (m.type) {
      case "depart": return "Départ" + rue;
      case "arrive": return "Arrivée";
      case "roundabout": case "rotary": return "Au rond-point, prendre la sortie " + (m.exit || "") + rue;
      case "merge": return "S'insérer" + rue;
      case "on ramp": return "Prendre la bretelle" + rue;
      case "off ramp": return "Prendre la sortie" + rue;
      case "fork": return "À l'embranchement, rester " + dir + rue;
      case "end of road": return "Au bout de la route, tourner " + dir + rue;
      case "continue": return "Continuer " + dir + rue;
      default: return "Tourner " + dir + rue;
    }
  }

  // ---------- couches ----------
  function poserCouches(m) {
    if (m.getSource("itineraire")) return;
    m.addSource("itineraire", { type: "geojson", data: geojsonItineraire() });
    var avant = m.getLayer("lieux-halo") ? "lieux-halo" : undefined;
    m.addLayer({ id: "itineraire-bord", type: "line", source: "itineraire", filter: ["==", "$type", "LineString"],
                 layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#ffffff", "line-width": 9, "line-opacity": 0.9 } }, avant);
    m.addLayer({ id: "itineraire-ligne", type: "line", source: "itineraire", filter: ["==", "$type", "LineString"],
                 layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#2563eb", "line-width": 5.5 } }, avant);
    m.addLayer({ id: "itineraire-etapes", type: "circle", source: "itineraire", filter: ["==", "$type", "Point"], minzoom: 12,
                 paint: { "circle-radius": ["case", ["get", "extremite"], 8, 4], "circle-color": ["case", ["get", "extremite"], "#2563eb", "#ffffff"],
                          "circle-stroke-color": ["case", ["get", "extremite"], "#ffffff", "#2563eb"], "circle-stroke-width": 2 } }, avant);
  }
  Carte.surStyle(poserCouches);
  function geojsonItineraire() {
    var feats = [];
    if (courant) {
      feats.push({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: courant.geometrie } });
      courant.etapes.forEach(function (e, i) {
        feats.push({ type: "Feature", properties: { extremite: i === 0 || i === courant.etapes.length - 1, i: i }, geometry: { type: "Point", coordinates: [e.lon, e.lat] } });
      });
    }
    return { type: "FeatureCollection", features: feats };
  }
  function redessiner() { var s = carte.getSource("itineraire"); if (s) s.setData(geojsonItineraire()); }
  function afficher(it, cadrer) {
    courant = it;
    redessiner();
    if (cadrer && it) {
      var lons = it.geometrie.map(function (p) { return p[0]; }), lats = it.geometrie.map(function (p) { return p[1]; });
      carte.fitBounds([[Math.min.apply(null, lons), Math.min.apply(null, lats)], [Math.max.apply(null, lons), Math.max.apply(null, lats)]],
                      { padding: { top: 90, bottom: 90, left: 40, right: window.innerWidth > 640 ? 460 : 40 }, duration: 900, maxZoom: 16 });
    }
  }
  function effacer() { courant = null; arreterSuivi(); redessiner(); }

  // ---------- suivi guidé ----------
  var hud = document.getElementById("hud"), hudFleche = document.getElementById("hud-fleche"), hudDistance = document.getElementById("hud-distance"),
      hudNom = document.getElementById("hud-nom"), hudDetail = document.getElementById("hud-detail");
  function suivre(it) {
    Navigation.cibler(null);
    afficher(it, false);
    suivi = { itineraire: it, prochaine: 1, index: 0 };
    Panneau.fermer();
    // carte tournée dans le sens de la marche, sauf réglage contraire ; écran allumé tant qu'on est guidé
    if (Navigation.mode() === "inactif" || Navigation.mode() === "actif") Navigation.definirMode(Carte.reglage("rotationMarche") !== false ? "cap" : "centre");
    Navigation.garderEcran(true);
    hud.hidden = false;
    hudFleche.style.transform = "";
    majHud();
  }
  function arreterSuivi() {
    if (!suivi) return;
    suivi = null;
    hud.hidden = true;
    Navigation.garderEcran(false);
    if (Navigation.mode() === "cap") Navigation.definirMode("centre");
  }
  document.getElementById("hud-stop").addEventListener("click", arreterSuivi);

  /* Point du tracé le plus proche de la position : segment, écart et distance
     restante. On cherche d'abord autour du dernier segment connu (`depuis`),
     pour ne pas sauter d'un passage à l'autre quand un tour repasse au même
     endroit ; à plus de 50 m, on reprend sur tout le tracé. */
  function projeter(p, it, depuis) {
    var gm = it.geometrie, kx = 111320 * Math.cos(p.lat * Math.PI / 180), ky = 111320;
    if (gm.length < 2) return { index: 0, ecart: gm.length ? Navigation.distance(p.lon, p.lat, gm[0][0], gm[0][1]) : 0, restant: 0 };
    if (!it._cumul) {
      it._cumul = [0];
      for (var c = 1; c < gm.length; c++) it._cumul.push(it._cumul[c - 1] + Navigation.distance(gm[c - 1][0], gm[c - 1][1], gm[c][0], gm[c][1]));
    }
    function balayer(i0, i1) {
      var m = { index: 0, t: 0, ecart: Infinity };
      for (var i = Math.max(1, i0); i <= Math.min(gm.length - 1, i1); i++) {
        var ax = (gm[i - 1][0] - p.lon) * kx, ay = (gm[i - 1][1] - p.lat) * ky, dx = (gm[i][0] - gm[i - 1][0]) * kx, dy = (gm[i][1] - gm[i - 1][1]) * ky;
        var l2 = dx * dx + dy * dy, t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
        var d = Math.hypot(ax + t * dx, ay + t * dy);
        if (d < m.ecart) m = { index: i - 1, t: t, ecart: d };
      }
      return m;
    }
    var r = depuis === undefined ? null : balayer(depuis - 3, depuis + 60);
    if (!r || r.ecart > 50) r = balayer(1, gm.length - 1);
    var total = it._cumul[gm.length - 1];
    var parcouru = it._cumul[r.index] + r.t * (it._cumul[r.index + 1] - it._cumul[r.index]);
    return { index: r.index, ecart: r.ecart, restant: total - parcouru + r.ecart };
  }
  function majHud() {
    if (!suivi) return;
    var it = suivi.itineraire, p = Navigation.position();
    hudNom.textContent = (arrivee && arrivee.nom) || it.nomArrivee || "Destination";
    if (!p) { hudDistance.textContent = Navigation.distanceTexte(it.distance); hudDetail.textContent = "en attente de la position"; return; }
    var proj = projeter(p, it, suivi.index);
    suivi.index = proj.index;
    // prochaine étape : première manœuvre située après la position projetée
    var prochaine = null, dProchaine = 0;
    for (var i = 1; i < it.etapes.length; i++) {
      var e = it.etapes[i];
      var idx = indexEtape(it, e);
      if (idx > proj.index || (idx === proj.index && Navigation.distance(p.lon, p.lat, e.lon, e.lat) > 15)) {
        prochaine = e;
        dProchaine = Navigation.distance(p.lon, p.lat, e.lon, e.lat);
        break;
      }
    }
    var surAppareil = it.moteur === "hors ligne" && !it.tour && it.vers && window.Routage;
    if (proj.ecart > (surAppareil ? 45 : 120)) {
      // à pied et sur l'appareil : on recalcule de soi-même (au plus toutes les 8 s, position fiable seulement)
      if (surAppareil && Date.now() - dernierRecalcul > 8000 && (p.precision || 0) < 40) {
        dernierRecalcul = Date.now();
        horsLigne({ lon: p.lon, lat: p.lat, nom: "Ma position" }, it.vers).then(function (nouveau) {
          if (!suivi || suivi.itineraire !== it) return;
          nouveau.nomDepart = "Ma position"; nouveau.nomArrivee = it.nomArrivee;
          suivi = { itineraire: nouveau, prochaine: 1, index: 0 };
          afficher(nouveau, false);
          Panneau.message("Itinéraire recalculé");
          majHud();
        }).catch(function () { /* hors réseau piéton : le message ci-dessous reste */ });
      }
      hudDistance.textContent = Navigation.distanceTexte(proj.ecart);
      hudDetail.textContent = "hors itinéraire : " + (surAppareil ? "recalcul…" : "rejoignez le tracé" + (navigator.onLine ? " (recalcul : bouton Itinéraire)" : ""));
      var az = Navigation.azimut(p.lon, p.lat, it.geometrie[proj.index][0], it.geometrie[proj.index][1]);
      var cap = Navigation.capCourant();
      hudFleche.style.transform = "rotate(" + (cap !== null ? az - cap : az - carte.getBearing()) + "deg)";
      return;
    }
    if (prochaine) {
      hudDistance.textContent = Navigation.distanceTexte(dProchaine);
      hudNom.textContent = prochaine.instruction;
      hudDetail.textContent = "reste " + Navigation.distanceTexte(proj.restant) + (p.vitesse > 0.5 ? " · ≈ " + Navigation.dureeTexte(proj.restant / Math.max(p.vitesse, 0.5)) : " · ≈ " + Navigation.dureeTexte(it.duree * proj.restant / Math.max(it.distance, 1)));
      var az2 = Navigation.azimut(p.lon, p.lat, prochaine.lon, prochaine.lat);
      var cap2 = Navigation.capCourant();
      hudFleche.style.transform = "rotate(" + (cap2 !== null ? az2 - cap2 : az2 - carte.getBearing()) + "deg)";
    } else {
      hudDistance.textContent = Navigation.distanceTexte(proj.restant);
      hudDetail.textContent = proj.restant < 30 ? "Vous êtes arrivé" : "vers l'arrivée";
    }
  }
  function indexEtape(it, e) {
    if (e._idx !== undefined) return e._idx;
    var g = it.geometrie, meilleur = 0, dmin = Infinity;
    for (var i = 0; i < g.length; i++) { var d = Math.abs(g[i][0] - e.lon) + Math.abs(g[i][1] - e.lat); if (d < dmin) { dmin = d; meilleur = i; } }
    e._idx = meilleur;
    return meilleur;
  }
  Navigation.surPosition(function () { if (suivi) majHud(); });
  carte.on("rotate", function () { if (suivi && Navigation.capCourant() === null) majHud(); });

  // ---------- choix d'un point sur la carte ----------
  carte.on("click", function (ev) {
    if (!choixEnCours) return;
    var quoi = choixEnCours;
    choixEnCours = null;
    carte.getCanvas().style.cursor = "";
    var point = { lon: ev.lngLat.lng, lat: ev.lngLat.lat, nom: Recherche.formaterCoordonnees(ev.lngLat.lat, ev.lngLat.lng) };
    if (window.Adresses) {
      Adresses.inverse(point.lon, point.lat, 80).then(function (r) { if (r) point.nom = r.libelle; definirPoint(quoi, point); ouvrirPanneau(); });
    } else { definirPoint(quoi, point); ouvrirPanneau(); }
  });
  function definirPoint(quoi, point) { if (quoi === "depart") depart = point; else arrivee = point; }

  // ---------- panneau ----------
  function ouvrirPanneau() {
    if (!depart) {            // on part d'ordinaire de là où l'on est
      var ici = Navigation.position();
      if (ici) depart = { lon: ici.lon, lat: ici.lat, nom: "Ma position" };
    }
    var corps = Panneau.ouvrir("Itinéraire", "", "itineraire");
    var el = Panneau.element;

    function ligneDe(quoi, libelle) {
      var point = quoi === "depart" ? depart : arrivee;
      var bloc = el("div", "champ");
      bloc.appendChild(el("span", "", libelle));
      var champ = document.createElement("input");
      champ.type = "search"; champ.autocomplete = "off"; champ.placeholder = "Adresse, lieu, coordonnées…";
      champ.value = point ? point.nom : "";
      bloc.appendChild(champ);
      var suggestions = el("ul", "liste suggestions");
      suggestions.hidden = true;
      bloc.appendChild(suggestions);
      var minuterie = null;
      champ.addEventListener("input", function () {
        clearTimeout(minuterie);
        minuterie = setTimeout(function () {
          var q = champ.value.trim();
          if (q.length < 2) { suggestions.hidden = true; return; }
          Recherche.chercher(q, 6).then(function (res) {
            suggestions.textContent = "";
            res.forEach(function (r) {
              var li = el("li", "");
              var t = el("div", "texte"); t.appendChild(el("div", "", r.libelle)); if (r.detail) t.appendChild(el("small", "", r.detail));
              li.appendChild(t);
              li.addEventListener("mousedown", function (ev) { ev.preventDefault(); definirPoint(quoi, { lon: r.lon, lat: r.lat, nom: r.libelle }); champ.value = r.libelle; suggestions.hidden = true; });
              suggestions.appendChild(li);
            });
            suggestions.hidden = res.length === 0;
          });
        }, 150);
      });
      champ.addEventListener("blur", function () { setTimeout(function () { suggestions.hidden = true; }, 150); });
      var actions = el("div", "actions");
      actions.appendChild(Panneau.bouton("Ma position", function () {
        Navigation.positionActuelle().then(function (p) { definirPoint(quoi, { lon: p.lon, lat: p.lat, nom: "Ma position" }); champ.value = "Ma position"; })
          .catch(function (e) { Panneau.message("Position indisponible : " + e.message); });
      }, "secondaire"));
      actions.appendChild(Panneau.bouton("Sur la carte", function () {
        choixEnCours = quoi; Panneau.fermer(); carte.getCanvas().style.cursor = "crosshair";
        Panneau.message("Touchez la carte pour choisir " + (quoi === "depart" ? "le départ" : "l'arrivée"), 5000);
      }, "secondaire"));
      if (window.Lieux) {
        actions.appendChild(Panneau.bouton("Un de mes lieux", function () {
          Lieux.tous().then(function (liste) {
            suggestions.textContent = "";
            liste.forEach(function (l) {
              var li = el("li", "");
              var t = el("div", "texte"); t.appendChild(el("div", "", l.nom)); if (l.adresse) t.appendChild(el("small", "", l.adresse));
              li.appendChild(t);
              li.addEventListener("mousedown", function (ev) { ev.preventDefault(); definirPoint(quoi, { lon: l.lon, lat: l.lat, nom: l.nom }); champ.value = l.nom; suggestions.hidden = true; });
              suggestions.appendChild(li);
            });
            suggestions.hidden = liste.length === 0;
            if (!liste.length) Panneau.message("Aucun lieu enregistré");
          });
        }, "secondaire"));
      }
      bloc.appendChild(actions);
      return bloc;
    }
    corps.appendChild(ligneDe("depart", "Départ"));
    corps.appendChild(ligneDe("arrivee", "Arrivée"));

    var modes = el("div", "actions modes");
    MODES.forEach(function (m) {
      var b = Panneau.bouton(m[2] + " " + m[1], function () {
        mode = m[0]; localStorage.setItem("soest.modeItineraire", mode);
        ouvrirPanneau();
      }, m[0] === mode ? "primaire" : "secondaire");
      b.setAttribute("aria-pressed", m[0] === mode ? "true" : "false");
      b.dataset.mode = m[0];
      modes.appendChild(b);
    });
    corps.appendChild(modes);

    if (mode === "pedestrian" && window.Routage) {
      var options = el("div", "options-pieton");
      options.appendChild(Panneau.choix([["court", "Le plus court"], ["agreable", "Le plus agréable"]], optionsPieton.profil,
        function (v) { definirOption("profil", v); },
        "« Agréable » préfère les chemins piétons, les zones de rencontre et les parcs aux grands axes."));
      options.appendChild(Panneau.interrupteur("Éviter les escaliers", optionsPieton.sansEscaliers, function (v) { definirOption("sansEscaliers", v); },
        "Poussette, fauteuil, valise à roulettes."));
      options.appendChild(Panneau.interrupteur("Éviter les pavés", optionsPieton.eviterPaves, function (v) { definirOption("eviterPaves", v); },
        "Contourne autant que possible les rues pavées et les chemins non revêtus."));
      options.appendChild(Panneau.interrupteur("Préférer les rues éclairées", optionsPieton.eclaire, function (v) { definirOption("eclaire", v); },
        "Utile dès 16 h 30 en décembre ; d'après l'éclairage connu d'OpenStreetMap."));
      if (window.Marches) {
        var aff = Marches.affluence ? Marches.affluence() : { noms: [] };
        options.appendChild(Panneau.interrupteur("Contourner les places du marché à l'affluence", optionsPieton.eviterMarches, function (v) { definirOption("eviterMarches", v); },
          "Affluence estimée, non mesurée : marché ouvert du vendredi au dimanche, ou après 16 h en semaine. " +
          (aff.noms.length ? "En ce moment : " + aff.noms.join(", ") + "." : "En ce moment : pas d'affluence estimée.")));
      }
      corps.appendChild(options);
    }

    var actions = el("div", "actions");
    var etat = el("p", "note", "");
    actions.appendChild(Panneau.bouton("Calculer l'itinéraire", function () {
      etat.textContent = "Calcul en cours…";
      calculer().then(function (it) {
        it.nomDepart = depart.nom; it.nomArrivee = arrivee.nom;
        afficher(it, true);
        etat.textContent = "";
        afficherResultat(corps, it, resultat);
      }).catch(function (e) { if (e.name !== "AbortError") etat.textContent = "Impossible de calculer : " + e.message; });
    }, "primaire"));
    actions.appendChild(Panneau.bouton("Inverser", function () { var t = depart; depart = arrivee; arrivee = t; ouvrirPanneau(); }));
    if (arrivee) actions.appendChild(Panneau.bouton("À vol d'oiseau", function () { Navigation.cibler(arrivee); }));
    if (courant) actions.appendChild(Panneau.bouton("Effacer le tracé", function () { effacer(); ouvrirPanneau(); }));
    corps.appendChild(actions);
    corps.appendChild(etat);
    var resultat = el("div", "resultat");
    corps.appendChild(resultat);
    if (courant) afficherResultat(corps, courant, resultat);

    corps.appendChild(el("h3", "", "Itinéraires enregistrés"));
    var ul = el("ul", "liste");
    corps.appendChild(ul);
    tous().then(function (liste) {
      if (!liste.length) { var v = el("li", "", "Aucun. Un itinéraire enregistré reste consultable et suivable sans réseau."); v.style.cursor = "default"; ul.appendChild(v); return; }
      liste.sort(function (a, b) { return b.date - a.date; }).forEach(function (it) {
        var li = document.createElement("li");
        var t = el("div", "texte");
        t.appendChild(el("div", "", it.nom));
        t.appendChild(el("small", "", libelleMode(it.mode) + " · " + Navigation.distanceTexte(it.distance) + " · " + Navigation.dureeTexte(it.duree)));
        li.appendChild(t);
        var suppr = Panneau.bouton("✕", function (ev) { ev.stopPropagation(); if (confirm("Supprimer cet itinéraire ?")) magasin("readwrite").then(function (m) { return attendre(m.delete(it.id)); }).then(function () { li.remove(); }); }, "danger");
        var s = el("span", ""); s.appendChild(suppr); li.appendChild(s);
        li.addEventListener("click", function () {
          depart = it.depart; arrivee = it.arrivee; mode = it.mode;
          afficher(it, true);
          ouvrirPanneau();
        });
        ul.appendChild(li);
      });
    });
    corps.appendChild(el("p", "note", "À pied : calcul sur l'appareil, sans réseau, dans toute la zone de la carte (données OpenStreetMap). " +
      "Vélo et voiture : serveurs publics Valhalla (FOSSGIS) ou OSRM, réseau nécessaire pour calculer ; pas pour suivre un itinéraire enregistré."));
  }

  function libelleMode(m) { for (var i = 0; i < MODES.length; i++) if (MODES[i][0] === m) return MODES[i][1]; return m; }

  function afficherResultat(corps, it, conteneur) {
    var el = Panneau.element;
    conteneur.textContent = "";
    conteneur.appendChild(el("p", "resume-itineraire", libelleMode(it.mode) + " : " + Navigation.distanceTexte(it.distance) + ", environ " + Navigation.dureeTexte(it.duree) + (it.moteur ? " (" + it.moteur + ")" : "")));
    if (it.tour && it.ordre) conteneur.appendChild(el("p", "", "Ordre de visite : " + it.ordre.map(function (o) { return o.nom; }).join(" → ")));
    if (it.avertissement) conteneur.appendChild(el("p", "note alerte", it.avertissement));
    if (it.mesures) {
      var m = it.mesures, details = [];
      details.push(m.escaliers ? m.escaliers + " escalier" + (m.escaliers > 1 ? "s" : "") : "sans escalier");
      if (m.paves > 20) details.push(Navigation.distanceTexte(m.paves) + " de pavés");
      if (m.nonRevetu > 20) details.push(Navigation.distanceTexte(m.nonRevetu) + " non revêtus");
      if (m.nonEclaire > 20) details.push(Navigation.distanceTexte(m.nonEclaire) + " non éclairés");
      if (m.vert > 50) details.push(Navigation.distanceTexte(m.vert) + " dans la verdure");
      conteneur.appendChild(el("p", "note", majuscule(details.join(" · ")) + "."));
      if (it.marchesEvites) {
        conteneur.appendChild(el("p", "note", m.zones > 5 ? "Affluence estimée au marché : le trajet traverse encore " + Navigation.distanceTexte(m.zones) + " de places (pas d'autre passage raisonnable)."
          : "Affluence estimée au marché : les places sont contournées."));
      }
    }
    var actions = el("div", "actions");
    actions.appendChild(Panneau.bouton("Suivre cet itinéraire", function () { suivre(it); }, "primaire"));
    if (!it.id) {
      actions.appendChild(Panneau.bouton("Enregistrer pour le hors ligne", function () {
        var copie = { nom: (it.nomDepart || "Départ") + " → " + (it.nomArrivee || "Arrivée"), mode: it.mode, distance: it.distance, duree: it.duree,
                      geometrie: it.geometrie, etapes: it.etapes.map(function (e) { return { instruction: e.instruction, distance: e.distance, duree: e.duree, lon: e.lon, lat: e.lat, rue: e.rue }; }),
                      depart: depart, arrivee: arrivee, date: Date.now(), moteur: it.moteur,
                      mesures: it.mesures, vers: it.vers, tour: it.tour, ordre: it.ordre };
        magasin("readwrite").then(function (m) { return attendre(m.add(copie)); }).then(function (id) { it.id = id; Panneau.message("Itinéraire enregistré"); ouvrirPanneau(); });
      }));
    }
    actions.appendChild(Panneau.bouton("Exporter en GPX", function () {
      var g = '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Soest" xmlns="http://www.topografix.com/GPX/1/1">\n<trk><name>' +
        String((it.nomDepart || "") + " - " + (it.nomArrivee || "")).replace(/&/g, "&amp;").replace(/</g, "&lt;") + "</name><trkseg>\n" +
        it.geometrie.map(function (p) { return '<trkpt lat="' + p[1].toFixed(6) + '" lon="' + p[0].toFixed(6) + '"></trkpt>'; }).join("\n") + "\n</trkseg></trk>\n</gpx>\n";
      var url = URL.createObjectURL(new Blob([g], { type: "application/gpx+xml" }));
      var a = document.createElement("a"); a.href = url; a.download = "itineraire.gpx"; document.body.appendChild(a); a.click();
      setTimeout(function () { a.remove(); URL.revokeObjectURL(url); }, 2000);
    }));
    conteneur.appendChild(actions);
    var ol = el("ol", "etapes");
    it.etapes.forEach(function (e) {
      var li = el("li", "", "");
      li.appendChild(el("div", "", e.instruction));
      if (e.distance) li.appendChild(el("small", "", Navigation.distanceTexte(e.distance)));
      li.addEventListener("click", function () { Carte.allerA(e.lon, e.lat, 16.5); });
      ol.appendChild(li);
    });
    conteneur.appendChild(ol);
  }

  /* Ouvre le panneau avec l'arrivée préremplie (bouton « Y aller » des lieux). */
  function vers(lieu) {
    arrivee = { lon: lieu.lon, lat: lieu.lat, nom: lieu.nom || Recherche.formaterCoordonnees(lieu.lat, lieu.lon) };
    var p = Navigation.position();
    if (p && !depart) depart = { lon: p.lon, lat: p.lat, nom: "Ma position" };
    ouvrirPanneau();
    if (!depart) {
      Navigation.positionActuelle().then(function (pos) { depart = { lon: pos.lon, lat: pos.lat, nom: "Ma position" }; if (Panneau.estOuvert("itineraire")) ouvrirPanneau(); }).catch(function () {});
    }
  }

  function majuscule(t) { return t.charAt(0).toUpperCase() + t.slice(1); }

  /* Tour à pied passant par plusieurs points (places d'un marché), dans
     l'ordre le plus court ; part de la position si elle est connue. */
  function tour(points, titre) {
    if (!window.Routage) return Promise.reject(new Error("calcul piéton indisponible"));
    var p = Navigation.position();
    var de = p ? { lon: p.lon, lat: p.lat, nom: "Ma position" } : null;
    return Routage.tour(de, points, optionsCalcul(true)).then(function (it) {
      var dernier = it.ordre[it.ordre.length - 1];
      mode = "pedestrian";
      depart = de || it.ordre[0];
      arrivee = dernier;
      it.nomDepart = depart.nom;
      it.nomArrivee = titre || dernier.nom;
      it.options = optionsCalcul(true);
      afficher(it, true);
      ouvrirPanneau();
      return it;
    });
  }

  var chip = document.getElementById("chip-itineraire");
  chip.hidden = false;
  chip.addEventListener("click", ouvrirPanneau);

  return { ouvrirPanneau: ouvrirPanneau, vers: vers, suivre: suivre, afficher: afficher, effacer: effacer, calculer: calculer, tour: tour,
           courant: function () { return courant; }, options: function () { return optionsPieton; } };
})();
