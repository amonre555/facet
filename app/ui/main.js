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

// ---------- Réglages globaux (gardés entre deux lancements) ----------
// Les instances, elles, sont enregistrées sur le disque par le Rust (data/instances/<id>/instance.json).
// L'ancienne clé « pioche.settings » est relue une fois pour reprendre ta configuration d'avant.

const saved = JSON.parse(localStorage.getItem("facet.settings") || localStorage.getItem("pioche.settings") || "{}");
const settings = {
  snapshots: saved.snapshots ?? false,
  ram: saved.ram ?? 4096,
  pseudo: saved.pseudo ?? "Joueur",
  page: saved.page ?? "home",
  selected: saved.selected ?? null,
  migrated: saved.migrated ?? false,
};
const save = () => localStorage.setItem("facet.settings", JSON.stringify(settings));

const state = {
  versions: null,
  ramMax: 8192,
  perfPack: [],
  instances: [],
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
  editing: null, // instance en cours de modification (null = création)
  menuFor: null, // instance dont le menu « … » est ouvert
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

const gb = (mb) => `${(mb / 1024).toFixed(mb % 1024 ? 1 : 0).replace(".", ",")} Go`;

let toastTimer;
function toast(msg) {
  $("toast").textContent = msg;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 2600);
}

const playerName = () => state.account || settings.pseudo || "Joueur";
const banner = (inst) => P.landscape(inst.id || inst.name, 160, 60);
const instIcon = (inst) => P.landscape(`${inst.id || inst.name}-icon`, 32, 32);
const loaderLabel = (l) => (l === "fabric" ? "Fabric" : "Vanilla");

// ---------- Instances ----------

/** L'instance sélectionnée (il y en a toujours au moins une). */
function cur() {
  return state.instances.find((i) => i.id === settings.selected) || state.instances[0];
}

function select(id) {
  settings.selected = id;
  save();
  state.hits = [];
  renderInstances();
  if (!$("page-mods").hidden) renderMods();
  loadPopular();
}

async function reloadInstances() {
  state.instances = await invoke("list_instances");
}

/** Enregistre une instance (création si id vide) et met la liste à jour. */
async function persist(inst) {
  const savedInst = await invoke("save_instance", { instance: inst });
  const i = state.instances.findIndex((x) => x.id === savedInst.id);
  if (i >= 0) state.instances[i] = savedInst;
  else state.instances.unshift(savedInst);
  return savedInst;
}

/** Modifie l'instance sélectionnée (loader, version, mods…) et l'enregistre. */
async function updateCurrent(changes) {
  const inst = { ...cur(), ...changes };
  try {
    await persist(inst);
  } catch (e) {
    toast(String(e));
  }
  renderInstances();
}

function instanceCard(inst) {
  const selected = inst.id === cur()?.id;
  const mods = inst.loader === "fabric" ? `${inst.mods.length} mods` : "aucun mod";
  const card = el(
    "div",
    {
      class: `instance-card${selected ? " selected" : ""}`,
      role: "button",
      tabindex: "0",
      title: "Double-clic pour jouer",
      onclick: () => select(inst.id),
      ondblclick: () => {
        select(inst.id);
        play();
      },
    },
    el("div", { class: "card-bg", style: `background-image:url(${banner(inst)})` }),
    el("img", { src: instIcon(inst), alt: "" }),
    el(
      "div",
      {},
      el("strong", {}, inst.name),
      el("div", { class: "meta" }, `${inst.version} · ${inst.loader}`),
      el(
        "div",
        { class: "meta-2" },
        el("span", { class: "row tight" }, icon("clock"), formatDuration(inst.playtime_secs)),
        el("span", {}, mods),
      ),
    ),
    el(
      "div",
      { class: "card-actions" },
      el(
        "button",
        {
          class: "icon-btn play-btn",
          title: "Jouer",
          onclick: (e) => {
            e.stopPropagation();
            select(inst.id);
            play();
          },
        },
        icon("play"),
      ),
      el(
        "button",
        {
          class: "icon-btn",
          title: "Plus d'actions",
          onclick: (e) => {
            e.stopPropagation();
            openCardMenu(inst, e.currentTarget);
          },
        },
        icon("dots"),
      ),
    ),
  );
  return card;
}

function renderInstances() {
  const inst = cur();
  if (!inst) return;
  const b = banner(inst), ic = instIcon(inst);

  // grille de l'accueil
  $("instance-grid").replaceChildren(
    ...state.instances.map(instanceCard),
    el("button", { class: "new-card", onclick: () => openEditor(null) }, icon("plus"), "Nouvelle instance"),
  );

  // raccourcis dans la barre latérale (les 4 plus récentes)
  $("side-instances").replaceChildren(
    ...state.instances.slice(0, 4).map((i) =>
      el(
        "button",
        { class: i.id === inst.id ? "current" : "", title: i.name, onclick: () => select(i.id) },
        el("img", { src: instIcon(i), alt: i.name }),
      ),
    ),
  );

  // barre du haut + barre de lancement
  $("pill-icon").src = ic;
  $("pill-name").textContent = inst.name;
  $("launch-icon").src = ic;
  $("launch-name").textContent = inst.name;
  $("launchbar-bg").style.backgroundImage = `url(${b})`;
  $("loader").value = inst.loader;
  fillVersionSelect($("version"), inst.version);

  $("vanilla-banner").hidden = inst.loader === "fabric";
  $("popular-version").textContent = inst.version;
  $("mods-instance").textContent = inst.name;
  $("installed-count").textContent = inst.mods.length;
}

/** Remplit une liste de versions (releases, + snapshots si activés), en gardant `keep` même si c'est un snapshot. */
function fillVersionSelect(select, keep) {
  if (!state.versions) {
    select.replaceChildren(el("option", { value: keep }, keep));
    return;
  }
  const list = state.versions.versions.filter(
    (v) => v.kind === "release" || (settings.snapshots && v.kind === "snapshot") || v.id === keep,
  );
  select.replaceChildren(
    ...list.map((v) => el("option", { value: v.id }, v.id === state.versions.latest_release ? `${v.id} (dernière)` : v.id)),
  );
  select.value = keep;
}

// ---------- Menu « … » d'une carte ----------

function openCardMenu(inst, anchor) {
  state.menuFor = inst;
  const r = anchor.getBoundingClientRect();
  const m = $("card-menu");
  m.hidden = false;
  m.style.left = `${Math.min(r.left, window.innerWidth - 200)}px`;
  m.style.top = `${r.bottom + 6}px`;
}

$("card-menu").onclick = async (e) => {
  const act = e.target.dataset.act;
  const inst = state.menuFor;
  $("card-menu").hidden = true;
  if (!act || !inst) return;
  if (act === "play") {
    select(inst.id);
    play();
  } else if (act === "edit") openEditor(inst);
  else if (act === "duplicate") {
    const copy = await persist({ ...inst, id: "", name: `${inst.name} (copie)` });
    select(copy.id);
    toast("Instance dupliquée (réglages et mods, sans les mondes)");
  } else if (act === "folder") invoke("open_folder", { sub: `instances/${inst.id}` });
  else if (act === "delete") {
    state.menuFor = inst;
    $("delete-name").textContent = inst.name;
    $("delete-modal").hidden = false;
  }
};

$("delete-cancel").onclick = () => ($("delete-modal").hidden = true);
$("delete-confirm").onclick = async () => {
  const inst = state.menuFor;
  $("delete-modal").hidden = true;
  try {
    await invoke("delete_instance", { id: inst.id });
    state.instances = state.instances.filter((i) => i.id !== inst.id);
    if (!state.instances.length) await createDefault();
    if (settings.selected === inst.id) settings.selected = state.instances[0].id;
    save();
    renderInstances();
    toast(`« ${inst.name} » est dans la corbeille`);
  } catch (e) {
    toast(String(e));
  }
};

// ---------- Création / modification ----------

function openEditor(inst) {
  state.editing = inst;
  const creating = !inst;
  const base = inst || {
    name: "",
    version: state.versions?.latest_release ?? cur()?.version,
    loader: "fabric",
    ram_mb: null,
  };
  $("edit-title").textContent = creating ? "Nouvelle instance" : `Modifier « ${inst.name} »`;
  $("edit-submit").textContent = creating ? "Créer" : "Enregistrer";
  $("edit-name").value = base.name;
  fillVersionSelect($("edit-version"), base.version);
  $("edit-loader").value = base.loader;
  $("edit-mods").value = "perf";
  $("edit-mods-label").hidden = !creating;
  $("edit-ram").replaceChildren(
    el("option", { value: "" }, `Par défaut (${gb(settings.ram)})`),
    ...[2048, 3072, 4096, 6144, 8192, 12288, 16384]
      .filter((mb) => mb <= state.ramMax)
      .map((mb) => el("option", { value: mb }, gb(mb))),
  );
  $("edit-ram").value = base.ram_mb ?? "";
  $("edit-error").hidden = true;
  updateEditIcon();
  $("edit-modal").hidden = false;
  $("edit-name").focus();
}

function updateEditIcon() {
  const seed = state.editing?.id || $("edit-name").value || "nouvelle";
  $("edit-icon").src = P.landscape(`${seed}-icon`, 32, 32);
  $("edit-mods-label").style.opacity = $("edit-loader").value === "fabric" ? 1 : 0.4;
}
$("edit-name").oninput = updateEditIcon;
$("edit-loader").onchange = updateEditIcon;
$("edit-cancel").onclick = () => ($("edit-modal").hidden = true);

$("edit-form").onsubmit = async (e) => {
  e.preventDefault();
  const name = $("edit-name").value.trim();
  if (!name) {
    $("edit-error").textContent = "Donne un nom à l'instance.";
    $("edit-error").hidden = false;
    return;
  }
  const creating = !state.editing;
  const inst = {
    ...(state.editing || { id: "", mods: $("edit-mods").value === "perf" ? [...state.perfPack] : [] }),
    name,
    version: $("edit-version").value,
    loader: $("edit-loader").value,
    ram_mb: $("edit-ram").value ? Number($("edit-ram").value) : null,
  };
  try {
    const savedInst = await persist(inst);
    $("edit-modal").hidden = true;
    select(savedInst.id);
    toast(creating ? `« ${savedInst.name} » créée` : "Instance enregistrée");
  } catch (err) {
    $("edit-error").textContent = String(err);
    $("edit-error").hidden = false;
  }
};

/** Première instance quand il n'y en a aucune (ou reprise de l'ancienne configuration). */
async function createDefault(from = {}) {
  const inst = await persist({
    id: from.id || "",
    name: from.name || "Mon instance",
    version: from.version || state.versions?.latest_release || "26.3",
    loader: from.loader || "fabric",
    mods: from.mods || [...state.perfPack],
    ram_mb: null,
  });
  settings.selected = inst.id;
  save();
  return inst;
}

async function migrateOldSettings() {
  if (settings.migrated) return;
  if (saved.version) {
    // l'ancien dossier « version-loader » a été adopté par le Rust : on lui rend son nom et ses mods
    const key = `${saved.version}-${saved.loader === "vanilla" ? "vanilla" : "fabric"}`;
    const old = state.instances.find((i) => i.id === key);
    if (old) {
      await persist({ ...old, name: saved.name || old.name, mods: saved.mods || old.mods });
      settings.selected = key;
    } else if (!state.instances.length) {
      await createDefault({ name: saved.name, version: saved.version, loader: saved.loader, mods: saved.mods });
    }
  }
  settings.migrated = true;
  save();
}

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

async function loadDetails(slugs) {
  const missing = slugs.filter((s) => !state.details.has(s));
  if (!missing.length) return;
  try {
    for (const d of await invoke("mod_details", { slugs: missing })) state.details.set(d.slug, d);
  } catch (e) {
    console.warn(e);
  }
}

// ---------- Mods (de l'instance sélectionnée) ----------

async function setInstalled(slug, on, title = slug) {
  const inst = cur();
  const mods = on ? [...new Set([...inst.mods, slug])] : inst.mods.filter((m) => m !== slug);
  const switching = on && inst.loader !== "fabric";
  await updateCurrent({ mods, loader: switching ? "fabric" : inst.loader });
  toast(switching ? `« ${inst.name} » passe en Fabric pour utiliser les mods` : on ? `${title} ajouté à « ${inst.name} »` : `${title} retiré`);
}

function installButton(m, compact = false) {
  const installed = cur().mods.includes(m.slug);
  if (compact) {
    return el(
      "button",
      {
        class: `icon-btn${installed ? " on" : ""}`,
        title: installed ? "Retirer" : "Installer",
        onclick: async () => {
          await setInstalled(m.slug, !installed, m.title);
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
  btn.addEventListener("click", async () => {
    await setInstalled(m.slug, !installed, m.title);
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
  const installed = cur().mods.includes(m.slug);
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
let popularFor = null;
async function loadPopular() {
  const version = cur()?.version;
  if (!version || version === popularFor) return renderPopular();
  popularFor = version;
  try {
    const res = await invoke("search_mods", { query: "", game: version, category: null, sort: "downloads", offset: 0 });
    popular = res.hits.slice(0, 8);
    for (const h of res.hits) state.details.set(h.slug, h);
    renderPopular();
  } catch {
    popularFor = null;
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
  const version = cur()?.version;
  if (!version) return;
  const seq = ++state.searchSeq;
  if (reset) {
    state.hits = [];
    $("mod-grid").replaceChildren(...Array.from({ length: 6 }, () => el("div", { class: "skeleton" })));
    $("load-more").hidden = true;
  }
  try {
    const res = await invoke("search_mods", {
      query: state.query,
      game: version,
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
  const inst = cur();
  for (const b of document.querySelectorAll("[data-view]")) b.setAttribute("aria-selected", String(b.dataset.view === state.view));
  $("installed-count").textContent = inst.mods.length;
  $("mods-instance").textContent = inst.name;
  $("categories").hidden = state.view !== "discover";
  $("mod-sort").hidden = state.view !== "discover";
  const grid = $("mod-grid");

  if (state.view === "installed") {
    $("load-more").hidden = true;
    $("results-info").replaceChildren(
      `${inst.mods.length} mod(s) installés au lancement de « ${inst.name} » (${inst.version}), dépendances comprises. `,
      el("button", { class: "link", onclick: resetPack }, "Remettre le pack d'optimisation"),
    );
    await loadDetails(inst.mods);
    const list = inst.mods.map((s) => state.details.get(s) || { slug: s, title: s, description: "", downloads: 0, categories: [] });
    grid.replaceChildren(
      ...(list.length ? list.map(modCard) : [el("p", { class: "empty-state" }, "Aucun mod. Va dans « Découvrir » pour en ajouter.")]),
    );
    return;
  }

  if (fetch) return search(true);
  $("results-info").textContent = state.total ? `${formatCount(state.total)} mods compatibles avec Fabric ${inst.version}` : "";
  grid.replaceChildren(
    ...(state.hits.length ? state.hits.map(modCard) : [el("p", { class: "empty-state" }, "Aucun mod trouvé pour cette recherche.")]),
  );
  $("load-more").hidden = state.hits.length >= state.total;
}

async function resetPack() {
  await updateCurrent({ mods: [...state.perfPack] });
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

// ---------- Mémoire par défaut ----------

function renderRam() {
  $("ram").value = settings.ram;
  $("ram-value").textContent = gb(settings.ram);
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
      setStatus(`« ${cur().name} » est lancée, bonne partie !`);
      setPlay("running");
      break;
  }
});

async function play() {
  if (state.busy) return;
  const inst = cur();
  setPlay("loading");
  setProgress(0);
  log(`— ${inst.name} (${inst.version}, ${loaderLabel(inst.loader)}) —`);
  try {
    await invoke("play", {
      opts: {
        instance: inst.id,
        version: inst.version,
        fabric: inst.loader === "fabric",
        mods: inst.mods,
        ram_mb: inst.ram_mb || settings.ram,
        offline_name: state.account ? null : settings.pseudo || "Joueur",
      },
    });
    setStatus("Prêt");
  } catch (err) {
    setStatus(String(err), true);
    log(`ERREUR : ${err}`);
    toggleConsole(true);
  } finally {
    setPlay("idle");
    setProgress(0);
    // le temps de jeu est enregistré par le Rust : on relit les instances
    await reloadInstances();
    renderInstances();
  }
}

// ---------- Branchements ----------

$("play").onclick = play;
$("pill-play").onclick = play;
for (const n of document.querySelectorAll(".nav[data-page]")) n.onclick = () => showPage(n.dataset.page);
for (const b of document.querySelectorAll("[data-goto]")) b.onclick = () => showPage(b.dataset.goto);
$("new-instance-link").onclick = () => openEditor(null);

$("account-chip").onclick = (e) => {
  e.stopPropagation();
  $("account-menu").hidden = !$("account-menu").hidden;
};
document.addEventListener("click", (e) => {
  if (!$("account-menu").contains(e.target)) $("account-menu").hidden = true;
  if (!$("card-menu").contains(e.target)) $("card-menu").hidden = true;
});
$("menu-login").onclick = login;
$("menu-logout").onclick = logout;
$("login").onclick = login;
$("logout").onclick = logout;
$("login-close").onclick = () => ($("login-modal").hidden = true);

$("version").onchange = (e) => {
  state.hits = [];
  updateCurrent({ version: e.target.value }).then(loadPopular);
};
$("loader").onchange = (e) => updateCurrent({ loader: e.target.value });
$("snapshots").onchange = (e) => {
  settings.snapshots = e.target.checked;
  save();
  renderInstances();
};
$("switch-fabric").onclick = () => updateCurrent({ loader: "fabric" });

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
    for (const id of ["account-menu", "card-menu", "login-modal", "edit-modal", "delete-modal"]) $(id).hidden = true;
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

const openInstance = () => invoke("open_folder", { sub: `instances/${cur().id}` });
$("open-instance").onclick = openInstance;
$("launch-folder").onclick = openInstance;
$("side-folder").onclick = openInstance;
$("open-data").onclick = () => invoke("open_folder", { sub: "" });
$("open-trash").onclick = () => invoke("open_folder", { sub: "trash" });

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
  state.perfPack = await invoke("perf_pack");
  $("pseudo").value = settings.pseudo;
  $("snapshots").checked = settings.snapshots;

  const totalRam = await invoke("system_ram_mb");
  state.ramMax = Math.max(2048, Math.floor((totalRam * 0.75) / 512) * 512);
  $("ram").max = state.ramMax;
  $("ram-max").textContent = `sur ${Math.round(totalRam / 1024)} Go`;
  settings.ram = Math.min(settings.ram, state.ramMax);
  $("ram-presets").replaceChildren(
    ...[2048, 4096, 6144, 8192]
      .filter((mb) => mb <= state.ramMax)
      .map((mb) => el("button", { class: "btn small", "data-mb": mb, onclick: () => { settings.ram = mb; save(); renderRam(); } }, gb(mb))),
  );

  state.account = await invoke("account");
  renderAccount();
  renderRam();
  renderCategories();

  try {
    state.versions = await invoke("versions");
  } catch (err) {
    setStatus(`Impossible de charger les versions : ${err}`, true);
  }
  await reloadInstances();
  await migrateOldSettings();
  if (!state.instances.length) await createDefault();
  if (!state.instances.some((i) => i.id === settings.selected)) settings.selected = state.instances[0].id;
  save();

  renderInstances();
  showPage(["home", "mods", "settings"].includes(settings.page) ? settings.page : "home");
  loadPopular();
  loadDetails(cur().mods);
})();
