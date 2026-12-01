"use strict";
/* Volet unique (fiche, itinéraire, réglages, hors ligne, autour de moi…) et
   messages éphémères. Les modules y écrivent leur contenu dans le corps
   renvoyé par ouvrir() ; ouvrir un autre volet remplace le précédent.

   Accessibilité : le volet est un dialogue non modal (la carte reste
   utilisable) ; à l'ouverture le titre reçoit le focus, à la fermeture il
   retourne au bouton qui l'avait ouvert ; Échap ferme. Les lignes cliquables
   que les modules ajoutent (listes, étapes) deviennent atteignables au clavier
   sans que chaque module ait à s'en soucier. */
var Panneau = (function () {
  var el = document.getElementById("fiche");
  var titre = document.getElementById("fiche-titre");
  var sousTitre = document.getElementById("fiche-sous-titre");
  var corps = document.getElementById("fiche-corps");
  var fermerBtn = document.getElementById("fiche-fermer");
  var zoneMessage = document.getElementById("message");
  var ecouteursFermeture = [], ecouteursOuverture = [];
  var identifiant = null;
  var minuterie = null;
  var retourFocus = null;      // élément à qui rendre le focus à la fermeture

  /* options.langue : langue du titre quand ce n'est pas du français (noms
     allemands des lieux et des marchés), pour les lecteurs d'écran. */
  function ouvrir(t, st, id, options) {
    var dejaOuvert = !el.hidden;
    if (!dejaOuvert) retourFocus = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
    titre.textContent = t || "";
    if (options && options.langue) titre.lang = options.langue; else titre.removeAttribute("lang");
    sousTitre.textContent = st || "";
    sousTitre.hidden = !st;
    corps.textContent = "";
    corps.scrollTop = 0;
    identifiant = id || null;
    el.hidden = false;
    document.body.classList.add("panneau-ouvert");
    // le focus ne quitte pas un champ que l'utilisateur est en train de remplir dans le volet
    if (!(dejaOuvert && el.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName))) {
      try { titre.focus({ preventScroll: true }); } catch (e) { /* vieux navigateurs */ }
    }
    ecouteursOuverture.forEach(function (fn) { try { fn(identifiant); } catch (e) { console.error(e); } });
    return corps;
  }

  function fermer() {
    if (el.hidden) return;
    el.hidden = true;
    document.body.classList.remove("panneau-ouvert");
    var id = identifiant;
    identifiant = null;
    if (retourFocus && document.contains(retourFocus) && retourFocus.offsetParent !== null) {
      try { retourFocus.focus({ preventScroll: true }); } catch (e) { /* rien */ }
    }
    retourFocus = null;
    ecouteursFermeture.forEach(function (fn) { try { fn(id); } catch (e) { console.error(e); } });
  }

  function estOuvert(id) {
    return !el.hidden && (id === undefined || identifiant === id);
  }

  function surFermeture(fn) { ecouteursFermeture.push(fn); }
  function surOuverture(fn) { ecouteursOuverture.push(fn); }

  function message(texte, duree) {
    zoneMessage.textContent = texte;
    zoneMessage.hidden = false;
    clearTimeout(minuterie);
    minuterie = setTimeout(function () { zoneMessage.hidden = true; }, duree || 3500);
  }

  // ---------- petits constructeurs d'interface ----------
  function element(balise, classe, texte) {
    var e = document.createElement(balise);
    if (classe) e.className = classe;
    if (texte !== undefined && texte !== null) e.textContent = texte;
    return e;
  }

  function bouton(texte, onClick, classe) {
    var b = element("button", classe || "", texte);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }

  function interrupteur(libelle, actif, onChange, aide) {
    var ligne = element("label", "interrupteur");
    var case_ = document.createElement("input");
    case_.type = "checkbox";
    case_.setAttribute("role", "switch");
    case_.checked = !!actif;
    case_.addEventListener("change", function () { onChange(case_.checked); });
    var texte = element("span", "", libelle);
    ligne.appendChild(texte);
    if (aide) {
      var petit = element("small", "", aide);
      texte.appendChild(document.createElement("br"));
      texte.appendChild(petit);
    }
    ligne.appendChild(case_);
    return ligne;
  }

  /* Choix exclusif (boutons segmentés) : options = [[valeur, libellé], …]. */
  function choix(options, actuel, onChange, aide) {
    var bloc = element("div", "choix");
    var groupe = element("div", "choix-boutons");
    groupe.setAttribute("role", "group");
    options.forEach(function (o) {
      var b = bouton(o[1], function () {
        Array.prototype.forEach.call(groupe.children, function (x) { x.setAttribute("aria-pressed", "false"); });
        b.setAttribute("aria-pressed", "true");
        onChange(o[0]);
      });
      b.setAttribute("aria-pressed", o[0] === actuel ? "true" : "false");
      groupe.appendChild(b);
    });
    bloc.appendChild(groupe);
    if (aide) bloc.appendChild(element("small", "", aide));
    return bloc;
  }

  // ---------- lignes cliquables : focus et clavier ----------
  /* Les modules posent des écouteurs « click » (ou « mousedown » pour les
     suggestions) sur des <li> : on les rend focalisables et on traduit Entrée
     et Espace en clic. */
  var CLIQUABLES = "ul.liste > li, ol.etapes > li";
  function rendreFocalisables(racine) {
    Array.prototype.forEach.call(racine.querySelectorAll(CLIQUABLES), function (li) {
      if (li.hasAttribute("tabindex") || li.style.cursor === "default" || li.classList.contains("vide")) return;
      li.tabIndex = 0;
      li.setAttribute("role", "button");
    });
  }
  if (window.MutationObserver) {
    new MutationObserver(function () { rendreFocalisables(corps); }).observe(corps, { childList: true, subtree: true });
  }
  corps.addEventListener("keydown", function (ev) {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    var li = ev.target;
    if (!li || li.tagName !== "LI" || li.getAttribute("role") !== "button") return;
    ev.preventDefault();
    if (li.parentNode.classList.contains("suggestions")) li.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    else li.click();
  });

  fermerBtn.addEventListener("click", fermer);
  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape" && !el.hidden) fermer();
  });

  return {
    ouvrir: ouvrir,
    fermer: fermer,
    estOuvert: estOuvert,
    identifiant: function () { return el.hidden ? null : identifiant; },
    surFermeture: surFermeture,
    surOuverture: surOuverture,
    message: message,
    element: element,
    bouton: bouton,
    interrupteur: interrupteur,
    choix: choix
  };
})();
