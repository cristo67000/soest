// Contrastes WCAG des couples texte / fond de l'interface (style.css).
// Usage : node build/test_contrastes.mjs      — code de sortie 1 si un couple passe sous son seuil.
// Seuils AA : 4,5:1 pour le texte courant, 3:1 pour le texte large (≥ 24 px, ou ≥ 18,66 px gras)
// et pour les éléments d'interface non textuels (bordures de champs, pictogrammes).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const css = readFileSync(join(dirname(dirname(fileURLToPath(import.meta.url))), "style.css"), "utf8");

function variables(selecteur) {
  const bloc = new RegExp(selecteur.replace(/[.:]/g, "\\$&") + "\\s*\\{([^}]*)\\}").exec(css);
  const v = {};
  for (const m of bloc[1].matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) v[m[1]] = m[2];
  return v;
}
const clair = variables(":root");
const sombre = { ...clair, ...variables("body.sombre") };

function luminance(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contraste(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

// [libellé, texte, fond, seuil] — une variable s'écrit « --nom », une couleur fixe « #rrggbb »
const COUPLES = [
  ["texte courant", "--texte", "--fond", 4.5],
  ["texte secondaire, notes", "--texte-secondaire", "--fond", 4.5],
  ["texte secondaire sur ligne survolée", "--texte-secondaire", "--survol", 4.5],
  ["bouton principal", "--accent-texte", "--accent", 4.5],
  ["liens, bouton de barre actif", "--accent", "--fond", 4.5],
  ["bouton de barre actif sur son fond", "--accent", "--survol", 4.5],
  ["distance, flèche de guidage, « mes lieux »", "--lieu", "--fond", 4.5],
  ["bouton « recentrer »", "--fond", "--lieu", 4.5],
  ["texte d'alerte", "--danger", "--fond", 4.5],
  ["pastille « ouvert » (marchés)", "#ffffff", "--ouvert", 4.5],
  ["pastille « ferme bientôt »", "#ffffff", "--bientot", 4.5],
  ["pastille « fermé »", "#ffffff", "--ferme", 4.5],
  ["pastille ouvert (lieux publics)", "#ffffff", "#15803d", 4.5],
  ["pastille fermé (lieux publics)", "#ffffff", "#b91c1c", 4.5],
  ["pastille horaires inconnus", "#ffffff", "#4b5563", 4.5],
  ["message éphémère", "#ffffff", "#111111", 4.5],
  ["contour des champs de saisie", "--bordure-champ", "--fond", 3],
  ["anneau de focus", "--focus", "--fond", 3],
  ["interrupteur éteint (piste)", "#767676", "--fond", 3],
  ["interrupteur allumé (piste)", "--accent", "--fond", 3],
];

let echecs = 0;
for (const [nomTheme, v] of [["clair", clair], ["sombre", sombre]]) {
  console.log(`Thème ${nomTheme}`);
  for (const [libelle, texte, fond, seuil] of COUPLES) {
    const a = texte.startsWith("--") ? v[texte.slice(2)] : texte, b = fond.startsWith("--") ? v[fond.slice(2)] : fond;
    const r = contraste(a, b), ok = r >= seuil;
    if (!ok) echecs++;
    console.log(`  ${ok ? "OK    " : "ÉCHEC "} ${r.toFixed(2).padStart(5)}:1 (≥ ${seuil})  ${libelle}  ${a} sur ${b}`);
  }
}
console.log(echecs ? `\n${echecs} couple(s) sous le seuil.` : "\nTous les couples tiennent leur seuil.");
process.exit(echecs ? 1 : 0);
