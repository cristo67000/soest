"use strict";
/* Interface « une main » : barre inférieure, feuille de recherche posée
 * au-dessus du clavier, menu « Plus », « Autour de moi », page de crédits.
 *
 * Les modules gardent leurs volets (Itineraires.ouvrirPanneau, Marches…,
 * Lieux…) ; ce fichier ne fait que les relier aux boutons du bas, marquer le
 * bouton du volet ouvert, et ajouter ce qui n'appartenait à aucun module. */
var Interface = (function () {
  var el = Panneau.element;
  var champ = document.getElementById("champ-recherche");
  var barre = document.getElementById("barre-bas");
  /* volet ouvert → bouton de la barre à marquer */
  var BOUTON_DU_VOLET = {
    itineraire: "chip-itineraire", marches: "chip-marches", marche: "chip-marches",
    lieux: "chip-lieux", lieu: "chip-lieux", "lieu-formulaire": "chip-lieux",
    autour: "barre-autour", plus: "barre-plus", reglages: "barre-plus", horsligne: "barre-plus", credits: "barre-plus"
  };

  // ---------- barre inférieure ----------
  function marquerBouton(idVolet) {
    var actif = idVolet ? BOUTON_DU_VOLET[idVolet] : null;
    Array.prototype.forEach.call(barre.querySelectorAll(".bouton-barre"), function (b) {
      b.setAttribute("aria-pressed", b.id === actif ? "true" : "false");
    });
  }
  Panneau.surOuverture(marquerBouton);
  Panneau.surFermeture(function (idVolet) {
    marquerBouton(null);
    // au clavier, le focus ne doit pas se perdre : il revient au bouton du volet refermé
    var b = idVolet && BOUTON_DU_VOLET[idVolet] ? document.getElementById(BOUTON_DU_VOLET[idVolet]) : null;
    var actif = document.activeElement;      // encore dans le volet qu'on vient de masquer, ou nulle part
    if (b && !b.hidden && (!actif || actif === document.body || document.getElementById("fiche").contains(actif))) {
      try { b.focus({ preventScroll: true }); } catch (e) { /* vieux navigateurs */ }
    }
  });
  marquerBouton(null);

  /* Second appui sur le bouton du volet ouvert : on le referme. En phase de
     capture, donc avant l'écouteur d'ouverture que chaque module a posé. */
  barre.addEventListener("click", function (ev) {
    var b = ev.target.closest ? ev.target.closest(".bouton-barre") : null;
    if (b && b.getAttribute("aria-pressed") === "true") {
      ev.stopImmediatePropagation();
      Panneau.fermer();
    }
  }, true);

  // ---------- recherche ----------
  function ouvrirRecherche() {
    Panneau.fermer();
    document.body.classList.add("recherche-ouverte");
    champ.focus();
    champ.select();
  }
  function fermerRecherche() {
    document.body.classList.remove("recherche-ouverte");
    if (document.activeElement === champ) champ.blur();
  }
  document.getElementById("barre-chercher").addEventListener("click", ouvrirRecherche);
  document.getElementById("recherche-fermer").addEventListener("click", fermerRecherche);
  champ.addEventListener("blur", function () {
    // un toucher hors du champ (carte, résultat choisi) referme la feuille
    setTimeout(function () { if (document.activeElement !== champ) document.body.classList.remove("recherche-ouverte"); }, 250);
  });
  champ.addEventListener("focus", function () { document.body.classList.add("recherche-ouverte"); });

  /* Hauteur masquée par le clavier virtuel, pour poser la feuille de recherche
     juste au-dessus (Safari ne réduit pas la page quand le clavier sort). */
  if (window.visualViewport) {
    var majClavier = function () {
      var v = window.visualViewport;
      var cache = Math.max(0, Math.round(window.innerHeight - v.height - v.offsetTop));
      document.documentElement.style.setProperty("--clavier", (cache > 60 ? cache : 0) + "px");
    };
    window.visualViewport.addEventListener("resize", majClavier);
    window.visualViewport.addEventListener("scroll", majClavier);
  }

  // ---------- menu « Plus » ----------
  function ligne(libelle, detail, action) {
    var b = Panneau.bouton("", action);
    b.appendChild(el("span", "", libelle));
    if (detail) b.appendChild(el("small", "", detail));
    return b;
  }

  function ouvrirPlus() {
    var corps = Panneau.ouvrir("Plus", "", "plus");
    var menu = el("div", "menu-plus");
    if (window.Marches) {
      menu.appendChild(ligne("Marchés de Noël", Marches.resumeEtat ? Marches.resumeEtat() : "", function () { Marches.ouvrirPanneau(); }));
    }
    menu.appendChild(ligne("Cartes hors ligne", document.getElementById("chip-horsligne").textContent, function () { Pwa.ouvrirPanneau(); }));
    if (Navigation.basculerTrace) {
      menu.appendChild(ligne(Navigation.traceEnCours() ? "Arrêter l'enregistrement de la trace" : "Enregistrer ma trace (GPX)", "", function () {
        Navigation.basculerTrace();
        Panneau.fermer();
      }));
    }
    menu.appendChild(ligne("Tous les réglages", "", function () { Carte.ouvrirReglages(); }));
    menu.appendChild(ligne("Crédits, licences, lexique", "", ouvrirCredits));
    corps.appendChild(menu);

    corps.appendChild(el("h3", "", "Carte"));
    corps.appendChild(Panneau.choix([["topo", "Topographique"], ["osm", "OpenStreetMap"]], Carte.reglage("fond"),
      function (v) { Carte.definirReglage("fond", v); }));
    corps.appendChild(Panneau.choix([["auto", "Thème auto"], ["clair", "Clair"], ["sombre", "Sombre"]], Carte.reglage("themeMode"),
      function (v) { Carte.definirReglage("themeMode", v); },
      "Automatique : sombre du coucher au lever du soleil à Soest, ou quand le téléphone est en mode sombre."));

    corps.appendChild(el("h3", "", "En marchant"));
    corps.appendChild(Panneau.interrupteur("Mode gants", Carte.reglage("gants"), function (v) { Carte.definirReglage("gants", v); },
      "Boutons et textes encore plus grands."));
    corps.appendChild(Panneau.interrupteur("Carte tournée dans le sens de la marche", Carte.reglage("rotationMarche") !== false, function (v) { Carte.definirReglage("rotationMarche", v); },
      "Pendant un itinéraire et au second appui sur le bouton de position. Désactivé, le nord reste en haut."));
    corps.appendChild(Panneau.interrupteur("Économie de batterie", Carte.reglage("economie"), function (v) { Carte.definirReglage("economie", v); },
      "Position relevée toutes les 10 secondes au lieu d'en continu, boussole et carte rafraîchies moins souvent. " +
      "S'active d'elle-même sous 20 % de batterie."));
  }
  document.getElementById("barre-plus").addEventListener("click", ouvrirPlus);

  // ---------- autour de moi ----------
  var CLE_AUTOUR = "soest.autour";
  /* pieton : natures de pieton.json ; sites : catégories de sites.json */
  var CATEGORIES = [
    { id: "marches", nom: "Marchés de Noël", marches: true },
    { id: "toilettes", nom: "Toilettes", pieton: ["toilettes"] },
    { id: "restaurants", nom: "Restaurants", pieton: ["restaurant"] },
    { id: "cafes", nom: "Cafés, boulangeries", pieton: ["cafe"] },
    { id: "bars", nom: "Bars", pieton: ["bar"] },
    { id: "dab", nom: "Distributeurs", pieton: ["dab"] },
    { id: "bancs", nom: "Bancs", pieton: ["banc"] },
    { id: "eau", nom: "Eau potable", pieton: ["eau"] },
    { id: "parkings", nom: "Parkings", pieton: ["parking"] },
    { id: "arrets", nom: "Bus, gare, taxis", arrets: true, pieton: ["taxi"] },
    { id: "visites", nom: "À voir", sites: ["musee", "galerie", "chateau", "fortification", "ruines", "culte", "point_de_vue", "attraction", "parc", "office_tourisme", "theatre"] },
    { id: "sante", nom: "Pharmacies, secours", sites: ["pharmacie", "hopital", "clinique"], pieton: ["defibrillateur"] }
  ];

  function etatHoraires(texte) {
    if (!texte || !window.Horaires) return "";
    var e = Horaires.etat(texte);
    return e.etat === "ouvert" ? "ouvert" + (e.texte ? ", " + e.texte : "") : e.etat === "ferme" ? "fermé" + (e.texte ? ", " + e.texte : "") : "";
  }

  /* Tous les candidats d'une catégorie : [{ nom, detail, lon, lat, langue, ouvrir }]. */
  function candidats(cat) {
    var sources = [];
    if (cat.marches && window.Marches) {
      sources.push(Marches.charger().then(function (d) {
        var liste = [];
        d.marches.forEach(function (m, im) {
          var e = Marches.etat(m);
          m.lieux.forEach(function (l, il) {
            liste.push({ nom: l.nom, langue: "de", detail: m.nom + " · " + e.libelle.toLowerCase() + (e.detail ? ", " + e.detail : ""), lon: l.lon, lat: l.lat,
                         ouvrir: function () { Marches.ouvrirFicheLieu(im, il); } });
          });
        });
        return liste;
      }));
    }
    if (cat.pieton && window.Pieton) {
      sources.push(Pieton.charger().then(function (d) {
        return d.liste.filter(function (p) { return cat.pieton.indexOf(p.type) !== -1; }).map(function (p) {
          var t = Pieton.types[p.type], x = p.props, bouts = [];
          if (x.name) bouts.push(t[0]);
          if (x.cuisine) bouts.push(x.cuisine.replace(/_/g, " ").replace(/;/g, ", "));
          if (x.fee) bouts.push(x.fee === "no" ? "gratuit" : x.fee === "yes" ? "payant" : x.fee);
          if (x.wheelchair === "yes") bouts.push("accessible en fauteuil");
          if (x.capacity) bouts.push(x.capacity + " places");
          var horaires = etatHoraires(x.opening_hours);
          if (horaires) bouts.push(horaires);
          return { nom: x.name || t[0], langue: x.name ? "de" : "", detail: bouts.join(" · "), lon: p.lon, lat: p.lat,
                   ouvrir: function () { Pieton.ouvrirFiche(p.i); } };
        });
      }));
    }
    if (cat.sites && window.Sites) {
      sources.push(Sites.charger().then(function (d) {
        var liste = [];
        d.sites.forEach(function (s, i) {
          if (cat.sites.indexOf(s.cat) === -1) return;
          var c = Sites.categories[s.cat], horaires = etatHoraires(s.horaires);
          liste.push({ nom: s.nom, langue: "de", detail: (c ? c[0] : "") + (horaires ? " · " + horaires : ""), lon: s.lon, lat: s.lat,
                       ouvrir: function () { Sites.ouvrirFiche(i); } });
        });
        return liste;
      }));
    }
    if (cat.arrets && window.Transports) {
      sources.push(Transports.charger().then(function (d) {
        return d.arrets.map(function (a, i) {
          return { nom: a[0], langue: "de", detail: (a[3] === "train" ? "Gare" : "Arrêt de bus") + (a[4] && a[4].length ? " · " + a[4].slice(0, 6).join(", ") : ""), lon: a[1], lat: a[2],
                   ouvrir: function () { Transports.ouvrirFicheArret(i); } };
        });
      }));
    }
    return Promise.all(sources.map(function (s) { return s.catch(function () { return []; }); }))
      .then(function (listes) { return [].concat.apply([], listes); });
  }

  /* Les `max` plus proches de (lon, lat) : triés à vol d'oiseau, puis — si le
     graphe piéton est là — reclassés selon la vraie distance à pied. */
  function plusProches(liste, lon, lat, max) {
    var kx = 111320 * Math.cos(lat * Math.PI / 180);
    var proches = liste.map(function (c) { c.vol = Math.hypot((c.lon - lon) * kx, (c.lat - lat) * 111320); return c; })
      .sort(function (a, b) { return a.vol - b.vol; }).slice(0, max + 4);
    if (window.Routage && Routage.pret()) {
      var options = window.Itineraires && Itineraires.options ? { sansEscaliers: Itineraires.options().sansEscaliers } : {};
      proches.forEach(function (c) {
        try { var it = Routage.calculer({ lon: lon, lat: lat }, c, options); c.marche = it.distance + it.approche + it.finale; c.duree = it.duree; }
        catch (e) { c.marche = null; }
      });
      proches.sort(function (a, b) { return (a.marche === null ? a.vol * 1.4 : a.marche) - (b.marche === null ? b.vol * 1.4 : b.marche); });
    }
    return proches.slice(0, max);
  }

  function ouvrirAutour(idCategorie) {
    var corps = Panneau.ouvrir("Autour de moi", "", "autour");
    var choisie = idCategorie;
    if (!choisie) { try { choisie = localStorage.getItem(CLE_AUTOUR); } catch (e) { /* mode privé */ } }
    if (!CATEGORIES.some(function (c) { return c.id === choisie; })) choisie = window.Marches && Marches.enSaison() ? "marches" : "toilettes";

    var origine = el("p", "note", "");
    corps.appendChild(origine);
    var groupe = el("div", "categories");
    groupe.setAttribute("role", "group");
    groupe.setAttribute("aria-label", "Que cherchez-vous ?");
    corps.appendChild(groupe);
    var liste = el("ul", "liste");
    corps.appendChild(liste);
    var pied = el("p", "note", "");
    corps.appendChild(pied);

    function centre() {
      var p = Navigation.position();
      if (p) return { lon: p.lon, lat: p.lat, position: true };
      var c = Carte.instance().getCenter();
      return { lon: c.lng, lat: c.lat, position: false };
    }

    function remplir() {
      var cat = CATEGORIES.filter(function (c) { return c.id === choisie; })[0];
      var ici = centre();
      origine.textContent = ici.position ? "Depuis votre position." : "Position inconnue : distances depuis le centre de la carte.";
      Array.prototype.forEach.call(groupe.children, function (b) {
        b.setAttribute("aria-pressed", b.dataset.id === choisie ? "true" : "false");
        // la rangée défile : la catégorie choisie doit être en vue
        if (b.dataset.id === choisie && b.scrollIntoView) b.scrollIntoView({ block: "nearest", inline: "center" });
      });
      liste.textContent = "";
      var attente = el("li", "", "Recherche…");
      attente.style.cursor = "default";
      liste.appendChild(attente);
      var graphe = window.Routage ? Routage.charger().catch(function () {}) : Promise.resolve();
      Promise.all([candidats(cat), graphe]).then(function (r) {
        if (!Panneau.estOuvert("autour") || choisie !== cat.id) return;
        liste.textContent = "";
        var proches = plusProches(r[0], ici.lon, ici.lat, 10);
        if (!proches.length) {
          var vide = el("li", "", "Rien de connu dans cette catégorie.");
          vide.style.cursor = "default";
          liste.appendChild(vide);
        }
        var aPied = false;
        proches.forEach(function (c) {
          var li = document.createElement("li");
          var texte = el("div", "texte");
          var nom = el("div", "", c.nom);
          if (c.langue) nom.lang = c.langue;
          texte.appendChild(nom);
          if (c.detail) texte.appendChild(el("small", "", c.detail));
          li.appendChild(texte);
          var d = c.marche !== null && c.marche !== undefined ? c.marche : c.vol;
          if (c.marche !== null && c.marche !== undefined) aPied = true;
          li.appendChild(el("span", "distance", Navigation.distanceTexte(d) + (c.duree ? " · " + Math.max(1, Math.round(c.duree / 60)) + " min" : "")));
          li.addEventListener("click", function () { Carte.allerA(c.lon, c.lat, 17.5); Carte.marquer(c.lon, c.lat); c.ouvrir(); });
          liste.appendChild(li);
        });
        pied.textContent = proches.length ? (aPied ? "Distances et durées à pied, calculées sur l'appareil." : "Distances à vol d'oiseau.") +
          " Données OpenStreetMap : un commerce récent peut manquer, des horaires avoir changé." : "";
      });
    }

    CATEGORIES.forEach(function (c) {
      if (c.marches && !window.Marches) return;
      var b = Panneau.bouton(c.nom, function () {
        choisie = c.id;
        try { localStorage.setItem(CLE_AUTOUR, choisie); } catch (e) { /* mode privé */ }
        remplir();
      });
      b.dataset.id = c.id;
      groupe.appendChild(b);
    });
    if (!Navigation.position()) {
      var actions = el("div", "actions");
      actions.appendChild(Panneau.bouton("Me localiser", function () {
        Navigation.positionActuelle().then(function () { if (Panneau.estOuvert("autour")) { actions.remove(); remplir(); } })
          .catch(function (e) { Panneau.message("Position indisponible : " + e.message); });
      }, "primaire"));
      corps.insertBefore(actions, groupe);
    }
    remplir();
  }
  document.getElementById("barre-autour").addEventListener("click", function () { ouvrirAutour(); });

  // ---------- crédits, licences, lexique ----------
  function lien(url, texte) {
    var a = document.createElement("a");
    a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer"; a.textContent = texte;
    return a;
  }
  /* « Texte avec {un lien} » : les accolades entourent le texte du lien. */
  function paragraphe(texte, liens) {
    var p = el("p", "");
    var i = 0;
    texte.split(/\{([^}]+)\}/).forEach(function (bout, rang) {
      if (rang % 2 === 0) p.appendChild(document.createTextNode(bout));
      else p.appendChild(lien(liens[i++], bout));
    });
    return p;
  }

  function ouvrirCredits() {
    var corps = Panneau.ouvrir("Crédits et licences", "D'où viennent les données", "credits");
    corps.appendChild(el("h3", "", "Cartes et données"));
    corps.appendChild(paragraphe("Fond de carte, adresses, itinéraire à pied, détails piétons, transports, lieux publics, contours des places : © les contributeurs {OpenStreetMap}, licence {ODbL}. Tuiles vectorielles {Protomaps}, extrait {Geofabrik}.",
      ["https://www.openstreetmap.org/copyright", "https://opendatacommons.org/licenses/odbl/", "https://protomaps.com", "https://download.geofabrik.de"]));
    corps.appendChild(paragraphe("Carte topographique officielle (DTK) : © {Geobasis NRW}, Datenlizenz Deutschland – Zero – Version 2.0.",
      ["https://www.bezreg-koeln.nrw.de/geobasis-nrw"]));
    corps.appendChild(paragraphe("Relief : Terrain Tiles (Mapzen, hébergés par AWS), d'après EU-DEM © Union européenne, programme Copernicus.", []));
    corps.appendChild(paragraphe("Descriptifs des lieux : {Wikipédia} et Wikidata (CC BY-SA 4.0), article lié depuis chaque fiche. Photos : Wikimedia Commons, auteur et licence indiqués sous chaque image.",
      ["https://fr.wikipedia.org"]));
    corps.appendChild(el("h3", "", "Marchés de Noël"));
    corps.appendChild(paragraphe("Dates et horaires relevés sur les sites des organisateurs — {so-ist-soest.de} (Wirtschaft und Marketing Soest GmbH) et {badsassendorf.de} — à la date indiquée dans chaque fiche. Ils peuvent changer : en cas de doute, la source fait foi. Textes rédigés pour l'application.",
      ["https://www.so-ist-soest.de/de/veranstaltungen/winter/weihnachtsmarkt.php", "https://www.badsassendorf.de/de/neusta-events/weihnachtsmarkt-bad-sassendorf"]));
    corps.appendChild(el("h3", "", "Services en ligne facultatifs"));
    corps.appendChild(paragraphe("Itinéraires vélo et voiture : serveurs publics {Valhalla} (FOSSGIS) et {OSRM}. Recherche de secours : {Photon} (Komoot). Rien d'autre ne quitte l'appareil : ni compte, ni mesure d'audience ; la position n'est envoyée nulle part.",
      ["https://valhalla.openstreetmap.de", "https://project-osrm.org", "https://photon.komoot.io"]));
    corps.appendChild(el("h3", "", "Logiciels et polices"));
    corps.appendChild(paragraphe("{MapLibre GL JS} (BSD 3 clauses), {PMTiles} et styles Protomaps Basemaps (BSD 3 clauses), police Noto Sans (SIL Open Font License 1.1).",
      ["https://maplibre.org", "https://github.com/protomaps/PMTiles"]));

    corps.appendChild(el("h3", "", "Petit lexique des panneaux"));
    corps.appendChild(el("p", "note", "Les noms de lieux restent en allemand, comme sur place. La recherche comprend aussi ces mots en français."));
    var ul = el("ul", "lexique");
    (Recherche.lexique || []).forEach(function (m) {
      var li = document.createElement("li");
      var de = el("b", "", m[1]);
      de.lang = "de";
      li.appendChild(de);
      li.appendChild(document.createTextNode(" : " + m[0]));
      ul.appendChild(li);
    });
    corps.appendChild(ul);
    Stockage.version().then(function (v) {
      corps.appendChild(el("p", "note", "Version de l'application : " + (v.build || "?") + "."));
    }).catch(function () {});
  }

  // ---------- batterie faible : économie d'office, 3D éteinte ----------
  if (navigator.getBattery) {
    navigator.getBattery().then(function (b) {
      function verifier() {
        var faible = !b.charging && b.level <= 0.2;
        if (Navigation.economieAuto) Navigation.economieAuto(faible);
        if (Carte.batterieFaible) Carte.batterieFaible(faible);
      }
      b.addEventListener("levelchange", verifier);
      b.addEventListener("chargingchange", verifier);
      verifier();
    }).catch(function () { /* API absente ou refusée */ });
  }

  return { ouvrirRecherche: ouvrirRecherche, fermerRecherche: fermerRecherche, ouvrirPlus: ouvrirPlus, ouvrirAutour: ouvrirAutour,
           ouvrirCredits: ouvrirCredits, categories: CATEGORIES };
})();
