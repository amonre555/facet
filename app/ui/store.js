// La boutique de Facet : cosmétiques (capes, ailes, badges) et abonnement Facet+.
// C'est un APERÇU : aucun paiement n'est branché, rien n'est débité. On peut essayer
// chaque objet sur le personnage 3D, et « Preview Facet+ » simule l'abonnement.
// Chargé avant main.js : seulement des définitions, utilisées une fois l'app prête.

const STORE_ITEMS = [
  { id: "cape-amethyst", type: "cape", name: "Amethyst Cape", price: 3.99, design: "amethyst", season: true },
  { id: "wings-amethyst", type: "wings", name: "Amethyst Wings", price: 5.99, design: "amethyst", season: true },
  { id: "badge-star", type: "badge", name: "Star Badge", price: 1.49, badge: "star", season: true },
  { id: "cape-nebula", type: "cape", name: "Nebula Cape", price: 3.99, design: "nebula" },
  { id: "cape-ember", type: "cape", name: "Ember Cape", price: 2.99, design: "ember" },
  { id: "cape-mint", type: "cape", name: "Mint Cape", price: 2.99, design: "mint" },
  { id: "cape-founder", type: "cape", name: "Founder Cape", price: 9.99, design: "founder", limited: true },
  { id: "wings-nebula", type: "wings", name: "Nebula Wings", price: 5.99, design: "nebula" },
  { id: "wings-ember", type: "wings", name: "Ember Wings", price: 5.99, design: "ember" },
  { id: "badge-crystal", type: "badge", name: "Crystal Badge", price: 0, badge: "crystal" },
  { id: "badge-heart", type: "badge", name: "Heart Badge", price: 1.49, badge: "heart" },
  { id: "badge-flame", type: "badge", name: "Flame Badge", price: 1.49, badge: "flame" },
  { id: "cape-prism", type: "cape", name: "Prism Cape", plus: true, design: "prism" },
  { id: "wings-prism", type: "wings", name: "Prism Wings", plus: true, design: "prism" },
  { id: "badge-crown", type: "badge", name: "Crown Badge", plus: true, badge: "crown" },
];
const SEASON = { name: "Amethyst Season", price: 9.99, ends: "Ends December 31" };
const PLANS = [
  { id: "month", label: "Monthly", price: 2.99, per: "/ month" },
  { id: "year", label: "Yearly", price: 24.99, per: "/ year", note: "2 months free" },
];

const euro = (n) => `€${n.toFixed(2)}`;
const storeItem = (id) => STORE_ITEMS.find((i) => i.id === id);

// ---------- Textures des capes et ailes (64×32, dessinées pixel par pixel) ----------

const textureCache = new Map();
function capeTexture(design) {
  if (textureCache.has(design)) return textureCache.get(design);
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 32;
  const g = c.getContext("2d");
  const px = (color, x, y, w = 1, h = 1) => ((g.fillStyle = color), g.fillRect(x, y, w, h));
  const vertical = (top, bottom) => {
    const grad = g.createLinearGradient(0, 0, 0, 32);
    grad.addColorStop(0, top);
    grad.addColorStop(1, bottom);
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 32);
  };
  let seed = design.length * 97;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  // emblème : petit cristal au centre des deux faces de la cape (x 1-11 et 12-22)
  const crystal = (light, mid, dark) => {
    for (const ox of [1, 12]) {
      const cx = ox + 4, cy = 6;
      px(light, cx, cy, 2, 1);
      px(light, cx - 1, cy + 1, 4, 1);
      px(mid, cx - 1, cy + 2, 2, 2);
      px(dark, cx + 1, cy + 2, 2, 2);
      px(mid, cx, cy + 4, 2, 1);
    }
  };
  switch (design) {
    case "amethyst":
      vertical("#c4bef4", "#3c3489");
      for (let i = 0; i < 40; i++) px("rgba(255,255,255,.18)", Math.floor(rand() * 64), Math.floor(rand() * 32));
      crystal("#ffffff", "#e6e2ff", "#9e96ec");
      break;
    case "nebula":
      vertical("#141a4a", "#05061a");
      for (let i = 0; i < 70; i++) px(["#ffffff", "#9ec5ff", "#f7a8e8", "#c4bef4"][i % 4], Math.floor(rand() * 64), Math.floor(rand() * 32));
      px("#f7a8e8", 5, 10, 2, 2);
      px("#f7a8e8", 16, 10, 2, 2);
      break;
    case "ember":
      vertical("#2a0b07", "#ff7a3d");
      for (let x = 0; x < 64; x++) {
        const h = 4 + Math.floor(rand() * 9);
        px(x % 3 ? "#ffb347" : "#ffd27a", x, 32 - h, 1, h);
      }
      break;
    case "mint":
      vertical("#0f3b33", "#16584a");
      for (let x = -32; x < 64; x += 6) for (let y = 0; y < 32; y++) px("#5fe08f", x + y, y, 2, 1);
      crystal("#eafff3", "#b5f5cf", "#5fe08f");
      break;
    case "prism":
      ["#ff9ac2", "#ffc58a", "#fff09a", "#a8f0c0", "#9ed4ff", "#c4bef4"].forEach((col, i) => px(col, 0, i * 6, 64, 6));
      crystal("#ffffff", "#f1efff", "#c4bef4");
      break;
    case "founder":
      vertical("#16151f", "#0a0a0e");
      for (const ox of [0, 11]) {
        px("#d9b45a", ox, 0, 12, 1);
        px("#d9b45a", ox, 17, 12, 1);
        px("#d9b45a", ox, 0, 1, 18);
        px("#d9b45a", ox + 11, 0, 1, 18);
      }
      crystal("#fff3c4", "#e8c56a", "#a7822c");
      break;
  }
  const url = c.toDataURL();
  textureCache.set(design, { canvas: c, url });
  return textureCache.get(design);
}

/** Vignette d'une cape ou d'ailes : la face visible de la cape, agrandie sans flou. */
function capeThumb(design, wings) {
  const src = capeTexture(design).canvas;
  const c = el("canvas", { class: `cape-thumb${wings ? " wings" : ""}`, width: 60, height: 96 });
  const g = c.getContext("2d");
  g.imageSmoothingEnabled = false;
  g.drawImage(src, 1, 1, 10, 16, 0, 0, 60, 96);
  return c;
}

// ---------- Badges (à côté du pseudo) ----------

const BADGES = {
  crystal: { color: "#c4bef4", path: "M12 2 20 7v10l-8 5-8-5V7z", inner: "M12 2v20M4 7l8 5 8-5" },
  star: { color: "#ffd27a", path: "M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4 6.1 20.5l1.2-6.5L2.5 9.4l6.6-.9z" },
  heart: { color: "#ff8fb1", path: "M12 20.5S3.5 15.2 3.5 9.1A4.4 4.4 0 0 1 12 7a4.4 4.4 0 0 1 8.5 2.1c0 6.1-8.5 11.4-8.5 11.4z" },
  flame: { color: "#ff9a4d", path: "M12 2.5c.8 3.5 5.5 5.8 5.5 10.6A5.5 5.5 0 0 1 12 18.6a5.5 5.5 0 0 1-5.5-5.5c0-2.6 1.5-4 2.5-5 .3 1.6 1 2.6 2 3.1.2-3.6.1-6.3 1-8.7z" },
  crown: { color: "#ffd27a", path: "M3.5 8l4.3 4 4.2-7 4.2 7 4.3-4-1.8 10.5H5.3z" },
};

function badgeIcon(name, cls = "badge-icon") {
  const b = BADGES[name];
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", cls);
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
  p.setAttribute("d", b.path);
  p.setAttribute("fill", b.color);
  svg.append(p);
  if (b.inner) {
    const q = document.createElementNS("http://www.w3.org/2000/svg", "path");
    q.setAttribute("d", b.inner);
    q.setAttribute("fill", "none");
    q.setAttribute("stroke", "rgba(40,30,110,.45)");
    q.setAttribute("stroke-width", "1.2");
    svg.append(q);
  }
  return svg;
}

// ---------- Ce que le joueur possède et porte ----------

const shop = { filter: "all", trying: null, viewer: null };

/** Les cosmétiques portés, gardés entre deux lancements. Le badge cristal est offert à tous. */
function cosmetics() {
  settings.cosmetics ??= { back: null, badge: "badge-crystal" };
  return settings.cosmetics;
}
const hasPlus = () => !!settings.previewPlus;
const owns = (item) => item.price === 0 || (item.plus && hasPlus());

/** Pseudo + badge porté, pour les étiquettes au-dessus des personnages. */
function nameTag(node, name, badgeId = cosmetics().badge) {
  const item = badgeId && storeItem(badgeId);
  const usable = item && owns(item);
  node.replaceChildren(...(usable ? [badgeIcon(item.badge, "tag-badge")] : []), name);
}

/** Met les cosmétiques portés sur le personnage de l'accueil. */
function applyCosmetics() {
  const back = cosmetics().back && storeItem(cosmetics().back);
  if (state.player) {
    if (back && owns(back)) state.player.setEquipped(capeTexture(back.design).url, back.type === "wings");
    else state.player.setEquipped(null);
  }
  if ($("hero-name")) nameTag($("hero-name"), playerName());
  $("sponsor").hidden = hasPlus() || !!shop.sponsorClosed;
}

function equip(item) {
  const c = cosmetics();
  if (item.type === "badge") c.badge = c.badge === item.id ? null : item.id;
  else c.back = c.back === item.id ? null : item.id;
  save();
  applyCosmetics();
  renderStore();
  toast(isEquipped(item) ? `${item.name} equipped` : `${item.name} removed`);
}
const isEquipped = (item) => (item.type === "badge" ? cosmetics().badge : cosmetics().back) === item.id;

// ---------- Aperçu 3D de la boutique ----------

function ensureStoreViewer() {
  if (shop.viewer) return shop.viewer;
  const canvas = $("store-3d");
  const box = canvas.parentElement;
  const v = new skinview3d.SkinViewer({ canvas, width: box.clientWidth || 300, height: box.clientHeight || 400, skin: state.skin?.url || FacetSkin.facetSkin() });
  v.fov = 38;
  v.zoom = 0.78;
  v.camera.position.y = 6;
  v.globalLight.intensity = 2.4;
  v.cameraLight.intensity = 0.9;
  v.controls.enableZoom = false;
  v.controls.enablePan = false;
  v.autoRotate = true;
  v.autoRotateSpeed = 0.7;
  v.animation = new skinview3d.IdleAnimation();
  new ResizeObserver(() => {
    if (box.clientWidth && box.clientHeight) (v.width = box.clientWidth), (v.height = box.clientHeight);
  }).observe(box);
  // on tourne le personnage à la souris ; la rotation automatique reprend toute seule
  canvas.addEventListener("pointerdown", () => (v.autoRotate = false));
  canvas.addEventListener("pointerup", () => setTimeout(() => (v.autoRotate = true), 2500));
  shop.viewer = v;
  return v;
}

/** Ce que montre l'aperçu : l'objet essayé, sinon ce que le joueur porte. */
function renderPreview() {
  const v = ensureStoreViewer();
  if (state.skin?.url) v.loadSkin(state.skin.url, { model: state.skin.slim ? "slim" : "default" });
  const trying = shop.trying && storeItem(shop.trying);
  const backId = trying && trying.type !== "badge" ? trying.id : cosmetics().back;
  const back = backId && storeItem(backId);
  const showBack = back && (owns(back) || back === trying);
  if (showBack) v.loadCape(capeTexture(back.design).url, { backEquipment: back.type === "wings" ? "elytra" : "cape" });
  else if (state.skin?.cape) v.loadCape(state.skin.cape);
  else v.resetCape();
  const badgeId = trying?.type === "badge" ? trying.id : cosmetics().badge;
  const badge = badgeId && storeItem(badgeId);
  $("store-name").replaceChildren(...(badge && (owns(badge) || badge === trying) ? [badgeIcon(badge.badge, "tag-badge")] : []), playerName());
  $("store-trying").replaceChildren(
    trying
      ? el("span", {}, "Trying on ", el("strong", {}, trying.name), " ", el("button", { class: "link", onclick: () => tryOn(null) }, "Reset"))
      : el("span", { class: "muted" }, "Click an item to try it on. Drag to turn."),
  );
}

function tryOn(id) {
  shop.trying = id;
  renderPreview();
  renderStore();
}

/** La page Boutique devient visible ou se cache : on ne fait tourner la 3D que quand on la regarde. */
function storeShown(visible) {
  if (!visible) {
    if (shop.viewer) shop.viewer.renderPaused = true;
    return;
  }
  ensureStoreViewer().renderPaused = false;
  renderPreview();
  renderStore();
}

// ---------- Catalogue ----------

function itemThumb(item) {
  if (item.type === "badge") return el("div", { class: "item-thumb badge-thumb" }, badgeIcon(item.badge, "big-badge"));
  return el("div", { class: "item-thumb" }, capeThumb(item.design, item.type === "wings"), item.type === "wings" ? el("span", { class: "wings-mark" }, "Wings") : null);
}

function itemAction(item) {
  if (owns(item)) {
    return el("button", { class: `btn small ${isEquipped(item) ? "is-installed" : "btn-light"}`, onclick: (e) => (e.stopPropagation(), equip(item)) },
      isEquipped(item) ? "Equipped" : "Equip");
  }
  if (item.plus) return el("button", { class: "btn small btn-plus", onclick: (e) => (e.stopPropagation(), scrollToPlus()) }, "Get Facet+");
  return el("button", { class: "btn small btn-light", onclick: (e) => (e.stopPropagation(), checkout({ title: item.name, price: item.price, kind: "item" })) }, euro(item.price));
}

function itemCard(item) {
  const tags = [];
  if (item.plus) tags.push(el("span", { class: "tag-mini plus" }, "Facet+"));
  if (item.limited) tags.push(el("span", { class: "tag-mini manual" }, "Limited"));
  if (item.price === 0) tags.push(el("span", { class: "tag-mini release" }, "Free"));
  return el(
    "article",
    {
      class: `store-item${shop.trying === item.id ? " trying" : ""}${isEquipped(item) && owns(item) ? " equipped" : ""}`,
      onclick: () => tryOn(shop.trying === item.id ? null : item.id),
      title: "Try it on",
    },
    itemThumb(item),
    el("div", { class: "item-info" }, el("strong", {}, item.name), el("div", { class: "item-tags" }, ...tags, el("span", { class: "muted small" }, item.type === "badge" ? "Badge" : item.type === "wings" ? "Wings" : "Cape"))),
    itemAction(item),
  );
}

function renderStore() {
  if ($("page-store").hidden) return;
  for (const b of document.querySelectorAll("[data-shop]")) b.setAttribute("aria-pressed", String(b.dataset.shop === shop.filter));
  const list = STORE_ITEMS.filter((i) =>
    shop.filter === "all" ? !i.season : shop.filter === "plus" ? i.plus : i.type === shop.filter && !i.season,
  );
  $("store-grid").replaceChildren(...list.map(itemCard));

  // la collection du moment : les 3 objets ensemble, moins cher
  const season = STORE_ITEMS.filter((i) => i.season);
  const full = season.reduce((s, i) => s + i.price, 0);
  $("season-items").replaceChildren(...season.map(itemCard));
  $("season-buy").replaceChildren(
    el("span", { class: "old-price" }, euro(full)),
    el("button", { class: "btn btn-facet", onclick: () => checkout({ title: `${SEASON.name} bundle`, price: SEASON.price, kind: "bundle" }) }, `Get all 3 · ${euro(SEASON.price)}`),
  );

  // Facet+
  $("plus-plans").replaceChildren(
    ...PLANS.map((p) =>
      el(
        "div",
        { class: `plan${p.note ? " best" : ""}` },
        el("span", { class: "muted small" }, p.label),
        el("strong", {}, euro(p.price), el("small", {}, ` ${p.per}`)),
        p.note ? el("span", { class: "tag-mini release" }, p.note) : el("span", { class: "tag-mini" }, "Cancel anytime"),
        el("button", { class: "btn btn-plus", onclick: () => checkout({ title: `Facet+ ${p.label}`, price: p.price, kind: "plan", per: p.per }) }, hasPlus() ? "Current plan (preview)" : "Subscribe"),
      ),
    ),
  );
  $("plus-preview").textContent = hasPlus() ? "Stop previewing Facet+" : "Preview Facet+ (demo)";
  $("plus-state").hidden = !hasPlus();
}

/** Descend jusqu'à Facet+ en ne faisant défiler que la zone des pages (scrollIntoView bougerait toute la fenêtre). */
function scrollToPlus() {
  const pages = $("pages");
  const top = $("store-plus").getBoundingClientRect().top - pages.getBoundingClientRect().top + pages.scrollTop - 12;
  pages.scrollTo({ top, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

/** Paiement : pas encore branché. La fenêtre montre ce que l'achat contiendrait, sans rien débiter. */
function checkout({ title, price, kind, per = "" }) {
  $("checkout-title").textContent = title;
  $("checkout-price").textContent = `${euro(price)}${per ? ` ${per}` : ""}`;
  $("checkout-note").textContent =
    kind === "plan"
      ? "Facet+ renews automatically and can be cancelled at any time from Settings."
      : "Cosmetics are tied to your account. They show in Facet now, and in game once the Facet mod is out.";
  $("checkout-modal").hidden = false;
}

for (const b of document.querySelectorAll("[data-shop]")) {
  b.onclick = () => {
    shop.filter = b.dataset.shop;
    renderStore();
    stagger($("store-grid"));
  };
}
document.getElementById("checkout-close").onclick = () => (document.getElementById("checkout-modal").hidden = true);
document.getElementById("plus-preview").onclick = () => {
  settings.previewPlus = !settings.previewPlus;
  save();
  applyCosmetics();
  renderPreview();
  renderStore();
  toast(settings.previewPlus ? "Facet+ preview on: Facet+ items unlocked, sponsored spot hidden" : "Facet+ preview off");
};
document.getElementById("sponsor-close").onclick = () => {
  shop.sponsorClosed = true; // seulement jusqu'au prochain lancement
  document.getElementById("sponsor").hidden = true;
};
document.getElementById("sponsor-plus").onclick = () => {
  showPage("store");
  setTimeout(scrollToPlus, 350);
};
