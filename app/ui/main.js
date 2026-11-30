// Interface de Facet. Parle au Rust via `invoke` (commandes) et `listen` (événements).
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);
const V = window.Voxel;
const IS_MAC = /Mac/.test(navigator.platform);

const CATEGORIES = [
  ["optimization", "Optimization"],
  ["utility", "Utility"],
  ["decoration", "Decoration"],
  ["adventure", "Adventure"],
  ["technology", "Technology"],
  ["magic", "Magic"],
  ["storage", "Storage"],
  ["worldgen", "World gen"],
  ["mobs", "Mobs"],
  ["equipment", "Equipment"],
  ["food", "Food"],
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
  pseudo: saved.pseudo ?? "Player",
  page: saved.page ?? "home",
  selected: saved.selected ?? null,
  migrated: saved.migrated ?? false,
};
const save = () => localStorage.setItem("facet.settings", JSON.stringify(settings));

const state = {
  versions: null,
  ramMax: 8192,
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
  running: null, // id de l'instance en cours de jeu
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
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

function formatDuration(sec) {
  if (!sec) return "never played";
  const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${Math.max(1, m)}m`;
}

const gb = (mb) => `${(mb / 1024).toFixed(mb % 1024 ? 1 : 0)} GB`;

let toastTimer;
function toast(msg) {
  $("toast").textContent = msg;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 2600);
}

const playerName = () => state.account || settings.pseudo || "Player";
const instIcon = (inst) => V.icon(inst.id || inst.name);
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
  const stop = (fn) => (e) => {
    e.stopPropagation();
    fn(e);
  };
  return el(
    "div",
    {
      class: `instance-card${selected ? " selected" : ""}`,
      role: "button",
      tabindex: "0",
      title: "Double-click to play",
      onclick: () => select(inst.id),
      ondblclick: () => {
        select(inst.id);
        play();
      },
    },
    el("img", { src: instIcon(inst), alt: "" }),
    el(
      "div",
      { class: "card-body" },
      el("strong", {}, inst.name),
      el(
        "div",
        { class: "chips-row" },
        el("span", { class: "mini" }, inst.version),
        el("span", { class: "mini" }, loaderLabel(inst.loader)),
        state.running === inst.id
          ? el("span", { class: "badge" }, "En jeu")
          : el("span", { class: "stat" }, icon("clock"), formatDuration(inst.playtime_secs)),
        inst.loader === "fabric" ? el("span", { class: "stat" }, icon("puzzle"), `${inst.mods.length}`) : null,
      ),
    ),
    el(
      "div",
      { class: "actions" },
      selected
        ? el("button", { class: "btn small btn-light", onclick: stop(() => play()) }, icon("play"), "Play")
        : el("button", { class: "btn small", onclick: stop(() => select(inst.id)) }, "Select"),
      el("button", { class: "icon-btn", title: "More actions", onclick: stop((e) => openCardMenu(inst, e.currentTarget)) }, icon("dots")),
    ),
  );
}

function formatLastPlayed(ts) {
  if (!ts) return "Never played";
  const days = Math.floor((Date.now() / 1000 - ts) / 86400);
  if (days <= 0) return "Played today";
  if (days === 1) return "Played yesterday";
  if (days < 30) return `Played ${days} days ago`;
  return `Played ${new Date(ts * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric" })}`;
}

function renderInstances() {
  const inst = cur();
  if (!inst) return;

  // page Instances (filtrée par la recherche)
  const q = $("inst-search").value.trim().toLowerCase();
  const shown = state.instances.filter((i) => !q || `${i.name} ${i.version} ${i.loader}`.toLowerCase().includes(q));
  $("inst-count").textContent = state.instances.length;
  $("instance-grid").replaceChildren(
    ...(shown.length ? shown.map(instanceCard) : [el("p", { class: "empty-state" }, "No instance matches.")]),
  );

  // raccourcis dans la barre latérale : l'instance choisie et les deux dernières jouées
  const recent = [inst, ...[...state.instances].filter((i) => i.id !== inst.id).sort((a, b) => (b.last_played || 0) - (a.last_played || 0))].slice(0, 3);
  $("side-instances").replaceChildren(
    ...recent.map((i) =>
      el(
        "button",
        { class: i.id === inst.id ? "current" : "", title: i.name, onclick: () => select(i.id) },
        el("img", { src: instIcon(i), alt: i.name }),
      ),
    ),
  );

  renderRecent();

  // sélecteur sous le bouton Jouer
  $("picker-icon").src = instIcon(inst);
  $("picker-name").textContent = inst.name;
  const extra = state.running === inst.id ? "Playing" : formatLastPlayed(inst.last_played);
  $("picker-meta").textContent = `${inst.version} · ${loaderLabel(inst.loader)} · ${extra}`;
  $("dock-play").title = `Play "${inst.name}"`;

  $("vanilla-banner").hidden = inst.loader === "fabric";
  $("mods-instance").textContent = inst.name;
  $("installed-count").textContent = inst.mods.length;
}

/** Accueil : les 3 dernières instances jouées (celle en cours de jeu toujours en premier). */
function renderRecent() {
  const byDate = [...state.instances].sort((a, b) => (b.last_played || 0) - (a.last_played || 0));
  const running = byDate.find((i) => i.id === state.running);
  const list = [...(running ? [running] : []), ...byDate.filter((i) => i !== running)].slice(0, 3);
  $("recent-list").replaceChildren(
    ...list.map((inst) => {
      const isRunning = inst.id === state.running;
      const isLaunching = state.busy && state.launching?.id === inst.id;
      const mode = isLaunching ? ` js-play ${state.playMode === "running" ? "running" : "loading"}` : "";
      const playBtn = el(
        "button",
        {
          class: `gem small${mode}`,
          disabled: state.busy ? "" : null,
          onclick: () => {
            select(inst.id);
            play();
          },
        },
        icon("play"),
        el("span", { class: isLaunching ? "js-play-label" : "" }, isLaunching ? state.playLabel : "PLAY"),
      );
      if (isLaunching) playBtn.style.setProperty("--p", state.progress || 0);
      return el(
        "div",
        { class: `recent-row${isRunning ? " running" : ""}`, ondblclick: () => (select(inst.id), play()) },
        el("img", { src: instIcon(inst), alt: "" }),
        el(
          "div",
          { class: "card-body" },
          el("strong", {}, inst.name),
          el(
            "div",
            { class: "meta" },
            `${loaderLabel(inst.loader)} ${inst.version} ·`,
            isRunning ? el("span", { class: "live" }, "Playing now") : formatLastPlayed(inst.last_played),
          ),
        ),
        playBtn,
        el("button", { class: "icon-btn", title: "Edit instance", onclick: () => openEditor(inst) }, icon("settings")),
      );
    }),
  );
}

/** Menu du sélecteur : toutes les instances, puis les actions sur l'instance choisie. */
function openInstMenu() {
  const inst = cur();
  const action = (ic, label, fn) =>
    el("button", { class: "action", onclick: () => (closeInstMenu(), fn()) }, icon(ic), label);
  $("inst-menu").replaceChildren(
    ...state.instances.map((i) =>
      el(
        "button",
        { class: i.id === inst.id ? "current" : "", onclick: () => (closeInstMenu(), select(i.id)) },
        el("img", { src: instIcon(i), alt: "" }),
        el("span", {}, el("strong", {}, i.name), el("small", {}, `${i.version} · ${loaderLabel(i.loader)}`)),
      ),
    ),
    el("hr"),
    action("edit", "Edit instance", () => openEditor(cur())),
    action("puzzle", "Manage mods", () => showPage("mods")),
    action("folder", "Open folder", openInstance),
    action("plus", "New instance", () => openEditor(null)),
  );
  $("inst-menu").hidden = false;
}
const closeInstMenu = () => ($("inst-menu").hidden = true);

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
    ...list.map((v) => el("option", { value: v.id }, v.id === state.versions.latest_release ? `${v.id} (latest)` : v.id)),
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
    const copy = await persist({ ...inst, id: "", name: `${inst.name} (copy)` });
    select(copy.id);
    toast("Instance duplicated (settings and mods, without worlds)");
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
    toast(`"${inst.name}" moved to the trash`);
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
  $("edit-title").textContent = creating ? "New instance" : `Edit "${inst.name}"`;
  $("edit-submit").textContent = creating ? "Create" : "Save";
  $("edit-name").value = base.name;
  fillVersionSelect($("edit-version"), base.version);
  $("edit-loader").value = base.loader;
  $("edit-ram").replaceChildren(
    el("option", { value: "" }, `Default (${gb(settings.ram)})`),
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
  const seed = state.editing?.id || $("edit-name").value || "new";
  $("edit-icon").src = V.icon(seed);
}
$("edit-name").oninput = updateEditIcon;
$("edit-loader").onchange = updateEditIcon;
$("edit-cancel").onclick = () => ($("edit-modal").hidden = true);

$("edit-form").onsubmit = async (e) => {
  e.preventDefault();
  const name = $("edit-name").value.trim();
  if (!name) {
    $("edit-error").textContent = "Give the instance a name.";
    $("edit-error").hidden = false;
    return;
  }
  const creating = !state.editing;
  const inst = {
    ...(state.editing || { id: "", mods: [] }),
    name,
    version: $("edit-version").value,
    loader: $("edit-loader").value,
    ram_mb: $("edit-ram").value ? Number($("edit-ram").value) : null,
  };
  try {
    const savedInst = await persist(inst);
    $("edit-modal").hidden = true;
    select(savedInst.id);
    toast(creating ? `"${savedInst.name}" created` : "Instance saved");
  } catch (err) {
    $("edit-error").textContent = String(err);
    $("edit-error").hidden = false;
  }
};

/** Première instance quand il n'y en a aucune (ou reprise de l'ancienne configuration). */
async function createDefault(from = {}) {
  const inst = await persist({
    id: from.id || "",
    name: from.name || "My instance",
    version: from.version || state.versions?.latest_release || "26.3",
    loader: from.loader || "fabric",
    mods: from.mods || [],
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
  for (const n of document.querySelectorAll(".rail-item[data-page]")) {
    if (n.dataset.page === page) n.setAttribute("aria-current", "page");
    else n.removeAttribute("aria-current");
  }
  for (const p of document.querySelectorAll(".page")) p.hidden = p.id !== `page-${page}`;
  $("account-menu").hidden = true;
  document.body.classList.toggle("on-home", page === "home");
  closeInstMenu();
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
  toast(switching ? `"${inst.name}" switched to Fabric to use mods` : on ? `${title} added to "${inst.name}"` : `${title} removed`);
}

function installButton(m) {
  const installed = cur().mods.includes(m.slug);
  const btn = el(
    "button",
    { class: `btn small ${installed ? "is-installed" : "btn-light"}` },
    icon(installed ? "check" : "download"),
    installed ? "Installed" : "Install",
  );
  btn.addEventListener("mouseenter", () => installed && (btn.lastChild.textContent = "Remove"));
  btn.addEventListener("mouseleave", () => installed && (btn.lastChild.textContent = "Installed"));
  btn.addEventListener("click", async () => {
    await setInstalled(m.slug, !installed, m.title);
    renderMods(false);
  });
  return btn;
}

function modIcon(m, cls) {
  return el("img", {
    class: cls,
    src: m.icon_url || V.blockIcon(m.slug),
    alt: "",
    loading: "lazy",
    onerror: (e) => (e.target.src = V.blockIcon(m.slug)),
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
      el("h3", {}, m.title, m.author ? el("span", { class: "by" }, `by ${m.author}`) : null),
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
    $("mod-grid").replaceChildren(el("p", { class: "empty-state" }, `Cannot reach Modrinth: ${e}`));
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
      `${inst.mods.length} mod(s) installed when "${inst.name}" (${inst.version}) launches, plus their dependencies.`,
    );
    await loadDetails(inst.mods);
    const list = inst.mods.map((s) => state.details.get(s) || { slug: s, title: s, description: "", downloads: 0, categories: [] });
    grid.replaceChildren(
      ...(list.length ? list.map(modCard) : [el("p", { class: "empty-state" }, "No mods yet. Go to Discover to add some.")]),
    );
    return;
  }

  if (fetch) return search(true);
  $("results-info").textContent = state.total ? `${formatCount(state.total)} mods for Fabric ${inst.version}` : "";
  grid.replaceChildren(
    ...(state.hits.length ? state.hits.map(modCard) : [el("p", { class: "empty-state" }, "No mods found for this search.")]),
  );
  $("load-more").hidden = state.hits.length >= state.total;
}

// ---------- Compte ----------

function renderAccount() {
  const name = playerName();
  const avatar = V.avatar(name);
  for (const id of ["chip-avatar", "settings-avatar"]) $(id).src = avatar;
  $("chip-name").textContent = name;
  $("welcome-avatar").src = avatar;
  $("welcome-name").textContent = name;
  $("hero-name").textContent = name;
  $("chip-kind").textContent = state.account ? "Microsoft account" : "Offline";
  $("menu-name").textContent = name;
  $("menu-kind").textContent = state.account ? "Microsoft account" : "Offline (singleplayer only)";
  $("menu-login").hidden = !!state.account;
  $("menu-logout").hidden = !state.account;
  $("account-offline").hidden = !!state.account;
  $("account-ms").hidden = !state.account;
  $("ms-name").textContent = state.account || "";
  $("login").hidden = !!state.account;
  $("logout").hidden = !state.account;
}

/** Skin du compte Microsoft sur la bannière ; sans compte, le skin de Facet. */
async function loadSkin() {
  if (!state.player) return;
  let skin = null;
  try {
    skin = state.account ? await invoke("skin") : null;
  } catch (e) {
    log(`Skin: ${e}`);
  }
  const url = skin ? `data:image/png;base64,${btoa(String.fromCharCode(...skin.png))}` : null;
  state.player.setSkin(url, skin?.slim);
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
    loadSkin();
    toast(`Signed in as ${state.account}`);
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
  loadSkin();
}

// ---------- Mémoire par défaut ----------

function renderRam() {
  $("ram").value = settings.ram;
  $("ram-value").textContent = gb(settings.ram);
  for (const b of $("ram-presets").children) b.classList.toggle("active", Number(b.dataset.mb) === settings.ram);
}

// ---------- Lancement et console ----------

const playButtons = () => document.querySelectorAll(".js-play");

function setProgress(fraction) {
  const p = Math.max(0, Math.min(1, fraction));
  state.progress = p;
  for (const b of playButtons()) b.style.setProperty("--p", p);
  $("status-progress").style.setProperty("--p", p);
  $("status-progress").parentElement.classList.toggle("on", p > 0);
}

function setPlayLabel(text) {
  state.playLabel = text;
  for (const l of document.querySelectorAll(".js-play-label")) l.textContent = text;
}

function setStatus(text, isError = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", isError);
}

function setPlay(mode) {
  // mode : idle | loading | running
  state.busy = mode !== "idle";
  for (const b of playButtons()) {
    b.disabled = mode !== "idle";
    b.classList.toggle("running", mode === "running");
    b.classList.toggle("loading", mode === "loading");
  }
  state.playMode = mode;
  renderRecent();
  setPlayLabel(mode === "running" ? "PLAYING" : mode === "loading" ? "PREPARING…" : "PLAY");
  state.player?.setMode(mode);
  document.body.classList.toggle("in-game", mode === "running");
  $("console-dot").className = `dot${mode === "loading" ? " busy" : mode === "running" ? " running" : ""}`;
}

function log(line) {
  const l = $("log");
  l.textContent += line + "\n";
  l.scrollTop = l.scrollHeight;
  $("console-count").textContent = ++state.logLines;
}

function toggleConsole(open = !$("console").classList.contains("open")) {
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
      setPlayLabel(`${pct} %`);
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
      setStatus(`"${state.launching?.name}" is running, have fun!`);
      setPlay("running");
      state.running = state.launching?.id;
      renderInstances();
      break;
  }
});

async function play() {
  if (state.busy) return;
  const inst = cur();
  state.launching = inst;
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
        offline_name: state.account ? null : settings.pseudo || "Player",
      },
    });
    setStatus("");
  } catch (err) {
    setStatus(String(err), true);
    log(`ERREUR : ${err}`);
    toggleConsole(true);
  } finally {
    setPlay("idle");
    setProgress(0);
    state.running = null;
    // le temps de jeu est enregistré par le Rust : on relit les instances
    await reloadInstances();
    renderInstances();
  }
}

/** Éclats de cristal qui jaillissent d'un bouton Jouer, puis retombent en s'effaçant. */
function burst(button) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const r = button.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const colors = ["#f1efff", "#c4bef4", "#afa9ec", "#7f77dd", "#ffffff"];
  const count = r.width > 200 ? 22 : 12;
  for (let i = 0; i < count; i++) {
    const size = 7 + Math.random() * 9;
    const angle = (i / count) * Math.PI * 2 + Math.random() * 0.4;
    const dist = (r.width > 200 ? 90 : 50) + Math.random() * 70;
    const dx = Math.cos(angle) * dist, dy = Math.sin(angle) * dist * 0.7;
    const spin = (Math.random() - 0.5) * 540;
    const s = el("i", { class: "shard" });
    s.style.cssText = `left:${cx - size / 2}px;top:${cy - size / 2}px;width:${size}px;height:${size * 1.4}px;background:${colors[i % colors.length]}`;
    document.body.append(s);
    s.animate(
      [
        { transform: "translate(0, 0) rotate(0) scale(.4)", opacity: 1 },
        { transform: `translate(${dx}px, ${dy}px) rotate(${spin / 2}deg) scale(1)`, opacity: 1, offset: 0.45 },
        { transform: `translate(${dx * 1.15}px, ${dy + 40}px) rotate(${spin}deg) scale(.6)`, opacity: 0 },
      ],
      { duration: 800 + Math.random() * 400, easing: "cubic-bezier(.2, .7, .3, 1)" },
    ).onfinish = () => s.remove();
  }
}
// en phase de capture : avant que play() ne désactive le bouton
document.addEventListener(
  "click",
  (e) => {
    const b = e.target.closest(".gem");
    if (b && !b.disabled && !state.busy) burst(b);
  },
  true,
);

// ---------- Branchements ----------

for (const b of playButtons()) b.onclick = play;
for (const n of document.querySelectorAll(".rail-item[data-page]")) n.onclick = () => showPage(n.dataset.page);
$("inst-search").oninput = () => renderInstances();
for (const b of document.querySelectorAll("[data-goto]")) b.onclick = () => showPage(b.dataset.goto);
$("new-instance-link").onclick = () => openEditor(null);
$("inst-picker").onclick = (e) => {
  e.stopPropagation();
  $("inst-menu").hidden ? openInstMenu() : closeInstMenu();
};

$("account-chip").onclick = (e) => {
  e.stopPropagation();
  $("account-menu").hidden = !$("account-menu").hidden;
};
document.addEventListener("click", (e) => {
  if (!$("account-menu").contains(e.target)) $("account-menu").hidden = true;
  if (!e.target.closest("#console, #console-toggle")) toggleConsole(false);
  if (!e.target.closest("#inst-menu")) closeInstMenu();
  if (!$("card-menu").contains(e.target)) $("card-menu").hidden = true;
});
$("menu-login").onclick = login;
$("menu-logout").onclick = logout;
$("login").onclick = login;
$("logout").onclick = logout;
$("login-close").onclick = () => ($("login-modal").hidden = true);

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
document.addEventListener("keydown", (e) => {
  if ((IS_MAC ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    quickSearch();
  }
  if (e.key === "Escape") {
    for (const id of ["account-menu", "card-menu", "inst-menu", "login-modal", "edit-modal", "delete-modal", "news-modal"]) $(id).hidden = true;
    toggleConsole(false);
    FacetSelect.close();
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
$("open-data").onclick = () => invoke("open_folder", { sub: "" });
$("open-trash").onclick = () => invoke("open_folder", { sub: "trash" });

$("console-toggle").onclick = () => toggleConsole();
$("console-close").onclick = () => toggleConsole(false);
$("console-clear").onclick = () => {
  $("log").textContent = "";
  state.logLines = 0;
  $("console-count").textContent = 0;
};
$("console-copy").onclick = async () => {
  await navigator.clipboard.writeText($("log").textContent);
  toast("Log copied");
};

// ---------- Actualités (notes de version Minecraft Java) ----------

const news = { items: [] };

function formatDate(iso) {
  const d = new Date(iso);
  return isNaN(d) ? "" : d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}
const kindLabel = (k) => (k === "release" ? "Release" : "Snapshot");

async function loadNews() {
  $("news").replaceChildren(el("div", { class: "news-skeleton" }), el("div", { class: "news-skeleton" }), el("div", { class: "news-skeleton" }));
  try {
    news.items = await invoke("news");
    renderNews();
  } catch (e) {
    $("news").replaceChildren(el("p", { class: "empty-state" }, `News unavailable: ${e}`));
  }
}

function renderNews() {
  const list = news.items.slice(0, 4);
  $("news").replaceChildren(
    ...list.map((n, i) =>
      el(
        "button",
        { class: "news-card", onclick: () => openNews(n) },
        el("img", { src: n.image, alt: "", loading: "lazy", onerror: (e) => (e.target.style.visibility = "hidden") }),
        el(
          "div",
          { class: "news-body" },
          el("div", { class: "news-meta" }, el("span", { class: `tag ${n.kind}` }, kindLabel(n.kind)), formatDate(n.date)),
          el("h3", {}, n.title),
          el("p", {}, n.summary),
        ),
      ),
    ),
  );
}

/** Recopie le HTML de Mojang en ne gardant que des balises sûres (texte, titres, listes, code, liens). */
function cleanHtml(html) {
  const ALLOWED = new Set(["P", "H1", "H2", "H3", "UL", "OL", "LI", "CODE", "STRONG", "EM", "B", "I", "BR", "A"]);
  const doc = new DOMParser().parseFromString(html, "text/html");
  const copy = (node) => {
    const out = document.createDocumentFragment();
    for (const c of node.childNodes) {
      if (c.nodeType === Node.TEXT_NODE) out.append(c.textContent);
      else if (c.nodeType === Node.ELEMENT_NODE) {
        if (!ALLOWED.has(c.tagName)) {
          out.append(copy(c));
          continue;
        }
        const e = document.createElement(c.tagName === "A" ? "span" : c.tagName);
        if (c.tagName === "A") {
          // les liens s'ouvrent dans le navigateur, seulement en https
          const href = c.getAttribute("href") || "";
          if (href.startsWith("https://")) {
            const a = document.createElement("a");
            a.href = "#";
            a.onclick = (ev) => (ev.preventDefault(), invoke("open_url", { url: href }));
            a.append(copy(c));
            out.append(a);
            continue;
          }
        }
        e.append(copy(c));
        out.append(e);
      }
    }
    return out;
  };
  return copy(doc.body);
}

async function openNews(n) {
  $("news-image").src = n.image;
  $("news-tag").textContent = kindLabel(n.kind);
  $("news-tag").className = `tag ${n.kind}`;
  $("news-title").textContent = n.title;
  $("news-date").textContent = formatDate(n.date);
  $("news-text").replaceChildren(el("p", { class: "muted" }, n.summary), el("p", { class: "muted small" }, "Loading…"));
  $("news-modal").hidden = false;
  $("news-modal").querySelector(".reader").scrollTop = 0;
  try {
    $("news-text").replaceChildren(cleanHtml(await invoke("news_body", { contentPath: n.content_path })));
  } catch (e) {
    $("news-text").replaceChildren(el("p", {}, n.summary), el("p", { class: "error small" }, String(e)));
  }
}
$("news-close").onclick = () => ($("news-modal").hidden = true);
$("news-modal").onclick = (e) => e.target === $("news-modal") && ($("news-modal").hidden = true);

// Les erreurs de l'interface vont dans le journal (sinon elles sont invisibles dans l'app).
window.addEventListener("error", (e) => log(`UI error: ${e.message} (${e.filename?.split("/").pop()}:${e.lineno})`));
window.addEventListener("unhandledrejection", (e) => log(`UI error: ${e.reason}`));

// ---------- Démarrage ----------

(async function init() {
  FacetSelect.enhanceAll();
  setPlay("idle");
  $("pseudo").value = settings.pseudo;
  $("snapshots").checked = settings.snapshots;

  const totalRam = await invoke("system_ram_mb");
  state.ramMax = Math.max(2048, Math.floor((totalRam * 0.75) / 512) * 512);
  $("ram").max = state.ramMax;
  $("ram-max").textContent = `of ${Math.round(totalRam / 1024)} GB`;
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
    setStatus(`Cannot load versions: ${err}`, true);
  }
  await reloadInstances();
  await migrateOldSettings();
  if (!state.instances.length) await createDefault();
  if (!state.instances.some((i) => i.id === settings.selected)) settings.selected = state.instances[0].id;
  save();

  try {
    state.player = FacetSkin.mount($("player-3d"), document.querySelector(".hero"));
    loadSkin();
  } catch (e) {
    log(`3D player unavailable: ${e}`);
  }
  renderInstances();
  showPage(["home", "instances", "mods", "settings"].includes(settings.page) ? settings.page : "home");
  loadNews();
  loadDetails(cur().mods);
})();
