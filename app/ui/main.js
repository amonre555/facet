// Interface de Facet. Parle au Rust via `invoke` (commandes) et `listen` (événements).
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);
const P = window.Pixel;
const IS_MAC = /Mac/.test(navigator.platform);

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

// (l'ancienne clé « pioche.settings » est reprise pour garder tes réglages et ton temps de jeu)
const saved = JSON.parse(localStorage.getItem("facet.settings") || localStorage.getItem("pioche.settings") || "{}");
const settings = {
  name: saved.name ?? "Mon instance",
  version: saved.version ?? null,
  snapshots: saved.snapshots ?? false,
  loader: saved.loader ?? "fabric",
  mods: saved.mods ?? null, // rempli avec le pack par défaut au démarrage
  ram: saved.ram ?? 4096,
  pseudo: saved.pseudo ?? "Joueur",
  page: saved.page ?? "home",
  playtime: saved.playtime ?? {}, // secondes par instance
  lastPlayed: saved.lastPlayed ?? {},
};
const save = () => localStorage.setItem("facet.settings", JSON.stringify(settings));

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
  logLines: 0,
};

// ---------- Utilitaires ----------

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined) e.setAttribute(k, v);
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

function formatCount(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(".", ",")} M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} k`;
  return String(n);
}

function formatDuration(sec) {
  if (!sec) return "jamais lancée";
  const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  return h ? `${h} h ${String(m).padStart(2, "0")}` : `${Math.max(1, m)} min`;
}

let toastTimer;
function toast(msg) {
  $("toast").textContent = msg;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 2400);
}

const playerName = () => state.account || settings.pseudo || "Joueur";
const instanceKey = () => `${settings.version}-${settings.loader === "fabric" ? "fabric" : "vanilla"}`;
const instanceSeed = () => `${settings.name}-${settings.loader}`;

// ---------- Navigation ----------

function showPage(page) {
  settings.page = page;
  save();
  for (const n of document.querySelectorAll(".nav[data-page]")) {
    if (n.dataset.page === page) n.setAttribute("aria-current", "page");
    else n.removeAttribute("aria-current");
  }
  for (const p of document.querySelectorAll(".page")) p.hidden = p.id !== `page-${page}`;
  $("account-menu").hidden = true;
  if (page === "mods") renderMods();
}

// ---------- Instance (une seule pour l'instant) ----------

function renderInstance() {
  const banner = P.landscape(instanceSeed(), 160, 60);
  const iconUrl = P.landscape(`${instanceSeed()}-icon`, 32, 32);
  const loader = settings.loader === "fabric" ? "fabric" : "vanilla";
  const modsText = settings.loader === "fabric" ? `${settings.mods.length} mods` : "aucun mod";

  // barre du haut + barre de lancement
  $("pill-icon").src = iconUrl;
  $("pill-name").textContent = settings.name;
  $("launch-icon").src = iconUrl;
  $("launch-name").textContent = settings.name;
  $("launchbar-bg").style.backgroundImage = `url(${banner})`;
  $("loader").value = loader;

  // carte sur l'accueil
  const card = el(
    "button",
    { class: "instance-card selected", onclick: () => $("play").focus() },
    el("div", { class: "card-bg", style: `background-image:url(${banner})` }),
    el("img", { src: iconUrl, alt: "" }),
    el(
      "div",
      {},
      el("strong", {}, settings.name),
      el("div", { class: "meta" }, `${settings.version ?? "…"} · ${loader}`),
      el(
        "div",
        { class: "meta-2" },
        el("span", { class: "row tight" }, icon("clock"), formatDuration(settings.playtime[instanceKey()])),
        el("span", {}, modsText),
      ),
    ),
  );
  $("instance-grid").replaceChildren(card);
  $("vanilla-banner").hidden = settings.loader === "fabric";
  $("popular-version").textContent = settings.version ?? "";
}

function renderVersions() {
  if (!state.versions) return;
  const list = state.versions.versions.filter(
    (v) => v.kind === "release" || (settings.snapshots && v.kind === "snapshot"),
  );
  $("version").replaceChildren(
    ...list.map((v) => el("option", { value: v.id }, v.id === state.versions.latest_release ? `${v.id} (dernière)` : v.id)),
  );
  if (!list.some((v) => v.id === settings.version)) settings.version = state.versions.latest_release;
  $("version").value = settings.version;
  renderInstance();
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

function setInstalled(slug, on, title = slug) {
  if (on && !settings.mods.includes(slug)) settings.mods.push(slug);
  if (!on) settings.mods = settings.mods.filter((m) => m !== slug);
  if (on && settings.loader !== "fabric") {
    settings.loader = "fabric";
    toast("Instance passée en Fabric pour utiliser les mods");
  } else toast(on ? `${title} ajouté` : `${title} retiré`);
  save();
  $("installed-count").textContent = settings.mods.length;
  renderInstance();
}

function installButton(m, compact = false) {
  const installed = settings.mods.includes(m.slug);
  if (compact) {
    return el(
      "button",
      {
        class: `icon-btn${installed ? " on" : ""}`,
        title: installed ? "Retirer" : "Installer",
        onclick: () => {
          setInstalled(m.slug, !installed, m.title);
          renderPopular();
        },
      },
      icon(installed ? "check" : "download"),
    );
  }
  const btn = el(
    "button",
    { class: `btn small ${installed ? "is-installed" : "btn-light"}` },
    icon(installed ? "check" : "download"),
    installed ? "Installé" : "Installer",
  );
  btn.addEventListener("mouseenter", () => installed && (btn.lastChild.textContent = "Retirer"));
  btn.addEventListener("mouseleave", () => installed && (btn.lastChild.textContent = "Installé"));
  btn.addEventListener("click", () => {
    setInstalled(m.slug, !installed, m.title);
    renderMods(false);
  });
  return btn;
}

function modIcon(m, cls) {
  return el("img", {
    class: cls,
    src: m.icon_url || P.blockIcon(m.slug),
    alt: "",
    loading: "lazy",
    onerror: (e) => (e.target.src = P.blockIcon(m.slug)),
  });
}

function modCard(m) {
  const installed = settings.mods.includes(m.slug);
  const tags = (m.categories || []).filter((c) => CAT_LABEL[c]).slice(0, 3).map((c) => CAT_LABEL[c]);
  return el(
    "article",
    { class: `mod-card${installed ? " installed" : ""}` },
    modIcon(m, "mod-icon"),
    el(
      "div",
      { class: "mod-body" },
      el("h3", {}, m.title, m.author ? el("span", { class: "by" }, `par ${m.author}`) : null),
      el("p", { title: m.description }, m.description),
      el(
        "div",
        { class: "mod-meta" },
        el("span", {}, icon("download"), formatCount(m.downloads)),
        tags.length ? el("span", {}, tags.join(" · ")) : null,
      ),
    ),
    installButton(m),
  );
}

let popular = [];
async function loadPopular() {
  if (!settings.version) return;
  try {
    const res = await invoke("search_mods", { query: "", game: settings.version, category: null, sort: "downloads", offset: 0 });
    popular = res.hits.slice(0, 8);
    for (const h of res.hits) state.details.set(h.slug, h);
    renderPopular();
  } catch {
    $("popular").replaceChildren(el("p", { class: "muted" }, "Modrinth est injoignable pour le moment."));
  }
}

function renderPopular() {
  $("popular").replaceChildren(
    ...popular.map((m) =>
      el(
        "div",
        { class: "mini-mod" },
        modIcon(m, ""),
        el("div", {}, el("strong", {}, m.title), el("small", {}, `${formatCount(m.downloads)} téléchargements`)),
        installButton(m, true),
      ),
    ),
  );
}

function renderCategories() {
  $("categories").replaceChildren(
    ...CATEGORIES.map(([id, label]) =>
      el(
        "button",
        {
          class: "chip",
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
  $("installed-count").textContent = settings.mods.length;
  $("categories").hidden = state.view !== "discover";
  $("mod-sort").hidden = state.view !== "discover";
  const grid = $("mod-grid");

  if (state.view === "installed") {
    $("load-more").hidden = true;
    $("results-info").replaceChildren(
      `${settings.mods.length} mod(s) installés au lancement de ${settings.version}, dépendances comprises. `,
      el("button", { class: "link", onclick: resetPack }, "Remettre le pack d'optimisation"),
    );
    await loadDetails(settings.mods);
    const list = settings.mods.map((s) => state.details.get(s) || { slug: s, title: s, description: "", downloads: 0, categories: [] });
    grid.replaceChildren(
      ...(list.length ? list.map(modCard) : [el("p", { class: "empty-state" }, "Aucun mod. Va dans « Découvrir » pour en ajouter.")]),
    );
    return;
  }

  if (fetch) return search(true);
  $("results-info").textContent = state.total ? `${formatCount(state.total)} mods compatibles avec Fabric ${settings.version}` : "";
  grid.replaceChildren(
    ...(state.hits.length ? state.hits.map(modCard) : [el("p", { class: "empty-state" }, "Aucun mod trouvé pour cette recherche.")]),
  );
  $("load-more").hidden = state.hits.length >= state.total;
}

async function resetPack() {
  settings.mods = await invoke("perf_pack");
  save();
  renderInstance();
  renderMods();
  toast("Pack d'optimisation remis");
}

// ---------- Compte ----------

function renderAccount() {
  const name = playerName();
  const avatar = P.avatar(name);
  for (const id of ["chip-avatar", "side-avatar", "settings-avatar"]) $(id).src = avatar;
  $("chip-name").textContent = name;
  $("menu-name").textContent = name;
  $("menu-kind").textContent = state.account ? "Compte Microsoft" : "Hors-ligne (solo uniquement)";
  $("menu-login").hidden = !!state.account;
  $("menu-logout").hidden = !state.account;
  $("account-offline").hidden = !!state.account;
  $("account-ms").hidden = !state.account;
  $("ms-name").textContent = state.account || "";
  $("login").hidden = !!state.account;
  $("logout").hidden = !state.account;
}

async function login() {
  $("account-menu").hidden = true;
  $("login-error").hidden = true;
  $("login-code").textContent = "…";
  $("login-url").textContent = "";
  $("login-modal").hidden = false;
  try {
    state.account = await invoke("login");
    $("login-modal").hidden = true;
    renderAccount();
    toast(`Connecté en tant que ${state.account}`);
  } catch (err) {
    $("login-error").textContent = String(err);
    $("login-error").hidden = false;
  }
}

async function logout() {
  $("account-menu").hidden = true;
  await invoke("logout");
  state.account = null;
  renderAccount();
}

// ---------- Mémoire ----------

function renderRam() {
  $("ram").value = settings.ram;
  $("ram-value").textContent = `${(settings.ram / 1024).toFixed(1).replace(".", ",")} Go`;
  for (const b of $("ram-presets").children) b.classList.toggle("active", Number(b.dataset.mb) === settings.ram);
}

// ---------- Lancement et console ----------

function setProgress(fraction) {
  $("play").style.setProperty("--p", Math.max(0, Math.min(1, fraction)));
}

function setStatus(text, isError = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", isError);
}

function setPlay(mode) {
  // mode : idle | loading | running
  state.busy = mode !== "idle";
  $("play").disabled = mode !== "idle";
  $("play").classList.toggle("running", mode === "running");
  $("play-label").textContent = mode === "running" ? "EN JEU" : mode === "loading" ? "PRÉPARATION…" : "JOUER";
  $("console-dot").className = `dot${mode === "loading" ? " busy" : mode === "running" ? " running" : ""}`;
}

function log(line) {
  const l = $("log");
  l.textContent += line + "\n";
  l.scrollTop = l.scrollHeight;
  $("console-count").textContent = ++state.logLines;
}

function toggleConsole(open = $("log").hidden) {
  $("log").hidden = !open;
  $("console").classList.toggle("open", open);
}

listen("launcher", ({ payload: e }) => {
  switch (e.type) {
    case "log":
      setStatus(e.message);
      log(e.message);
      break;
    case "progress": {
      const pct = Math.round((e.done / e.total) * 100);
      setStatus(`${e.label} : ${e.done} / ${e.total}`);
      setProgress(e.done / e.total);
      $("play-label").textContent = `${pct} %`;
      if (e.done === e.total) log(`${e.label} : ${e.total} fichiers`);
      break;
    }
    case "device_code":
      $("login-code").textContent = e.code;
      $("login-url").textContent = e.url;
      $("login-modal").hidden = false;
      break;
    case "started":
      setProgress(0);
      setStatus("Le jeu est lancé, bonne partie !");
      setPlay("running");
      state.startedAt = Date.now();
      break;
  }
});

async function play() {
  if (state.busy) return;
  setPlay("loading");
  setProgress(0);
  state.startedAt = null;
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
    setStatus("Prêt");
  } catch (err) {
    setStatus(String(err), true);
    log(`ERREUR : ${err}`);
    toggleConsole(true);
  } finally {
    if (state.startedAt) {
      const key = instanceKey();
      settings.playtime[key] = (settings.playtime[key] || 0) + Math.round((Date.now() - state.startedAt) / 1000);
      settings.lastPlayed[key] = Date.now();
      save();
      renderInstance();
    }
    setPlay("idle");
    setProgress(0);
  }
}

// ---------- Branchements ----------

$("play").onclick = play;
$("pill-play").onclick = play;
for (const n of document.querySelectorAll(".nav[data-page]")) n.onclick = () => showPage(n.dataset.page);
for (const b of document.querySelectorAll("[data-goto]")) b.onclick = () => showPage(b.dataset.goto);

$("account-chip").onclick = (e) => {
  e.stopPropagation();
  $("account-menu").hidden = !$("account-menu").hidden;
};
document.addEventListener("click", (e) => {
  if (!$("account-menu").contains(e.target)) $("account-menu").hidden = true;
});
$("menu-login").onclick = login;
$("menu-logout").onclick = logout;
$("login").onclick = login;
$("logout").onclick = logout;
$("login-close").onclick = () => ($("login-modal").hidden = true);

$("version").onchange = (e) => {
  settings.version = e.target.value;
  save();
  state.hits = [];
  renderInstance();
  loadPopular();
};
$("loader").onchange = (e) => {
  settings.loader = e.target.value;
  save();
  renderInstance();
};
$("snapshots").onchange = (e) => {
  settings.snapshots = e.target.checked;
  save();
  renderVersions();
};
$("switch-fabric").onclick = () => {
  settings.loader = "fabric";
  save();
  renderInstance();
};

let searchTimer;
$("mod-search").oninput = (e) => {
  state.query = e.target.value.trim();
  state.view = "discover";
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

function quickSearch() {
  showPage("mods");
  $("mod-search").focus();
  $("mod-search").select();
}
$("quick-search").onclick = quickSearch;
$("search-kbd").textContent = IS_MAC ? "⌘ K" : "Ctrl K";
document.addEventListener("keydown", (e) => {
  if ((IS_MAC ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    quickSearch();
  }
  if (e.key === "Escape") {
    $("account-menu").hidden = true;
    $("login-modal").hidden = true;
  }
});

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

const openInstance = () => invoke("open_folder", { sub: `instances/${instanceKey()}` });
$("open-instance").onclick = openInstance;
$("launch-folder").onclick = openInstance;
$("side-folder").onclick = openInstance;
$("open-data").onclick = () => invoke("open_folder", { sub: "" });

$("console-toggle").onclick = (e) => {
  if (e.target.closest("#console-clear, #console-copy")) return;
  toggleConsole();
};
$("open-console").onclick = () => toggleConsole(true);
$("console-clear").onclick = () => {
  $("log").textContent = "";
  state.logLines = 0;
  $("console-count").textContent = 0;
};
$("console-copy").onclick = async () => {
  await navigator.clipboard.writeText($("log").textContent);
  toast("Journal copié");
};

// ---------- Démarrage ----------

(async function init() {
  setPlay("idle");
  if (!settings.mods) settings.mods = await invoke("perf_pack");
  $("pseudo").value = settings.pseudo;
  $("snapshots").checked = settings.snapshots;

  const totalRam = await invoke("system_ram_mb");
  const max = Math.max(2048, Math.floor((totalRam * 0.75) / 512) * 512);
  $("ram").max = max;
  $("ram-max").textContent = `sur ${Math.round(totalRam / 1024)} Go`;
  settings.ram = Math.min(settings.ram, max);
  $("ram-presets").replaceChildren(
    ...[2048, 4096, 6144, 8192]
      .filter((mb) => mb <= max)
      .map((mb) =>
        el("button", { class: "btn small", "data-mb": mb, onclick: () => { settings.ram = mb; save(); renderRam(); } }, `${mb / 1024} Go`),
      ),
  );

  state.account = await invoke("account");
  renderAccount();
  renderRam();
  renderCategories();
  renderInstance();
  showPage(["home", "mods", "settings"].includes(settings.page) ? settings.page : "home");

  try {
    state.versions = await invoke("versions");
    renderVersions();
  } catch (err) {
    setStatus(`Impossible de charger les versions : ${err}`, true);
  }
  loadPopular();
  loadDetails(settings.mods);
})();
