// Interface de Pioche. Parle au Rust via `invoke` (commandes) et `listen` (événements).
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);
const P = window.Pixel;

const CATEGORIES = [
  ["optimization", "Optimisation"],
  ["utility", "Utilitaire"],
  ["decoration", "Décoration"],
  ["adventure", "Aventure"],
  ["technology", "Technologie"],
  ["magic", "Magie"],
  ["storage", "Stockage"],
  ["worldgen", "Génération"],
  ["mobs", "Créatures"],
  ["equipment", "Équipement"],
  ["food", "Nourriture"],
  ["transportation", "Transport"],
];
const CAT_LABEL = Object.fromEntries(CATEGORIES);

// ---------- Réglages (gardés entre deux lancements) ----------

const saved = JSON.parse(localStorage.getItem("pioche.settings") || localStorage.getItem("settings") || "{}");
const settings = {
  version: saved.version ?? null,
  snapshots: saved.snapshots ?? false,
  loader: saved.loader ?? "fabric",
  mods: saved.mods ?? null, // rempli avec le pack par défaut au démarrage
  ram: saved.ram ?? 4096,
  pseudo: saved.pseudo ?? "Joueur",
  page: saved.page ?? "play",
};
const save = () => localStorage.setItem("pioche.settings", JSON.stringify(settings));

const state = {
  versions: null,
  account: null, // pseudo Microsoft si connecté
  busy: false,
  details: new Map(), // slug -> infos Modrinth
  view: "discover",
  query: "",
  category: null,
  sort: "relevance",
  hits: [],
  total: 0,
  searchSeq: 0,
};

// ---------- Petits sprites dessinés à la main ----------

function sprite(rows, palette, size = 64) {
  const c = document.createElement("canvas");
  c.width = rows[0].length;
  c.height = rows.length;
  const ctx = c.getContext("2d");
  rows.forEach((row, y) =>
    [...row].forEach((ch, x) => {
      if (ch === ".") return;
      ctx.fillStyle = palette[ch];
      ctx.fillRect(x, y, 1, 1);
    }),
  );
  const out = document.createElement("canvas");
  out.width = out.height = size;
  const o = out.getContext("2d");
  o.imageSmoothingEnabled = false;
  o.drawImage(c, 0, 0, size, size);
  return `url(${out.toDataURL()})`;
}

function installSprites() {
  const root = document.documentElement.style;
  // Motte de terre avec de l'herbe, version Pioche
  root.setProperty(
    "--icon-grass",
    sprite(
      ["gGgGGgGg", "GgGggGgG", "gdGgdGgd", "dddgdddd", "dDdddDdd", "ddDddddD", "dddDdDdd", "DdddddDd"],
      { g: "#6cc44c", G: "#8fe06a", d: "#8d6346", D: "#6a4931" },
    ),
  );
  // Fil et aiguille : le « tissu » de Fabric
  root.setProperty(
    "--icon-fabric",
    sprite(
      ["..wwww..", ".wWWWWw.", "wWwWwWWw", "wWWwWwWw", "wwWWwWWw", "wWwWWwWw", ".wWWWWw.", "..wwww.."],
      { w: "#d9c7a8", W: "#f4e9d2" },
    ),
  );
  // Loupe
  root.setProperty(
    "--icon-search",
    sprite(
      [".ooo....", "o...o...", "o...o...", "o...o...", ".ooo.o..", ".....oo.", "......oo", "........"],
      { o: "#a99cc9" },
      36,
    ),
  );
  root.setProperty("--tex-night", P.texture(["#160f2a", "#170f2c", "#150e28", "#18102e"], 32, 3));
  root.setProperty("--tex-stone-dark", P.texture(["#1f1638", "#21183c", "#1c1434", "#231a40"], 32, 5));
  root.setProperty("--tex-panel", P.texture(["#2a2046", "#2c2249", "#281e43", "#2e234c"], 32, 7));
  root.setProperty("--tex-stone", P.texture(["#4a3f68", "#4f436e", "#463b63", "#54487a"], 16, 9));
}

// ---------- Utilitaires ----------

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined) e.setAttribute(k, v);
  }
  for (const c of children) if (c !== null && c !== undefined) e.append(c);
  return e;
}

function formatCount(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(".", ",")} M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} k`;
  return String(n);
}

let toastTimer;
function toast(msg) {
  $("toast").textContent = msg;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 2600);
}

const playerName = () => state.account || settings.pseudo || "Joueur";

// ---------- Navigation ----------

let scene;
function showPage(page) {
  settings.page = page;
  save();
  for (const t of document.querySelectorAll(".tab")) t.setAttribute("aria-selected", String(t.dataset.page === page));
  for (const p of document.querySelectorAll(".page")) p.hidden = p.id !== `page-${page}`;
  if (page === "play") scene?.start();
  else scene?.stop();
  if (page === "mods") renderMods();
}

// ---------- Accueil ----------

function greeting() {
  const h = new Date().getHours();
  const hello = h < 6 ? "Bonne nuit" : h < 18 ? "Salut" : "Bonsoir";
  return `${hello}, ${playerName()} !`;
}

function renderHero() {
  P.set($("hero-version"), settings.version ?? "...", { scale: 9, shadow: "rgba(10,6,22,.7)" });
  $("greeting").textContent = greeting();
  const fabric = settings.loader === "fabric";
  $("hero-loader").textContent = fabric ? "FABRIC" : "VANILLA";
  $("hero-loader").className = fabric ? "badge" : "badge green";
  $("hero-mods").hidden = !fabric;
  $("hero-mods").textContent = `${settings.mods.length} MODS`;
  $("hero-ram").textContent = `${(settings.ram / 1024).toFixed(1).replace(".", ",")} GO DE MÉMOIRE`;
  scene?.setSeed(`${settings.version}-${settings.loader}`);
  renderPlaybar();
}

function renderVersions() {
  if (!state.versions) return;
  const select = $("version");
  const list = state.versions.versions.filter(
    (v) => v.kind === "release" || (settings.snapshots && v.kind === "snapshot"),
  );
  select.replaceChildren(
    ...list.map((v) =>
      el("option", { value: v.id }, v.id === state.versions.latest_release ? `${v.id}  (dernière)` : v.id),
    ),
  );
  if (!list.some((v) => v.id === settings.version)) settings.version = state.versions.latest_release;
  select.value = settings.version;
  renderHero();
}

function renderLoader() {
  for (const b of document.querySelectorAll(".loader-tile"))
    b.setAttribute("aria-checked", String(b.dataset.loader === settings.loader));
  $("vanilla-banner").hidden = settings.loader === "fabric";
  renderHero();
  renderStrip();
}

function renderStrip() {
  const strip = $("mod-strip");
  if (settings.loader !== "fabric") {
    strip.replaceChildren(el("span", { class: "empty" }, "Mode Vanilla : aucun mod."));
    return;
  }
  if (!settings.mods.length) {
    strip.replaceChildren(el("span", { class: "empty" }, "Aucun mod pour l'instant."));
    return;
  }
  const shown = settings.mods.slice(0, 7);
  const items = shown.map((slug) => {
    const d = state.details.get(slug);
    return el("img", { src: d?.icon_url || P.blockIcon(slug), alt: d?.title || slug, title: d?.title || slug });
  });
  if (settings.mods.length > shown.length) items.push(el("span", { class: "more-count" }, `+${settings.mods.length - shown.length}`));
  strip.replaceChildren(...items);
}

async function loadDetails(slugs) {
  const missing = slugs.filter((s) => !state.details.has(s));
  if (!missing.length) return;
  try {
    for (const d of await invoke("mod_details", { slugs: missing })) state.details.set(d.slug, d);
  } catch (e) {
    console.warn(e);
  }
}

// ---------- Mods ----------

function setInstalled(slug, on) {
  if (on && !settings.mods.includes(slug)) settings.mods.push(slug);
  if (!on) settings.mods = settings.mods.filter((m) => m !== slug);
  if (on && settings.loader !== "fabric") {
    settings.loader = "fabric";
    renderLoader();
    toast("Mode Fabric activé pour utiliser les mods");
  }
  save();
  $("installed-count").textContent = `(${settings.mods.length})`;
  renderHero();
  renderStrip();
}

function modCard(m) {
  const installed = settings.mods.includes(m.slug);
  const btn = el(
    "button",
    { class: `btn small ${installed ? "btn-stone" : "btn-green"}` },
    installed ? "Installé ✓" : "Installer",
  );
  btn.addEventListener("mouseenter", () => installed && (btn.textContent = "Retirer"));
  btn.addEventListener("mouseleave", () => installed && (btn.textContent = "Installé ✓"));
  btn.addEventListener("click", () => {
    setInstalled(m.slug, !installed);
    toast(installed ? `${m.title} retiré` : `${m.title} ajouté`);
    renderMods(false);
  });
  const tags = (m.categories || [])
    .filter((c) => CAT_LABEL[c])
    .slice(0, 3)
    .map((c) => el("span", { class: "tag" }, CAT_LABEL[c]));
  return el(
    "article",
    { class: `mod-card${installed ? " installed" : ""}` },
    el("img", {
      class: "mod-icon",
      src: m.icon_url || P.blockIcon(m.slug),
      alt: "",
      loading: "lazy",
      onerror: (e) => (e.target.src = P.blockIcon(m.slug)),
    }),
    el(
      "div",
      { class: "mod-body" },
      el("h3", {}, m.title, m.author ? el("span", { class: "by" }, `par ${m.author}`) : null),
      el("p", {}, m.description),
      el("div", { class: "mod-meta" }, el("span", { class: "dl" }, `⬇ ${formatCount(m.downloads)}`), ...tags),
    ),
    btn,
  );
}

function renderCategories() {
  $("categories").replaceChildren(
    ...CATEGORIES.map(([id, label]) =>
      el(
        "button",
        {
          class: "cat",
          "aria-pressed": String(state.category === id),
          onclick: () => {
            state.category = state.category === id ? null : id;
            renderCategories();
            search(true);
          },
        },
        label,
      ),
    ),
  );
}

async function search(reset) {
  if (!settings.version) return;
  const seq = ++state.searchSeq;
  if (reset) {
    state.hits = [];
    $("mod-grid").replaceChildren(...Array.from({ length: 6 }, () => el("div", { class: "skeleton" })));
    $("load-more").hidden = true;
  }
  try {
    const res = await invoke("search_mods", {
      query: state.query,
      game: settings.version,
      category: state.category,
      sort: state.sort,
      offset: state.hits.length,
    });
    if (seq !== state.searchSeq) return; // une recherche plus récente est partie entre-temps
    for (const h of res.hits) state.details.set(h.slug, h);
    state.hits = reset ? res.hits : state.hits.concat(res.hits);
    state.total = res.total;
    renderMods(false);
  } catch (e) {
    if (seq !== state.searchSeq) return;
    $("mod-grid").replaceChildren(el("p", { class: "empty-state" }, `Impossible de joindre Modrinth : ${e}`));
  }
}

async function renderMods(fetch = true) {
  for (const b of document.querySelectorAll("[data-view]")) b.setAttribute("aria-selected", String(b.dataset.view === state.view));
  $("installed-count").textContent = `(${settings.mods.length})`;
  $("categories").hidden = state.view !== "discover";
  $("mod-sort").hidden = state.view !== "discover";
  const grid = $("mod-grid");

  if (state.view === "installed") {
    $("load-more").hidden = true;
    $("results-info").replaceChildren(
      `${settings.mods.length} mod(s) seront installés au lancement de ${settings.version}. Les dépendances sont ajoutées automatiquement. `,
      el("button", { class: "link", onclick: resetPack }, "Remettre le pack d'optimisation"),
    );
    await loadDetails(settings.mods);
    const list = settings.mods.map((s) => state.details.get(s) || { slug: s, title: s, description: "", downloads: 0, categories: [] });
    grid.replaceChildren(
      ...(list.length ? list.map(modCard) : [el("p", { class: "empty-state" }, "Aucun mod. Va dans « Découvrir » pour en ajouter.")]),
    );
    renderStrip();
    return;
  }

  if (fetch) return search(true);
  $("results-info").textContent = state.total
    ? `${formatCount(state.total)} mods compatibles avec Fabric ${settings.version}`
    : "";
  grid.replaceChildren(
    ...(state.hits.length
      ? state.hits.map(modCard)
      : [el("p", { class: "empty-state" }, "Aucun mod trouvé pour cette recherche.")]),
  );
  $("load-more").hidden = state.hits.length >= state.total;
}

async function resetPack() {
  settings.mods = await invoke("perf_pack");
  save();
  renderHero();
  renderMods();
  toast("Pack d'optimisation remis");
}

// ---------- Compte ----------

function renderAccount() {
  const name = playerName();
  const avatar = P.avatar(name);
  $("chip-avatar").src = avatar;
  $("settings-avatar").src = avatar;
  $("bar-avatar").src = avatar;
  $("chip-name").textContent = name;
  $("chip-kind").textContent = state.account ? "Microsoft" : "Hors-ligne";
  $("account-offline").hidden = !!state.account;
  $("account-ms").hidden = !state.account;
  $("ms-name").textContent = state.account || "";
  $("login").hidden = !!state.account;
  $("logout").hidden = !state.account;
  renderHero();
}

// ---------- Mémoire ----------

function renderRam() {
  $("ram").value = settings.ram;
  P.set($("ram-px"), `${(settings.ram / 1024).toFixed(1).replace(".", ",")} GO`, { scale: 4, color: "#8fe06a" });
  for (const b of $("ram-presets").children) b.classList.toggle("btn-green", Number(b.dataset.mb) === settings.ram);
  renderHero();
}

// ---------- Barre JOUER ----------

const XP_SEGMENTS = 24;
function setProgress(fraction) {
  const on = Math.round(Math.max(0, Math.min(1, fraction)) * XP_SEGMENTS);
  [...$("xp").children].forEach((s, i) => s.classList.toggle("on", i < on));
}

function setStatus(text, isError = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", isError);
}

function setPlayLabel(text) {
  P.set($("play-label"), text, { scale: 4, color: "#ffffff", shadow: "rgba(16,38,10,.6)" });
}

function renderPlaybar() {
  $("bar-title").textContent = `${settings.version ?? "…"} · ${settings.loader === "fabric" ? "Fabric" : "Vanilla"}`;
  $("bar-sub").textContent =
    settings.loader === "fabric" ? `${settings.mods.length} mods · ${playerName()}` : playerName();
}

function setBusy(busy, label = "JOUER") {
  state.busy = busy;
  $("play").disabled = busy && label !== "EN JEU";
  $("play").classList.toggle("running", label === "EN JEU");
  setPlayLabel(label);
}

function log(line) {
  const l = $("log");
  l.textContent += line + "\n";
  l.scrollTop = l.scrollHeight;
}

// ---------- Événements venant du Rust ----------

listen("launcher", ({ payload: e }) => {
  switch (e.type) {
    case "log":
      setStatus(e.message);
      log(e.message);
      break;
    case "progress":
      setStatus(`${e.label} : ${e.done} / ${e.total}`);
      setProgress(e.done / e.total);
      if (e.done === e.total) log(`${e.label} : ${e.total} fichiers`);
      break;
    case "device_code":
      $("login-code").textContent = e.code;
      $("login-url").textContent = e.url;
      $("login-modal").hidden = false;
      break;
    case "started":
      setProgress(1);
      setStatus("Bonne partie !");
      setBusy(true, "EN JEU");
      break;
  }
});

// ---------- Actions ----------

$("play").onclick = async () => {
  if (state.busy) return;
  setBusy(true, "...");
  setProgress(0);
  $("log").textContent = "";
  try {
    await invoke("play", {
      opts: {
        version: settings.version,
        fabric: settings.loader === "fabric",
        mods: settings.mods,
        ram_mb: settings.ram,
        offline_name: state.account ? null : settings.pseudo || "Joueur",
      },
    });
    setStatus("Prêt à jouer");
  } catch (err) {
    setStatus(String(err), true);
    log(`ERREUR : ${err}`);
  } finally {
    setBusy(false);
    setProgress(0);
  }
};

for (const t of document.querySelectorAll(".tab")) t.onclick = () => showPage(t.dataset.page);
for (const b of document.querySelectorAll("[data-goto]")) b.onclick = () => showPage(b.dataset.goto);
$("account-chip").onclick = () => showPage("settings");

$("version").onchange = (e) => {
  settings.version = e.target.value;
  save();
  renderHero();
  state.hits = [];
};

$("snapshots").onchange = (e) => {
  settings.snapshots = e.target.checked;
  save();
  renderVersions();
};

for (const b of document.querySelectorAll(".loader-tile")) {
  b.onclick = () => {
    settings.loader = b.dataset.loader;
    save();
    renderLoader();
  };
}
$("switch-fabric").onclick = () => {
  settings.loader = "fabric";
  save();
  renderLoader();
};

let searchTimer;
$("mod-search").oninput = (e) => {
  state.query = e.target.value.trim();
  if (state.view !== "discover") state.view = "discover";
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => renderMods(), 300);
};
$("mod-sort").onchange = (e) => {
  state.sort = e.target.value;
  search(true);
};
for (const b of document.querySelectorAll("[data-view]")) {
  b.onclick = () => {
    state.view = b.dataset.view;
    renderMods(state.view === "installed" || !state.hits.length);
  };
}
$("load-more").onclick = () => search(false);

$("ram").oninput = (e) => {
  settings.ram = Number(e.target.value);
  save();
  renderRam();
};

$("pseudo").oninput = (e) => {
  settings.pseudo = e.target.value.replace(/[^A-Za-z0-9_]/g, "");
  e.target.value = settings.pseudo;
  save();
  renderAccount();
};

$("login").onclick = async () => {
  $("login-error").hidden = true;
  $("login-code").textContent = "…";
  $("login-url").textContent = "";
  $("login-modal").hidden = false;
  try {
    state.account = await invoke("login");
    $("login-modal").hidden = true;
    renderAccount();
  } catch (err) {
    $("login-error").textContent = String(err);
    $("login-error").hidden = false;
  }
};
$("login-close").onclick = () => ($("login-modal").hidden = true);
$("logout").onclick = async () => {
  await invoke("logout");
  state.account = null;
  renderAccount();
};

$("open-instance").onclick = () =>
  invoke("open_folder", { sub: `instances/${settings.version}-${settings.loader === "fabric" ? "fabric" : "vanilla"}` });
$("open-data").onclick = () => invoke("open_folder", { sub: "" });
$("toggle-log").onclick = () => ($("log").hidden = !$("log").hidden);

// ---------- Démarrage ----------

(async function init() {
  installSprites();
  for (const e of document.querySelectorAll("[data-px]")) P.set(e, e.dataset.px);
  $("xp").replaceChildren(...Array.from({ length: XP_SEGMENTS }, () => el("i")));
  setPlayLabel("JOUER");
  scene = new P.Scene($("scene"));

  if (!settings.mods) settings.mods = await invoke("perf_pack");
  $("pseudo").value = settings.pseudo;
  $("snapshots").checked = settings.snapshots;

  const totalRam = await invoke("system_ram_mb");
  const max = Math.max(2048, Math.floor((totalRam * 0.75) / 512) * 512);
  $("ram").max = max;
  settings.ram = Math.min(settings.ram, max);
  $("ram-presets").replaceChildren(
    ...[2048, 4096, 6144, 8192]
      .filter((mb) => mb <= max)
      .map((mb) =>
        el(
          "button",
          { class: "btn btn-stone small", "data-mb": mb, onclick: () => { settings.ram = mb; save(); renderRam(); } },
          `${mb / 1024} Go`,
        ),
      ),
  );

  state.account = await invoke("account");
  renderAccount();
  renderRam();
  renderLoader();
  renderCategories();
  showPage(settings.page === "mods" || settings.page === "settings" ? settings.page : "play");

  try {
    state.versions = await invoke("versions");
    renderVersions();
  } catch (err) {
    setStatus(`Impossible de charger les versions : ${err}`, true);
  }
  await loadDetails(settings.mods);
  renderStrip();
})();
