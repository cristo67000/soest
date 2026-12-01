"use strict";
/* Soest — socle carte.
 * MapLibre GL + archives PMTiles réparties (stockage.js), style Protomaps
 * clair/sombre, réglages persistants. Expose le namespace `Carte` dont
 * dépendent les autres modules (recherche, lieux, navigation, relief…). */
var Carte = (function () {
  var VUE_INITIALE = { center: [8.1056, 51.5711], zoom: 12.4 }; // Soest, son Wallring et les villages alentour
  var URL_GLYPHES = new URL("assets/glyphs/", location.href).href + "{fontstack}/{range}.pbf";
  var CLE_REGLAGES = "soest.reglages";
  var DEFAUTS = {
    themeMode: "auto",     // "auto" : sombre la nuit (soleil couché à Soest) ou si le téléphone est en sombre ; "clair" ; "sombre"
    theme: "clair",        // thème effectif, recalculé au démarrage d'après themeMode
    gants: false,          // boutons et textes plus grands
    rotationMarche: true,  // carte tournée dans le sens de la marche pendant un itinéraire
    economie: false,       // position relevée toutes les 10 s, rafraîchissements espacés
    fond: "topo",          // "topo" : carte topographique officielle du Land (paquet topo) ; "osm" : fond vectoriel seul
    transports: true,      // arrêts et lignes de bus et de train (transports.js)
    sites: true,           // musées, églises, parcs, mairies, piscines, hôpitaux… cliquables (sites.js)
    pieton: true,          // bancs, toilettes, fontaines, distributeurs, escaliers, passages… (pieton.js)
    pietonAuto: true,      // fond « topo » : au-delà du zoom 17, le plan vectoriel net remplace la carte agrandie
    nomsFrancais: false,   // sinon noms locaux (Köln plutôt que Cologne) ; sans effet autour de Soest
    pois: true,            // commerces et services du fond de carte
    troisD: false,
    relief: true,          // ombrage (module relief.js, s'il est chargé)
    courbes: false,        // courbes de niveau (idem)
    terrain3D: false,      // terrain en relief réel (idem)
    numeros: true,         // numéros de maison à fort zoom (paquet adresses)
    enLigne: true          // recherche en ligne de secours (Photon)
  };
  // Genres de commerces retirés du fond : bruit visuel (même choix que
  // strasbourg-eurometropole), les restaurants, cafés, bars… restent ; et les
  // genres que sites.js dessine lui-même avec une fiche (musées, parcs,
  // mairies, bibliothèques…), pour ne pas doubler les pictogrammes.
  var ZOOM_PLAN_PIETON = 17;   // début du fondu de la carte topographique vers le plan vectoriel
  var GENRES_POI_EXCLUS = ["fast_food", "supermarket", "convenience", "beauty",
                           "park", "garden", "zoo", "stadium", "university", "library", "post_office", "townhall", "attraction", "museum", "theatre",
                           "bus_stop", "station",    // arrêts et gares : dessinés par transports.js
                           // dessinés par pieton.js, avec une fiche (horaires, cuisine, téléphone…)
                           "restaurant", "cafe", "bar", "pub", "biergarten", "bakery", "ice_cream", "food_court",
                           "toilets", "atm", "bench", "drinking_water", "fountain", "parking", "bicycle_parking", "playground"];

  var reglages = chargerReglages();
  var archives = {};        // cle de paquet -> pmtiles.PMTiles
  var surStyleFns = [];     // rappels rejoués à chaque reconstruction du style
  var emprise = null;       // { bbox, contour } (data/emprise.json)
  var carte = null;
  var marqueur = null;

  // ---------- réglages ----------
  function chargerReglages() {
    try {
      return Object.assign({}, DEFAUTS, JSON.parse(localStorage.getItem(CLE_REGLAGES) || "{}"));
    } catch (e) {
      return Object.assign({}, DEFAUTS);
    }
  }
  function sauverReglages() {
    try { localStorage.setItem(CLE_REGLAGES, JSON.stringify(reglages)); } catch (e) { /* mode privé */ }
  }
  function reglage(nom) { return reglages[nom]; }

  /* Le soleil est-il levé à Soest ? Équation du temps et déclinaison par les
     séries de la NOAA : à la minute près, bien assez pour changer de thème.
     Le 1er décembre, coucher à 16 h 22 (heure d'Allemagne). */
  function soleilLeve(date) {
    var rad = Math.PI / 180, lat = 51.5711, lon = 8.1056;
    var jour = Math.floor((Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - Date.UTC(date.getUTCFullYear(), 0, 0)) / 86400000);
    var g = 2 * Math.PI / 365 * (jour - 1 + (date.getUTCHours() - 12) / 24);
    var equation = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
    var declinaison = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g)
                    - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
    var cosH = (Math.cos(90.833 * rad) - Math.sin(lat * rad) * Math.sin(declinaison)) / (Math.cos(lat * rad) * Math.cos(declinaison));
    if (cosH > 1) return false;
    if (cosH < -1) return true;
    var demiJour = 4 * Math.acos(cosH) / rad;                 // minutes entre le lever et midi solaire
    var midi = 720 - 4 * lon - equation;                      // midi solaire, en minutes UTC
    var minutes = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
    return minutes > midi - demiJour && minutes < midi + demiJour;
  }
  function themeVoulu() {
    if (reglages.themeMode === "clair" || reglages.themeMode === "sombre") return reglages.themeMode;
    return !soleilLeve(new Date()) || matchMedia("(prefers-color-scheme: dark)").matches ? "sombre" : "clair";
  }
  function suivreLeSoleil() {
    if (reglages.themeMode === "auto" && reglages.theme !== themeVoulu()) definirReglage("theme", themeVoulu());
  }
  function couleurDeBarre() {
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", reglages.theme === "sombre" ? "#1b1e21" : "#23683f");
  }
  reglages.theme = themeVoulu();
  document.body.classList.toggle("gants", !!reglages.gants);

  function definirReglage(nom, valeur) {
    if (reglages[nom] === valeur) return;
    reglages[nom] = valeur;
    sauverReglages();
    if (nom === "themeMode") { majBoutonTheme(); definirReglage("theme", themeVoulu()); return; }
    if (nom === "gants") { document.body.classList.toggle("gants", !!valeur); if (carte) carte.resize(); return; }
    if (nom === "rotationMarche" || nom === "economie") {
      if (window.Navigation && Navigation.appliquerReglages) Navigation.appliquerReglages();
      return;
    }
    if (nom === "theme") { document.body.classList.toggle("sombre", valeur === "sombre"); couleurDeBarre(); }
    if (nom === "troisD" && carte && carte.getLayer("batiments-3d")) {
      carte.setLayoutProperty("batiments-3d", "visibility", valeur ? "visible" : "none");
      carte.easeTo({ pitch: valeur ? 55 : 0, duration: 600 });
      return;
    }
    if (nom === "pois" && carte && carte.getLayer("pois")) {
      carte.setLayoutProperty("pois", "visibility", valeur ? "visible" : "none");
      return;
    }
    if (nom === "relief" || nom === "courbes" || nom === "terrain3D") {
      if (window.Relief) Relief.appliquerReglages();
      return;
    }
    if (nom === "numeros" || nom === "enLigne") {
      if (window.Adresses) Adresses.appliquerReglages();
      return;
    }
    if (nom === "transports") {
      if (window.Transports) Transports.appliquerReglages();
      return;
    }
    if (nom === "sites") {
      if (window.Sites) Sites.appliquerReglages();
      return;
    }
    if (nom === "pieton") {
      if (window.Pieton) Pieton.appliquerReglages();
      return;
    }
    if (nom === "fond") majBoutonFond();
    if (carte) carte.setStyle(construireStyle());
  }
  function themeSombre() { return reglages.theme === "sombre"; }
  document.body.classList.toggle("sombre", themeSombre());
  couleurDeBarre();
  setInterval(suivreLeSoleil, 5 * 60 * 1000);
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") suivreLeSoleil(); });
  try { matchMedia("(prefers-color-scheme: dark)").addEventListener("change", suivreLeSoleil); } catch (e) { /* vieux Safari */ }

  // ---------- archives PMTiles et protocole soest:// ----------
  function archive(cle) {
    if (!archives[cle]) archives[cle] = new pmtiles.PMTiles(Stockage.sourcePmtiles(cle));
    return archives[cle];
  }

  Stockage.surChangement(function (cle) {
    delete archives[cle];
    if (!carte) return;
    // setTiles vide le cache de tuiles de la source : les suivantes viennent
    // du bon endroit (OPFS après installation ou mise à jour, réseau après suppression)
    if ((cle === "fond" || cle === "contexte") && carte.getSource("fond")) carte.getSource("fond").setTiles(["soest://fond/{z}/{x}/{y}"]);
    if (cle === "topo" && carte.getSource("topo")) carte.getSource("topo").setTiles(["soest://topo/{z}/{x}/{y}"]);
    if (cle === "relief" && carte.getSource("relief")) carte.getSource("relief").setTiles(["soest://relief/{z}/{x}/{y}"]);
  });

  /* soest://<paquet>/{z}/{x}/{y} : le fond de carte sert les zooms 7 à 15,
     le contexte Europe les zooms 0 à 6 (avec repli sur le fond, dont
     l'extraction contient aussi les tuiles basses de l'emprise) ; `topo`
     (carte topographique officielle, tuiles 512 px) et `relief` sont des
     rasters servis tels quels. */
  maplibregl.addProtocol("soest", function (params, controleur) {
    var m = /^soest:\/\/([a-z]+)\/(\d+)\/(\d+)\/(\d+)/.exec(params.url);
    if (!m) return Promise.reject(new Error("URL soest:// invalide : " + params.url));
    var nom = m[1], z = +m[2], x = +m[3], y = +m[4];
    var signal = controleur ? controleur.signal : undefined;
    var cle = nom === "fond" && z <= 6 ? "contexte" : nom;
    var promesse = archive(cle).getZxy(z, x, y, signal);
    if (cle === "contexte") {
      promesse = promesse.then(function (r) {
        return r || archive("fond").getZxy(z, x, y, signal);
      }).catch(function (e) {
        if (e && e.name === "AbortError") throw e;
        return archive("fond").getZxy(z, x, y, signal);
      });
    }
    if (cle === "topo" && z > 10) {
      /* Le niveau 16 n'existe que sur la commune de Soest : ailleurs, on
         agrandit soi-même le quart de la tuile parente plutôt que de laisser
         un trou (MapLibre ne retombe pas sûrement sur le parent). */
      promesse = promesse.then(function (r) { return r || tuileTopoDeSecours(z, x, y, signal); });
    }
    return promesse.then(function (r) {
      // Une tuile raster absente doit être une erreur : avec des octets vides,
      // MapLibre fabrique une image 1 × 1 (et pour le relief, l'ombrage voisin
      // échoue : « dem dimension mismatch »). Une tuile vectorielle vide est normale.
      if (!r && (nom === "relief" || nom === "topo")) throw new Error("tuile absente (" + nom + ")");
      return { data: r ? r.data : new Uint8Array() };
    });
  });

  /* Tuile topo absente : remonte d'un niveau (deux au plus), découpe le quart
     correspondant de la tuile parente et l'agrandit à 512 px. */
  function tuileTopoDeSecours(z, x, y, signal) {
    if (typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") return Promise.resolve(null);
    function essayer(zp, xp, yp, ecart) {
      return archive("topo").getZxy(zp, xp, yp, signal).then(function (r) {
        if (r && r.data && r.data.byteLength) return decouperQuart(r.data, ecart, x, y);
        if (ecart >= 2 || zp <= 10) return null;
        return essayer(zp - 1, xp >> 1, yp >> 1, ecart + 1);
      });
    }
    return essayer(z - 1, x >> 1, y >> 1, 1);
  }
  function decouperQuart(octets, ecart, x, y) {
    var facteur = 1 << ecart, taille = 512;
    return createImageBitmap(new Blob([octets])).then(function (bmp) {
      var part = bmp.width / facteur;
      var sx = (x % facteur) * part, sy = (y % facteur) * part;
      var c = new OffscreenCanvas(taille, taille);
      var g = c.getContext("2d");
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = "high";
      g.drawImage(bmp, sx, sy, part, part, 0, 0, taille, taille);
      bmp.close && bmp.close();
      return c.convertToBlob({ type: "image/webp", quality: 0.85 }).then(function (b) { return b.arrayBuffer(); })
        .then(function (ab) { return { data: new Uint8Array(ab) }; });
    }).catch(function () { return null; });
  }

  // ---------- style ----------
  function construireStyle() {
    var flavorNom = themeSombre() ? "dark" : "light";
    var flavor = basemaps.namedFlavor(flavorNom);
    // `lang` inconnu → coalesce(name:xx, name) = nom local tel qu'écrit sur les panneaux
    var couches = basemaps.layers("fond", flavor, { lang: reglages.nomsFrancais ? "fr" : "xx" });

    couches.forEach(function (c) {
      // place=locality : lieux-dits (Flurnamen) sans population, bruit cartographique
      if (c.id === "places_locality") {
        c.filter = ["all", c.filter, ["!=", "kind_detail", "locality"]];
      }
      if (c.id === "pois" && c.filter && c.filter[1] && c.filter[1][2] && c.filter[1][2][0] === "literal") {
        var clause = c.filter[1];
        clause[2] = ["literal", clause[2][1].filter(function (g) { return GENRES_POI_EXCLUS.indexOf(g) === -1; })];
        // pictogrammes seuls : les noms en couleur des commerces nuisaient à la
        // lisibilité à fort zoom (demande du 2026-11-01)
        c.layout = Object.assign({}, c.layout, { visibility: reglages.pois ? "visible" : "none", "text-field": "" });
      }
      if (!reglages.nomsFrancais && c.id === "places_country" && c.layout) {
        // en mode « noms locaux », les pays restent en français (France, Allemagne, Suisse)
        c.layout["text-field"] = ["coalesce", ["get", "name:fr"], ["get", "name"]];
      }
    });

    /* Contour net des bâtiments à fort zoom : à pied, on se repère aux façades.
       Glissé juste au-dessus des aplats de bâtiments, donc sous les étiquettes. */
    var rangBatiments = -1;
    couches.forEach(function (c, i) { if (c["source-layer"] === "buildings" && c.type === "fill") rangBatiments = i; });
    if (rangBatiments !== -1) {
      couches.splice(rangBatiments + 1, 0, {
        id: "batiments-contour", type: "line", source: "fond", "source-layer": "buildings", minzoom: 15.5,
        paint: { "line-color": themeSombre() ? "#6b7280" : "#a8a29e",
                 "line-width": ["interpolate", ["linear"], ["zoom"], 15.5, 0.4, 19, 1.4] }
      });
    }

    if (reglages.fond === "topo") {
      /* Carte topographique officielle du Land (paquet « topo », tuiles 512 px)
         posée au-dessus du fond vectoriel : opaque, elle le recouvre dans
         l'emprise ; ailleurs et sous le zoom 10, OpenStreetMap reste visible.
         Nette jusqu'au zoom 17 sur la commune de Soest (niveau 16), 16 ailleurs ;
         au-delà, la tuile n'est plus qu'agrandie. Plan piéton (2026-12-01,
         réglage `pietonAuto`) : elle s'efface alors entre les zooms 17 et 17,6
         devant le plan vectoriel, net jusqu'au zoom 20 (chemins, escaliers,
         passages, bancs…). Réglage coupé, on retrouve le choix du 2026-11-01 :
         la carte agrandie, qui ne s'estompe qu'entre 19 et 20. */
      var fondu = reglages.pietonAuto !== false ? [ZOOM_PLAN_PIETON, 1, ZOOM_PLAN_PIETON + 0.6, 0] : [19, 1, 20, 0];
      var peintureTopo = { "raster-fade-duration": 150, "raster-opacity": ["interpolate", ["linear"], ["zoom"]].concat(fondu) };
      /* De nuit, la carte imprimée sur fond blanc éblouit : on l'assombrit franchement,
         en gardant du contraste pour que rues et noms restent lisibles. */
      if (themeSombre()) Object.assign(peintureTopo, { "raster-brightness-max": 0.6, "raster-brightness-min": 0.02, "raster-saturation": -0.35, "raster-contrast": 0.15 });
      couches.push({ id: "topo", type: "raster", source: "topo", minzoom: 10, paint: peintureTopo });
    }

    couches.push({
      id: "batiments-3d",
      type: "fill-extrusion",
      source: "fond",
      "source-layer": "buildings",
      minzoom: 14,
      layout: { visibility: reglages.troisD ? "visible" : "none" },
      paint: {
        "fill-extrusion-color": flavor.buildings,
        "fill-extrusion-height": ["coalesce", ["get", "height"], 8],
        "fill-extrusion-base": ["coalesce", ["get", "min_height"], 0],
        "fill-extrusion-opacity": 0.85
      }
    });

    couches.push({
      id: "emprise-contour",
      type: "line",
      source: "emprise",
      paint: {
        "line-color": themeSombre() ? "#9ad9b5" : "#2e7d4f",
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, 1, 12, 2.5],
        "line-dasharray": [4, 3],
        "line-opacity": 0.55
      }
    });

    /* Repère de fin du fond : les modules qui veulent passer sous les lieux et
       la position (relief, transports) insèrent leurs couches juste avant lui ;
       les autres s'ajoutent après. Ce calque ne dessine rien. */
    couches.push({ id: "reperes-modules", type: "line", source: "emprise", filter: ["==", ["geometry-type"], "Point"] });

    var sources = {
      fond: {
        type: "vector",
        tiles: ["soest://fond/{z}/{x}/{y}"],
        minzoom: 0,
        maxzoom: 15,
        attribution: "© <a href=\"https://www.openstreetmap.org/copyright\">OpenStreetMap</a> · <a href=\"https://protomaps.com\">Protomaps</a>"
      },
      emprise: { type: "geojson", data: geojsonEmprise() }
    };
    if (reglages.fond === "topo") {
      sources.topo = {
        type: "raster", tiles: ["soest://topo/{z}/{x}/{y}"], tileSize: 512, minzoom: 5, maxzoom: 16,
        bounds: emprise ? emprise.bbox : undefined,
        attribution: "Carte topographique © <a href=\"https://www.bezreg-koeln.nrw.de/geobasis-nrw\">Geobasis NRW</a> (dl-de/zero-2.0)"
      };
    }

    return {
      version: 8,
      glyphs: URL_GLYPHES,
      sprite: new URL("assets/sprites/v4/" + flavorNom, location.href).href,
      sources: sources,
      layers: couches
    };
  }

  function geojsonEmprise() {
    if (!emprise) return { type: "FeatureCollection", features: [] };
    return { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: emprise.contour } };
  }

  /* Point dans le contour de la carte hors ligne (lancer de rayon). */
  function dansEmprise(lon, lat) {
    if (!emprise) return true;
    var b = emprise.bbox;
    if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) return false;
    var c = emprise.contour, dedans = false;
    for (var i = 0, j = c.length - 1; i < c.length; j = i++) {
      var xi = c[i][0], yi = c[i][1], xj = c[j][0], yj = c[j][1];
      if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) dedans = !dedans;
    }
    return dedans;
  }

  // ---------- carte ----------
  carte = new maplibregl.Map({
    container: "carte",
    style: construireStyle(),
    center: VUE_INITIALE.center,
    zoom: VUE_INITIALE.zoom,
    minZoom: 3,
    maxZoom: 20,
    maxPitch: 70,
    attributionControl: false,
    fadeDuration: 150
  });

  carte.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
  // mentions © en haut à droite : le bas de l'écran appartient aux commandes
  carte.addControl(new maplibregl.AttributionControl({ compact: true }), "top-right");
  carte.addControl(new maplibregl.ScaleControl({ unit: "metric", maxWidth: 120 }), "bottom-left");

  /* L'attribution compacte s'ouvre dépliée au premier rendu et masque les
     boutons du bas sur téléphone : on la replie après quelques secondes
     (le bouton ⓘ la rouvre à la demande). */
  setTimeout(function () {
    var attrib = document.querySelector(".maplibregl-ctrl-attrib");
    if (attrib) attrib.classList.remove("maplibregl-compact-show");
  }, 5000);

  /* Sans écouteur « error », MapLibre écrit chaque erreur de tuile dans la
     console ; on filtre les absences attendues (relief hors emprise). */
  carte.on("error", function (ev) {
    var message = (ev && ev.error && ev.error.message) || "";
    if (/tuile absente|AbortError/.test(message)) return;
    console.error("MapLibre :", ev.error || ev);
  });

  /* Pictogrammes référencés par le style Protomaps mais absents du jeu de
     sprites officiel (townhall, hospital, station) : substitut transparent. */
  carte.on("styleimagemissing", function (ev) {
    if (!carte.hasImage(ev.id)) carte.addImage(ev.id, { width: 1, height: 1, data: new Uint8Array(4) });
  });

  /* Les modules posent leurs sources et couches ici : rejoué après chaque
     setStyle (changement de thème, de langue), qui efface tout ce qui n'est
     pas dans le style de base. Les fonctions doivent être idempotentes. */
  carte.on("styledata", function () {
    surStyleFns.forEach(function (fn) { try { fn(carte); } catch (e) { console.error(e); } });
  });

  /* isStyleLoaded() retombe à faux dès qu'une source GeoJSON d'un module se
     charge : le module suivant croirait le style absent et attendrait un
     « styledata » qui ne vient pas. On teste donc la présence des couches,
     signe que le style est analysé et accepte addSource/addLayer. */
  function stylePret() {
    try { var s = carte.getStyle(); return !!(s && s.layers && s.layers.length); } catch (e) { return false; }
  }
  function surStyle(fn) {
    surStyleFns.push(fn);
    if (stylePret()) { try { fn(carte); } catch (e) { console.error(e); } }
  }

  fetch("data/emprise.json").then(function (r) { return r.json(); }).then(function (e) {
    emprise = e;
    var src = carte.getSource("emprise");
    if (src) src.setData(geojsonEmprise());
    // la source topo apprend ses limites : plus de tuiles demandées hors emprise
    if (carte.getSource("topo") && carte.getSource("topo").setTiles) carte.getSource("topo").setTiles(["soest://topo/{z}/{x}/{y}"]);
  }).catch(function () { /* sans emprise, pas de contour : l'app marche quand même */ });

  // ---------- déplacements et marqueur de résultat ----------
  function allerA(lon, lat, zoom) {
    carte.flyTo({ center: [lon, lat], zoom: zoom || Math.max(carte.getZoom(), 15), duration: 900 });
  }

  function marquer(lon, lat) {
    if (marqueur) marqueur.remove();
    if (lon === undefined) { marqueur = null; return; }
    marqueur = new maplibregl.Marker({ color: "#2e7d4f" }).setLngLat([lon, lat]).addTo(carte);
  }

  // ---------- réglages (panneau) ----------
  function ouvrirReglages() {
    var corps = Panneau.ouvrir("Réglages", "", "reglages");
    var el = Panneau.element, inter = Panneau.interrupteur;

    corps.appendChild(el("h3", "", "Fond de carte"));
    corps.appendChild(Panneau.choix([["topo", "Topographique officielle"], ["osm", "OpenStreetMap"]], reglages.fond,
      function (v) { definirReglage("fond", v); },
      "La carte du Land (DTK10/25/50, Geobasis NRW) s'affiche à partir du zoom 10 et reste nette jusqu'au 1:10 000 ; " +
      "OpenStreetMap prend le relais en dessous et hors de l'emprise. Hors ligne, installez le paquet « Carte topographique »."));
    corps.appendChild(inter("Plan piéton net à fort zoom", reglages.pietonAuto !== false, function (v) { definirReglage("pietonAuto", v); },
      "Au-delà du zoom " + ZOOM_PLAN_PIETON + ", la carte topographique n'est plus qu'agrandie : elle laisse place au plan vectoriel, net jusqu'au bout " +
      "(façades, chemins, escaliers, passages). Désactivé, la carte topographique agrandie reste affichée."));

    corps.appendChild(el("h3", "", "Affichage"));
    corps.appendChild(Panneau.choix([["auto", "Thème auto"], ["clair", "Clair"], ["sombre", "Sombre"]], reglages.themeMode,
      function (v) { definirReglage("themeMode", v); },
      "Automatique : sombre du coucher au lever du soleil à Soest, ou quand le téléphone est en mode sombre. " +
      "La carte topographique est alors assombrie ; le fond OpenStreetMap passe en sombre."));
    corps.appendChild(inter("Mode gants", reglages.gants, function (v) { definirReglage("gants", v); },
      "Boutons et textes encore plus grands."));
    corps.appendChild(inter("Noms de lieux en français", reglages.nomsFrancais, function (v) { definirReglage("nomsFrancais", v); },
      "Pour le dézoom (Cologne, Munich…) : autour de Soest, les noms sont les mêmes dans les deux cas."));
    corps.appendChild(inter("Commerces et services", reglages.pois, function (v) { definirReglage("pois", v); },
      "Restaurants, cafés, boutiques, pharmacies… du fond OpenStreetMap."));
    if (window.Sites) {
      corps.appendChild(inter("Lieux et services publics", reglages.sites, function (v) { definirReglage("sites", v); },
        "Musées, églises, châteaux, parcs, mairies, bibliothèques, piscines, hôpitaux, pharmacies… cliquables : descriptif, horaires, téléphone, site, photo."));
    }
    if (window.Pieton) {
      corps.appendChild(inter("Détails pour les piétons", reglages.pieton, function (v) { definirReglage("pieton", v); },
        "Bancs, toilettes, points d'eau, fontaines, distributeurs, parkings, défibrillateurs, escaliers, passages couverts… cliquables à fort zoom."));
    }
    if (window.Marches) {
      corps.appendChild(inter("Marchés de Noël", Marches.visible(), function (v) { Marches.definirVisible(v); },
        "Places des marchés colorées selon qu'ils sont ouverts ou fermés ; affichées d'office pendant la saison."));
    }
    if (window.Transports) {
      corps.appendChild(inter("Arrêts et lignes de transport", reglages.transports, function (v) { definirReglage("transports", v); },
        "Gare, haltes, arrêts de bus et tracés des lignes (OpenStreetMap), avec les lignes desservant chaque arrêt."));
    }
    corps.appendChild(inter("Bâtiments en relief (3D)", reglages.troisD, function (v) { definirReglage("troisD", v); }));
    if (window.Adresses) {
      corps.appendChild(inter("Numéros de maison", reglages.numeros, function (v) { definirReglage("numeros", v); },
        "À fort zoom, si le paquet « Adresses » est installé."));
      corps.appendChild(inter("Recherche en ligne de secours", reglages.enLigne, function (v) { definirReglage("enLigne", v); },
        "Interroge photon.komoot.io (OpenStreetMap) quand le réseau est là : commerces, lieux-dits, adresses hors paquet."));
    }
    corps.appendChild(el("h3", "", "En marchant"));
    corps.appendChild(inter("Carte tournée dans le sens de la marche", reglages.rotationMarche !== false, function (v) { definirReglage("rotationMarche", v); },
      "Pendant un itinéraire et au second appui sur le bouton de position. Désactivé, le nord reste en haut."));
    corps.appendChild(inter("Économie de batterie", reglages.economie, function (v) { definirReglage("economie", v); },
      "Position relevée toutes les 10 secondes au lieu d'en continu ; boussole et carte rafraîchies moins souvent. S'active d'elle-même sous 20 % de batterie."));
    if (window.Relief) {
      corps.appendChild(el("h3", "", "Relief"));
      corps.appendChild(inter("Ombrage du relief", reglages.relief, function (v) { definirReglage("relief", v); },
        "Paquet « Relief » installé, ou réseau disponible."));
      corps.appendChild(inter("Courbes de niveau", reglages.courbes, function (v) { definirReglage("courbes", v); },
        "Tous les 20 m, 10 m à fort zoom ; calculées sur l'appareil. La carte topographique officielle a déjà les siennes."));
      corps.appendChild(inter("Terrain en 3D", reglages.terrain3D, function (v) { definirReglage("terrain3D", v); },
        "Vue inclinée sur le vrai relief (Haarstrang, Arnsberger Wald, vallée de la Möhne)."));
    }

    corps.appendChild(el("h3", "", "Données"));
    var infos = el("p", "note", "Chargement…");
    corps.appendChild(infos);
    Stockage.version().then(function (v) {
      var f = v.paquets.fond || {}, t = v.paquets.topo;
      infos.textContent = "Fond OpenStreetMap du " + (f.osm || "?") + " (" + (f.source || "") + "), " +
        "zoom " + (f.zoom_min || 0) + " à " + (f.zoom_max || 15) + ", " + Math.round((f.taille || 0) / 1e6) + " Mo. " +
        (t ? "Carte topographique DTK (Geobasis NRW) récupérée le " + (t.osm || "?") + ", " + Math.round((t.taille || 0) / 1e6) + " Mo. " : "") +
        "Version de l'application : " + (v.build || "?") + ".";
    }).catch(function () { infos.textContent = "Version des données inconnue (hors ligne ?)."; });
    var actionsDonnees = el("div", "actions");
    actionsDonnees.appendChild(Panneau.bouton("Gérer les cartes hors ligne", function () { Pwa.ouvrirPanneau(); }, "secondaire"));
    if (window.MiseAJour) {
      actionsDonnees.appendChild(Panneau.bouton("Rechercher une mise à jour", function () {
        MiseAJour.verifier(true).then(function (r) {
          Panneau.message({ prete: "Nouvelle version prête : voir le bandeau en haut", "en-cours": "Téléchargement de la nouvelle version…",
                            "a-jour": "L'application est à jour", echec: "Vérification impossible (hors ligne ?)",
                            "sans-service-worker": "Pas de service worker ici", "trop-tot": "Déjà vérifié à l'instant" }[r] || r);
        });
      }, "secondaire"));
    }
    corps.appendChild(actionsDonnees);
    corps.appendChild(el("p", "note", "Fond © les contributeurs OpenStreetMap (ODbL) via Protomaps ; carte topographique © Geobasis NRW (Datenlizenz Deutschland – Zero 2.0). Tout reste sur votre appareil : aucun compte, aucun envoi."));
  }

  var boutonTheme = document.getElementById("btn-theme");
  function majBoutonTheme() {
    var libelle = { auto: "automatique", clair: "clair", sombre: "sombre" }[reglages.themeMode] || "automatique";
    boutonTheme.textContent = reglages.themeMode === "auto" ? "A" : "◐";
    boutonTheme.title = "Thème : " + libelle + " (cliquer pour changer)";
    boutonTheme.setAttribute("aria-label", "Thème : " + libelle + ". Changer de thème.");
  }
  boutonTheme.addEventListener("click", function () {
    var suivant = { auto: "clair", clair: "sombre", sombre: "auto" }[reglages.themeMode] || "auto";
    definirReglage("themeMode", suivant);
    Panneau.message("Thème " + { auto: "automatique", clair: "clair", sombre: "sombre" }[suivant]);
    if (Panneau.estOuvert("reglages")) ouvrirReglages();
  });
  majBoutonTheme();

  // ---------- bouton de fond (en-tête) ----------
  var boutonFond = document.getElementById("btn-fond");
  function majBoutonFond() {
    if (!boutonFond) return;
    var topo = reglages.fond === "topo";
    boutonFond.textContent = topo ? "Topo" : "OSM";
    boutonFond.setAttribute("aria-pressed", topo ? "true" : "false");
    boutonFond.title = topo ? "Fond : carte topographique officielle (cliquer pour OpenStreetMap)" : "Fond : OpenStreetMap (cliquer pour la carte topographique)";
  }
  if (boutonFond) {
    boutonFond.addEventListener("click", function () {
      definirReglage("fond", reglages.fond === "topo" ? "osm" : "topo");
      if (Panneau.estOuvert("reglages")) ouvrirReglages();
    });
    majBoutonFond();
  }

  return {
    instance: function () { return carte; },
    archive: archive,
    reglage: reglage,
    definirReglage: definirReglage,
    themeSombre: themeSombre,
    fondTopo: function () { return reglages.fond === "topo"; },
    ZOOM_PLAN_PIETON: ZOOM_PLAN_PIETON,
    soleilLeve: soleilLeve,
    surStyle: surStyle,
    allerA: allerA,
    marquer: marquer,
    dansEmprise: dansEmprise,
    emprise: function () { return emprise; },
    ouvrirReglages: ouvrirReglages
  };
})();
