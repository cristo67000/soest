"use strict";
/* Détails utiles à pied, nets jusqu'au dernier zoom : bancs, toilettes, points
 * d'eau, fontaines, distributeurs de billets, parkings, arceaux à vélos,
 * défibrillateurs, boîtes aux lettres, abris, aires de jeux, taxis, restaurants,
 * cafés et bars (data/pieton.json, build/pieton.py) ; escaliers, passages couverts et
 * chemins piétons tirés du graphe d'itinéraire (routage.js) ; remparts.
 *
 * Les points sont des pastilles cliquables (fiche, « y aller ») et se
 * cherchent par leur nature : « toilettes », « banc », « distributeur »… la
 * recherche rend alors les plus proches de la position (ou du centre de la
 * carte). Tout est précaché : rien ne dépend du réseau. */
var Pieton = (function () {
  var carte = Carte.instance();
  // clé : [libellé, pictogramme, couleur, zoom d'apparition, mots de recherche]
  var TYPES = {
    banc: ["Banc", "🪑", "#92400e", 17.5, ["banc", "bancs", "bank", "sitzbank", "s'asseoir", "asseoir"]],
    toilettes: ["Toilettes", "🚻", "#0369a1", 15, ["toilettes", "toilette", "wc", "toiletten", "sanitaires"]],
    eau: ["Eau potable", "🚰", "#0891b2", 15, ["eau potable", "eau", "trinkwasser", "boire"]],
    fontaine: ["Fontaine", "⛲", "#0891b2", 16, ["fontaine", "fontaines", "brunnen"]],
    dab: ["Distributeur de billets", "💶", "#15803d", 15, ["distributeur", "distributeur de billets", "dab", "billets", "retrait", "geldautomat", "atm", "banque"]],
    parking: ["Parking", "🅿️", "#1d4ed8", 17, ["parking", "parkings", "parkplatz", "parkhaus", "se garer", "stationnement"]],
    velo: ["Stationnement vélos", "🚲", "#4b5563", 17.5, ["velo", "velos", "arceaux", "fahrrad"]],
    defibrillateur: ["Défibrillateur", "⚡", "#16a34a", 16, ["defibrillateur", "dae", "defibrillator", "aed"]],
    boite: ["Boîte aux lettres", "📮", "#ca8a04", 17, ["boite aux lettres", "boite a lettres", "briefkasten", "poster"]],
    abri: ["Abri", "⛱️", "#78716c", 16.5, ["abri", "abris", "s'abriter", "unterstand"]],
    jeux: ["Aire de jeux", "🛝", "#db2777", 16, ["aire de jeux", "jeux", "spielplatz", "enfants"]],
    taxi: ["Station de taxis", "🚕", "#ca8a04", 15, ["taxi", "taxis"]],
    restaurant: ["Restaurant", "🍽️", "#c2410c", 16, ["restaurant", "restaurants", "manger", "resto", "essen", "gaststatte", "pizzeria", "imbiss"]],
    cafe: ["Café, boulangerie", "☕", "#92400e", 16, ["cafe", "cafes", "boulangerie", "backerei", "patisserie", "konditorei", "glacier", "salon de the"]],
    bar: ["Bar", "🍺", "#a16207", 16, ["bar", "bars", "pub", "kneipe", "biere", "brasserie", "biergarten", "boire un verre"]]
  };
  var COUCHES = ["pieton-remparts", "pieton-chemins", "pieton-passages", "pieton-escaliers", "pieton-points"];
  var donnees = null, chargement = null, lignes = null;

  function normaliser(s) { return Recherche.normaliser(String(s || "").replace(/ß/g, "ss")); }

  // ---------- données ----------
  function charger() {
    if (donnees) return Promise.resolve(donnees);
    if (chargement) return chargement;
    chargement = fetch("data/pieton.json").then(function (r) {
      if (!r.ok) throw new Error("pieton.json : HTTP " + r.status);
      return r.json();
    }).then(function (d) {
      // [type, lon, lat, props?] → objets, une fois pour toutes
      d.liste = d.points.map(function (p, i) { return { i: i, type: d.types[p[0]], lon: p[1], lat: p[2], props: p[3] || {} }; });
      donnees = d;
      return d;
    }).catch(function (e) { chargement = null; throw e; });
    return chargement;
  }

  function zoomMin(p) {
    var z = (TYPES[p.type] || [0, 0, 0, 16])[3];
    // les grands parkings (ouvrages, ≥ 50 places) se voient de plus loin
    if (p.type === "parking" && (/multi-storey|underground/.test(p.props.parking || "") || parseInt(p.props.capacity, 10) >= 50)) z = 14.5;
    return z;
  }

  function geojsonPoints(d) {
    return {
      type: "FeatureCollection",
      features: d.liste.filter(function (p) { return TYPES[p.type]; }).map(function (p) {
        return { type: "Feature", properties: { i: p.i, icone: "pieton-" + p.type, zmin: zoomMin(p) }, geometry: { type: "Point", coordinates: [p.lon, p.lat] } };
      })
    };
  }
  function geojsonRemparts(d) {
    return { type: "FeatureCollection", features: (d.remparts || []).map(function (l) { return { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: l } }; }) };
  }

  /* Petite pastille blanche cerclée, plus discrète que celle des lieux publics. */
  function dessinerIcone(emoji, couleur) {
    var taille = 24, ratio = 2;
    var c = document.createElement("canvas");
    c.width = c.height = taille * ratio;
    var g = c.getContext("2d");
    g.scale(ratio, ratio);
    g.beginPath();
    g.arc(taille / 2, taille / 2, taille / 2 - 1.5, 0, Math.PI * 2);
    g.fillStyle = "#ffffff";
    g.fill();
    g.lineWidth = 1.8;
    g.strokeStyle = couleur;
    g.stroke();
    g.font = "13px 'Segoe UI Emoji', 'Apple Color Emoji', 'Noto Color Emoji', 'Noto Sans', sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = couleur;
    g.fillText(emoji, taille / 2, taille / 2 + 1);
    return { data: g.getImageData(0, 0, taille * ratio, taille * ratio), ratio: ratio };
  }

  // ---------- couches ----------
  function poserCouches(m) {
    Object.keys(TYPES).forEach(function (cle) {
      if (m.hasImage("pieton-" + cle)) return;
      var ic = dessinerIcone(TYPES[cle][1], TYPES[cle][2]);
      m.addImage("pieton-" + cle, ic.data, { pixelRatio: ic.ratio });
    });
    if (m.getSource("pieton-points")) { appliquerReglages(); return; }
    var sombre = Carte.themeSombre() && !Carte.fondTopo();
    var avant = m.getLayer("reperes-modules") ? "reperes-modules" : undefined;
    /* Chemins et remparts doublent ce que la carte topographique dessine déjà :
       ils n'apparaissent que là où le plan vectoriel est visible. */
    var zVectoriel = !Carte.fondTopo() ? 15.5 : Carte.reglage("pietonAuto") !== false ? Carte.ZOOM_PLAN_PIETON : 24;
    var vide = { type: "FeatureCollection", features: [] };
    m.addSource("pieton-points", { type: "geojson", data: donnees ? geojsonPoints(donnees) : vide });
    m.addSource("pieton-lignes", { type: "geojson", data: lignes || vide });
    m.addSource("pieton-remparts", { type: "geojson", data: donnees ? geojsonRemparts(donnees) : vide });

    m.addLayer({ id: "pieton-remparts", type: "line", source: "pieton-remparts", minzoom: Math.min(zVectoriel, 22),
                 layout: { visibility: "none", "line-cap": "butt" },
                 paint: { "line-color": sombre ? "#a8a29e" : "#57534e", "line-width": ["interpolate", ["linear"], ["zoom"], 15, 1.5, 19, 5] } }, avant);
    m.addLayer({ id: "pieton-chemins", type: "line", source: "pieton-lignes", minzoom: Math.min(zVectoriel + 0.5, 22), filter: ["==", ["get", "genre"], "chemin"],
                 layout: { visibility: "none", "line-cap": "round", "line-join": "round" },
                 paint: { "line-color": sombre ? "#d6b98c" : "#8b5e34", "line-dasharray": [2.5, 1.5],
                          "line-width": ["interpolate", ["linear"], ["zoom"], 16, 1, 19, 2.6], "line-opacity": 0.85 } }, avant);
    m.addLayer({ id: "pieton-passages", type: "line", source: "pieton-lignes", minzoom: 16, filter: ["==", ["get", "genre"], "passage"],
                 layout: { visibility: "none" },
                 paint: { "line-color": sombre ? "#e5e7eb" : "#1f2937", "line-dasharray": [1, 1],
                          "line-width": ["interpolate", ["linear"], ["zoom"], 16, 2, 19, 5] } }, avant);
    /* Escaliers : tirets très courts et larges, comme des marches vues de dessus. */
    m.addLayer({ id: "pieton-escaliers", type: "line", source: "pieton-lignes", minzoom: 15, filter: ["==", ["get", "genre"], "escalier"],
                 layout: { visibility: "none", "line-cap": "butt" },
                 paint: { "line-color": sombre ? "#fca5a5" : "#b91c1c", "line-dasharray": [0.35, 0.3],
                          "line-width": ["interpolate", ["linear"], ["zoom"], 15, 3, 19, 9] } }, avant);
    m.addLayer({ id: "pieton-points", type: "symbol", source: "pieton-points", minzoom: 14,
                 filter: [">=", ["zoom"], ["get", "zmin"]],
                 layout: { visibility: "none", "icon-image": ["get", "icone"],
                           "icon-size": ["interpolate", ["linear"], ["zoom"], 14, 0.75, 17, 0.9, 19, 1.15],
                           "icon-padding": 1, "icon-allow-overlap": ["step", ["zoom"], false, 17.5, true] } }, avant);

    charger().then(function (d) {
      var s;
      if ((s = m.getSource("pieton-points"))) s.setData(geojsonPoints(d));
      if ((s = m.getSource("pieton-remparts"))) s.setData(geojsonRemparts(d));
      appliquerReglages();
    }).catch(function (e) { console.warn("détails piétons :", e.message); });
    chargerLignes();
  }
  Carte.surStyle(poserCouches);

  /* Les lignes viennent du graphe : on attend que la carte ait fini son premier
     rendu pour ne pas ralentir l'ouverture. */
  function chargerLignes() {
    if (lignes || !window.Routage) return;
    Routage.charger().then(function () {
      if (!lignes) lignes = Routage.details();
      var s = carte.getSource("pieton-lignes");
      if (s) s.setData(lignes);
    }).catch(function (e) { console.warn("graphe piéton :", e.message); });
  }

  function appliquerReglages() {
    var v = Carte.reglage("pieton") !== false ? "visible" : "none";
    COUCHES.forEach(function (id) { if (carte.getLayer(id)) carte.setLayoutProperty(id, "visibility", v); });
  }

  carte.on("click", "pieton-points", function (ev) {
    if (!ev.features || !ev.features.length || ev.originalEvent.cancelBubble || ev.originalEvent._marche) return;
    ev.originalEvent.cancelBubble = true;
    Carte.marquer();
    ouvrirFiche(ev.features[0].properties.i);
  });
  carte.on("mouseenter", "pieton-points", function () { carte.getCanvas().style.cursor = "pointer"; });
  carte.on("mouseleave", "pieton-points", function () { carte.getCanvas().style.cursor = ""; });

  // ---------- fiche ----------
  var OUI_NON = { yes: "oui", no: "non", limited: "partiel", designated: "oui" };
  function lignesDetail(p) {
    var x = p.props, l = [];
    if (x.cuisine) l.push("Cuisine : " + x.cuisine.replace(/_/g, " ").replace(/;/g, ", "));
    if (x.addr_street) l.push(x.addr_street + (x.addr_housenumber ? " " + x.addr_housenumber : ""));
    if (x.outdoor_seating === "yes") l.push("Terrasse");
    if (x.diet_vegetarian === "yes" || x.diet_vegetarian === "only") l.push("Plats végétariens");
    if (x.operator || x.brand) l.push((x.brand || x.operator));
    if (x.fee) l.push(x.fee === "no" ? "Gratuit" : x.fee === "yes" ? "Payant" : "Tarif : " + x.fee);
    if (x.capacity) l.push(x.capacity + " place" + (parseInt(x.capacity, 10) > 1 ? "s" : ""));
    if (x.capacity_disabled && x.capacity_disabled !== "no") l.push("Places PMR : " + (OUI_NON[x.capacity_disabled] || x.capacity_disabled));
    if (x.parking) l.push({ "multi-storey": "Parking à étages", underground: "Parking souterrain", surface: "Parking de surface", street_side: "Le long de la rue", lane: "Sur la chaussée" }[x.parking] || x.parking);
    if (x.maxstay) l.push("Durée maximale : " + x.maxstay);
    if (x.wheelchair) l.push("Accessible en fauteuil : " + (OUI_NON[x.wheelchair] || x.wheelchair));
    if (x.changing_table === "yes") l.push("Table à langer");
    if (x.drinking_water === "yes") l.push("Eau potable");
    if (x.covered === "yes") l.push("Couvert");
    if (x.access === "customers") l.push("Réservé aux clients");
    if (x.indoor === "yes") l.push("À l'intérieur d'un bâtiment");
    if (x.defibrillator_location) l.push(x.defibrillator_location);
    if (x.collection_times) l.push("Levées : " + x.collection_times);
    return l;
  }

  function ouvrirFiche(i) {
    charger().then(function (d) {
      var p = d.liste[i];
      if (!p) return;
      var t = TYPES[p.type], el = Panneau.element;
      var titre = p.props.name || t[0];
      var corps = Panneau.ouvrir(titre, p.props.name ? t[0] : "", "pieton", p.props.name ? { langue: "de" } : null);
      if (p.props.opening_hours && window.Horaires) {
        var e = Horaires.etat(p.props.opening_hours), etiquettes = el("div", "etiquettes");
        etiquettes.appendChild(el("span", "pastille " + e.etat, e.etat === "ouvert" ? "Ouvert" : e.etat === "ferme" ? "Fermé" : "Horaires à vérifier"));
        if (e.texte) etiquettes.appendChild(el("span", "detail-etat", e.texte));
        corps.appendChild(etiquettes);
        var resume = Horaires.resume(p.props.opening_hours);
        if (resume) { var ul = el("ul", "horaires-resume"); resume.forEach(function (x) { ul.appendChild(el("li", "", x)); }); corps.appendChild(ul); }
        else corps.appendChild(el("p", "horaires-bruts", p.props.opening_hours));
      }
      var details = lignesDetail(p);
      if (details.length) { var liste = el("ul", "horaires-resume"); details.forEach(function (x) { liste.appendChild(el("li", "", x)); }); corps.appendChild(liste); }
      if (p.props.phone || p.props.website) {
        var contacts = el("ul", "contacts");
        if (p.props.phone) {
          var liTel = el("li", "", "📞 "), aTel = document.createElement("a");
          aTel.href = "tel:" + p.props.phone.replace(/[^\d+]/g, "");
          aTel.textContent = p.props.phone;
          liTel.appendChild(aTel);
          contacts.appendChild(liTel);
        }
        if (p.props.website && /^https?:\/\//.test(p.props.website)) {
          var liSite = el("li", "", "🌐 "), aSite = document.createElement("a");
          aSite.href = p.props.website; aSite.target = "_blank"; aSite.rel = "noopener noreferrer";
          aSite.textContent = p.props.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "").slice(0, 40);
          liSite.appendChild(aSite);
          contacts.appendChild(liSite);
        }
        corps.appendChild(contacts);
      }
      if (window.Adresses && !p.props.addr_street) {
        var pres = el("p", "note", "");
        corps.appendChild(pres);
        Adresses.inverse(p.lon, p.lat, 120).then(function (r) { if (r) pres.textContent = "Près de : " + r.libelle; else pres.remove(); });
      }
      var actions = el("div", "actions");
      var position = window.Navigation && Navigation.position();
      var loin = position ? " · " + Navigation.distanceTexte(Navigation.distance(position.lon, position.lat, p.lon, p.lat)) : "";
      actions.appendChild(Panneau.bouton("Y aller" + loin, function () { Itineraires.vers({ lon: p.lon, lat: p.lat, nom: titre }); }, "primaire"));
      if (window.Lieux) actions.appendChild(Panneau.bouton("Ajouter à mes lieux", function () { Lieux.nouveau({ lon: p.lon, lat: p.lat, nom: titre, adresse: "" }); }));
      corps.appendChild(actions);
      corps.appendChild(el("p", "note", "OpenStreetMap, relevé du " + (d.date || "?") + "."));
    });
  }

  // ---------- recherche : « toilettes », « banc », « distributeur »… → les plus proches ----------
  function typesDemandes(n) {
    return Object.keys(TYPES).filter(function (cle) {
      return TYPES[cle][4].some(function (mot) { return mot === n || (n.length >= 3 && mot.indexOf(n) === 0); });
    });
  }
  /* Les `max` points de ces types les plus proches d'un point, avec leur distance. */
  function proches(types, lon, lat, max) {
    if (!donnees) return [];
    var kx = 111320 * Math.cos(lat * Math.PI / 180);
    return donnees.liste.filter(function (p) { return types.indexOf(p.type) !== -1; })
      .map(function (p) { return { p: p, d: Math.hypot((p.lon - lon) * kx, (p.lat - lat) * 111320) }; })
      .sort(function (a, b) { return a.d - b.d; }).slice(0, max);
  }
  Recherche.enregistrer({
    nom: "pieton", priorite: 15,
    chercher: function (q) {
      var types = typesDemandes(normaliser(q));
      if (!types.length) return Promise.resolve([]);
      return charger().then(function () {
        var position = window.Navigation && Navigation.position(), centre = carte.getCenter();
        var lon = position ? position.lon : centre.lng, lat = position ? position.lat : centre.lat;
        return proches(types, lon, lat, 4).map(function (r, rang) {
          var p = r.p, t = TYPES[p.type];
          var precisions = lignesDetail(p).slice(0, 2).join(" · ");
          return { libelle: p.props.name || t[0], detail: "à " + Navigation.distanceTexte(r.d) + (position ? " de vous" : " du centre de la carte") + (precisions ? " · " + precisions : ""),
                   type: t[0].split(" ")[0].toLowerCase(), lon: p.lon, lat: p.lat, score: 6 + rang,
                   action: function () { Carte.allerA(p.lon, p.lat, 18); Carte.marquer(p.lon, p.lat); ouvrirFiche(p.i); } };
        });
      }).catch(function () { return []; });
    }
  });

  return { charger: charger, proches: proches, ouvrirFiche: ouvrirFiche, appliquerReglages: appliquerReglages, types: TYPES };
})();
