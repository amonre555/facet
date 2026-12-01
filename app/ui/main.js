// Interface de Facet. Parle au Rust via `invoke` (commandes) et `listen` (événements).
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);
const V = window.Voxel;
const IS_MAC = /Mac/.test(navigator.platform);

// Toutes les catégories de mods de Modrinth, dans l'ordre du site
const CATEGORIES = [
  ["adventure", "Adventure"],
  ["cursed", "Cursed"],
  ["decoration", "Decoration"],
  ["economy", "Economy"],
  ["equipment", "Equipment"],
  ["food", "Food"],
  ["game-mechanics", "Game mechanics"],
  ["library", "Library"],
  ["magic", "Magic"],
  ["management", "Management"],
  ["minigame", "Minigame"],
  ["mobs", "Mobs"],
  ["optimization", "Optimization"],
  ["social", "Social"],
  ["storage", "Storage"],
  ["technology", "Technology"],
  ["transportation", "Transportation"],
  ["utility", "Utility"],
  ["worldgen", "World generation"],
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
  packRestored: saved.packRestored ?? false,
  onboarded: saved.onboarded ?? false,
  // filtres de la page Mods, gardés d'une fois sur l'autre
  modFilters: { categories: [], environment: null, openSource: false, hideInstalled: false, ...saved.modFilters },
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
  kind: "mod", // mod | resourcepack | shader
  files: {}, // fichiers scannés par type : { mod: { inst, list } … }
  query: "",
  sort: "relevance",
  hits: [],
  total: 0,
  searchSeq: 0,
  logLines: 0,
  perfPack: [], // pack de performance par défaut (Sodium, Lithium…)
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
/** Message temporaire : il tombe du haut avec un rebond, puis remonte en fondu. */
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.remove("leaving");
  t.hidden = true;
  void t.offsetWidth; // relance l'animation d'arrivée même si un message était déjà affiché
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.classList.add("leaving");
    toastTimer = setTimeout(() => ((t.hidden = true), t.classList.remove("leaving")), 220);
  }, 2600);
}

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");

/**
 * Fait défiler un nombre jusqu'à sa valeur (temps de jeu, nombre de mods…).
 * Part de la dernière valeur affichée par cet élément, ou de 0.
 */
function countTo(node, value, format = String, from = node._count ?? 0) {
  node._count = value;
  cancelAnimationFrame(node._countRaf);
  if (reduceMotion.matches || from === value) {
    node.textContent = format(value);
    return;
  }
  const start = performance.now(), dur = value > from ? 700 : 350;
  const step = (now) => {
    const k = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - k, 3);
    node.textContent = format(Math.round(from + (value - from) * eased));
    if (k < 1) node._countRaf = requestAnimationFrame(step);
  };
  node._countRaf = requestAnimationFrame(step);
}

const COUNT_FORMATS = { duration: formatDuration, plain: String };

/** Les nombres marqués data-count d'une liste qui vient d'apparaître défilent depuis 0. */
function countIn(container) {
  for (const n of container.querySelectorAll("[data-count]")) {
    const value = Number(n.dataset.count);
    // une durée part d'une minute : « never played » ne doit pas clignoter au départ
    if (value) countTo(n, value, COUNT_FORMATS[n.dataset.format] || String, n.dataset.format === "duration" ? Math.min(60, value) : 0);
  }
}

const playerName = () => state.account || settings.pseudo || "Player";
/** Icône d'une instance : celle choisie (île, bloc, image), sinon l'île générée depuis son id. */
function iconSrc(icon, seed) {
  if (icon?.startsWith("data:image/")) return icon;
  if (icon?.startsWith("block:")) return V.blockTile(icon.slice(6));
  if (icon?.startsWith("island:")) return V.icon(icon.slice(7));
  return V.icon(seed);
}
const instIcon = (inst) => iconSrc(inst.icon, inst.id || inst.name);
const LOADERS = { vanilla: "Vanilla", fabric: "Fabric", quilt: "Quilt", forge: "Forge", neoforge: "NeoForge" };
const loaderLabel = (l) => LOADERS[l] || "Vanilla";
/** Loaders qui chargent des mods ; Fabric et Quilt partagent les mods Fabric et le pack de performance. */
const hasMods = (l) => !!l && l !== "vanilla";
const fabricLike = (l) => l === "fabric" || l === "quilt";

// ---------- Instances ----------

/** L'instance sélectionnée (il y en a toujours au moins une). */
function cur() {
  return state.instances.find((i) => i.id === settings.selected) || state.instances[0];
}

function select(id) {
  settings.selected = id;
  save();
  state.hits = [];
  state.files = {};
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

// ---------- Modpacks Modrinth (.mrpack) ----------

$("import-pack").onclick = async () => {
  const btn = $("import-pack");
  btn.disabled = true;
  try {
    const inst = await invoke("import_mrpack");
    if (!inst) return; // annulé
    await reloadInstances();
    select(inst.id);
    toast(`"${inst.name}" imported`);
  } catch (e) {
    toast(String(e));
    log(`Modpack: ${e}`);
  } finally {
    btn.disabled = false;
  }
};

async function exportPack(inst) {
  toast(`Exporting "${inst.name}"…`);
  try {
    const path = await invoke("export_mrpack", { id: inst.id, name: inst.name });
    if (path) toast(`Saved to ${path.split(/[\\/]/).pop()}`);
  } catch (e) {
    toast(String(e));
  }
}

/** Ouvre la page Mods directement sur les mods installés de cette instance. */
function openMods(inst, view = "installed") {
  if (inst.id !== cur()?.id) select(inst.id);
  state.kind = "mod";
  state.view = view;
  showPage("mods");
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
          : el("span", { class: "stat" }, icon("clock"), el("span", { "data-count": inst.playtime_secs || 0, "data-format": "duration" }, formatDuration(inst.playtime_secs))),
        hasMods(inst.loader) ? el("span", { class: "stat" }, icon("puzzle"), el("span", { "data-count": inst.mods.length }, `${inst.mods.length}`)) : null,
      ),
    ),
    el(
      "div",
      { class: "actions" },
      selected
        ? el("button", { class: "btn small btn-light", onclick: stop(() => play()) }, icon("play"), "Play")
        : el("button", { class: "btn small", onclick: stop(() => select(inst.id)) }, "Select"),
      el("button", { class: "btn small", title: "Mods, resource packs and shaders", onclick: stop(() => openMods(inst)) }, icon("puzzle"), "Mods"),
      el("button", { class: "icon-btn", title: "More actions", onclick: stop((e) => openCardMenu(inst, e.currentTarget)) }, icon("dots")),
    ),
  );
}

/** Page Mods : choisir l'instance à modifier sans quitter la page. */
function fillModsInstance() {
  const sel = $("mods-instance");
  sel.replaceChildren(...state.instances.map((i) => el("option", { value: i.id }, `${i.name} — ${i.version} ${loaderLabel(i.loader)}`)));
  sel.value = cur()?.id;
}
$("mods-instance").onchange = (e) => select(e.target.value);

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
  countTo($("inst-count"), state.instances.length);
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

  $("vanilla-banner").hidden = bannerHidden(inst);
  fillModsInstance();
  countTo($("installed-count"), inst.mods.length);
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
          disabled: state.busy && !(isLaunching && state.playMode === "running") ? "" : null,
          onclick: () => {
            if (isLaunching && state.playMode === "running") return askStop();
            select(inst.id);
            play();
          },
        },
        icon("play"),
        el("span", { class: isLaunching ? "js-play-label" : "" }, isLaunching ? state.playLabel : "PLAY"),
      );
      if (isLaunching) playBtn.style.setProperty("--p", state.progress || 0);
      if (isLaunching && state.confirmStop) playBtn.classList.add("confirm-stop");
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
        el("button", { class: "icon-btn", title: "Manage mods", onclick: () => openMods(inst) }, icon("puzzle")),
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
    action("puzzle", "Manage mods", () => openMods(cur())),
    action("layers", "Worlds & screenshots", () => openInstanceContent(cur())),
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

/** Page Mods : bannière « il faut un loader » (mods sans loader, shaders hors Fabric / Quilt). */
function bannerHidden(inst) {
  if (state.kind === "resourcepack") return true;
  if (state.kind === "shader") return fabricLike(inst.loader);
  return hasMods(inst.loader);
}

/** `version` est-elle au moins aussi récente que `oldest` ? (la liste de Mojang va du plus récent au plus ancien) */
function atLeast(version, oldest) {
  const list = state.versions?.versions;
  if (!list) return true;
  const i = list.findIndex((v) => v.id === version);
  const cut = list.findIndex((v) => v.id === oldest);
  return i === -1 || cut === -1 || i <= cut;
}
/** Fabric n'existe qu'à partir du snapshot 18w43b (1.14). */
const fabricOk = (version) => atLeast(version, "18w43b");
/** Première version prise en charge par chaque loader (Forge et NeoForge : installateurs récents). */
const LOADER_SINCE = { fabric: "18w43b", quilt: "18w43b", forge: "1.17", neoforge: "1.20.2" };
const loaderOk = (loader, version) => !LOADER_SINCE[loader] || atLeast(version, LOADER_SINCE[loader]);

/** Dans l'éditeur : versions trop anciennes → Vanilla obligatoire. */
function syncEditLoader() {
  const version = $("edit-version").value;
  const off = [];
  for (const o of $("edit-loader").options) {
    o.disabled = !loaderOk(o.value, version);
    if (o.disabled) off.push(o.textContent);
  }
  if ($("edit-loader").selectedOptions[0]?.disabled) $("edit-loader").value = "vanilla";
  $("edit-loader-hint").textContent = off.length ? `Not available for ${version}: ${off.join(", ")}.` : "";
  $("edit-loader-hint").hidden = !off.length;
  $("edit-mods-label").hidden = !!state.editing || !fabricLike($("edit-loader").value);
  checkEditCompat();
}

/** Éditeur : prévient si des mods de l'instance n'existent pas pour la version choisie. */
async function checkEditCompat() {
  const hint = $("edit-compat");
  hint.hidden = true;
  const inst = state.editing;
  const version = $("edit-version").value;
  const loader = $("edit-loader").value;
  if (!inst || !hasMods(loader)) return;
  const slugs = wantedMods(inst);
  const missing = await unavailableMods(slugs, version, loader);
  // l'utilisateur a pu changer de version pendant la vérification
  if (state.editing !== inst || $("edit-version").value !== version || !missing.length) return;
  await loadDetails(missing);
  const names = missing.map(modName);
  const list = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");
  hint.textContent = `${missing.length === 1 ? "1 mod is" : `${missing.length} mods are`} not available for ${version} yet: ${list}. ${missing.length === 1 ? "It" : "They"} will be skipped.`;
  hint.hidden = false;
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
  else if (act === "content") openInstanceContent(inst);
  else if (act === "mods") openMods(inst);
  else if (act === "export") exportPack(inst);
  else if (act === "delete") {
    state.menuFor = inst;
    $("delete-name").textContent = inst.name;
    $("delete-modal").hidden = false;
  }
};

$("delete-cancel").onclick = () => ($("delete-modal").hidden = true);
$("relogin-cancel").onclick = () => ($("relogin-modal").hidden = true);
$("relogin-confirm").onclick = () => {
  $("relogin-modal").hidden = true;
  login();
};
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
  $("edit-mods").value = "perf";
  syncEditLoader();
  $("edit-ram").replaceChildren(
    el("option", { value: "" }, `Default (${gb(settings.ram)})`),
    ...[2048, 3072, 4096, 6144, 8192, 12288, 16384]
      .filter((mb) => mb <= state.ramMax)
      .map((mb) => el("option", { value: mb }, gb(mb))),
  );
  $("edit-ram").value = base.ram_mb ?? "";
  state.editIcon = base.icon || null;
  $("icon-grid").hidden = true;
  $("edit-jvm").value = base.jvm_args || "";
  $("edit-java").value = base.java_path || "";
  $("edit-width").value = base.width || "";
  $("edit-height").value = base.height || "";
  $("edit-fullscreen").checked = !!base.fullscreen;
  $("edit-advanced").open = !!(base.jvm_args || base.java_path || base.width || base.fullscreen);
  $("edit-error").hidden = true;
  updateEditIcon();
  $("edit-modal").hidden = false;
  $("edit-name").focus();
}

function updateEditIcon() {
  const seed = state.editing?.id || $("edit-name").value || "new";
  $("edit-icon").src = iconSrc(state.editIcon, seed);
}

/** Choix de l'icône : îles, blocs, ou une image importée (réduite à 96×96). */
const ICON_CHOICES = [
  ...["aurora", "ember", "tide", "moss", "dusk", "frost"].map((s) => `island:${s}`),
  ...["herbe", "minerai", "roche"].map((k) => `block:${k}`),
];
function renderIconGrid() {
  const seed = state.editing?.id || $("edit-name").value || "new";
  const pick = (icon) => {
    state.editIcon = icon;
    updateEditIcon();
    renderIconGrid();
  };
  $("icon-grid").replaceChildren(
    el("button", { type: "button", class: `icon-choice${state.editIcon ? "" : " selected"}`, title: "Default", onclick: () => pick(null) }, el("img", { src: V.icon(seed), alt: "" })),
    ...ICON_CHOICES.map((c) =>
      el("button", { type: "button", class: `icon-choice${state.editIcon === c ? " selected" : ""}`, onclick: () => pick(c) }, el("img", { src: iconSrc(c, seed), alt: "" })),
    ),
    el(
      "button",
      { type: "button", class: `icon-choice upload${state.editIcon?.startsWith("data:") ? " selected" : ""}`, title: "Use an image", onclick: () => $("icon-file").click() },
      state.editIcon?.startsWith("data:") ? el("img", { src: state.editIcon, alt: "" }) : icon("plus"),
    ),
  );
}
$("edit-icon-btn").onclick = () => {
  $("icon-grid").hidden = !$("icon-grid").hidden;
  if (!$("icon-grid").hidden) renderIconGrid();
};
$("icon-file").onchange = (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  const img = new Image();
  img.onload = () => {
    // recadrée au centre et réduite : l'icône reste légère dans instance.json
    const c = document.createElement("canvas");
    c.width = c.height = 96;
    const side = Math.min(img.width, img.height);
    const g = c.getContext("2d");
    g.imageSmoothingEnabled = side > 96;
    g.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 96, 96);
    URL.revokeObjectURL(img.src);
    state.editIcon = c.toDataURL("image/png");
    updateEditIcon();
    renderIconGrid();
  };
  img.onerror = () => toast("This image cannot be read");
  img.src = URL.createObjectURL(file);
};
$("edit-name").oninput = updateEditIcon;
$("edit-loader").onchange = () => {
  updateEditIcon();
  syncEditLoader();
};
$("edit-version").onchange = syncEditLoader;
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
    ...(state.editing || { id: "", mods: $("edit-mods").value === "perf" ? [...state.perfPack] : [] }),
    name,
    version: $("edit-version").value,
    loader: $("edit-loader").value,
    ram_mb: $("edit-ram").value ? Number($("edit-ram").value) : null,
    icon: state.editIcon,
    jvm_args: $("edit-jvm").value.trim(),
    java_path: $("edit-java").value.trim() || null,
    width: $("edit-width").value && $("edit-height").value ? Number($("edit-width").value) : null,
    height: $("edit-width").value && $("edit-height").value ? Number($("edit-height").value) : null,
    fullscreen: $("edit-fullscreen").checked,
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

/** Une seule fois : remet le pack de performance dans les instances Fabric restées sans aucun mod. */
async function restorePackOnce() {
  if (settings.packRestored) return;
  for (const inst of state.instances) {
    if (fabricLike(inst.loader) && !inst.mods.length) {
      try {
        await persist({ ...inst, mods: [...state.perfPack] });
      } catch (e) {
        log(`Performance pack not restored for ${inst.name}: ${e}`);
      }
    }
  }
  settings.packRestored = true;
  save();
}

// ---------- Navigation ----------

/** Fait apparaître les enfants d'une liste l'un après l'autre (au changement de page, pas à chaque mise à jour). */
function stagger(container) {
  if (!container) return;
  [...container.children].forEach((c, i) => c.style.setProperty("--i", i));
  container.classList.remove("stagger-in");
  void container.offsetWidth; // relance l'animation
  container.classList.add("stagger-in");
  countIn(container);
  clearTimeout(container._stagger);
  container._stagger = setTimeout(() => container.classList.remove("stagger-in"), 1000);
}

/** Le trait blanc de la barre latérale glisse jusqu'à la page ouverte. */
function moveRailIndicator(animate = true) {
  const bar = $("rail-indicator");
  const item = document.querySelector('.rail-item[data-page][aria-current="page"]');
  if (!bar || !item) return;
  bar.classList.toggle("no-anim", !animate);
  bar.style.transform = `translateY(${item.offsetTop + item.offsetHeight / 2 - 10}px)`;
  bar.hidden = false;
}

const STAGGERED = { home: ["recent-list", "news"], instances: ["instance-grid"], settings: [], store: ["season-items", "store-grid"] };

function showPage(page) {
  const changed = settings.page !== page || !showPage.done;
  showPage.done = true;
  settings.page = page;
  save();
  for (const n of document.querySelectorAll(".rail-item[data-page]")) {
    if (n.dataset.page === page) n.setAttribute("aria-current", "page");
    else n.removeAttribute("aria-current");
  }
  moveRailIndicator(!!showPage.railReady);
  showPage.railReady = true;
  for (const p of document.querySelectorAll(".page")) p.hidden = p.id !== `page-${page}`;
  $("account-menu").hidden = true;
  document.body.classList.toggle("on-home", page === "home");
  closeInstMenu();
  storeShown(page === "store"); // la 3D de la boutique ne tourne que sur sa page
  if (changed) for (const id of STAGGERED[page] || []) stagger($(id));
  if (page === "settings" && state.account) loadCapes();
  if (page === "mods") {
    state.animateGrid = changed;
    renderMods();
  }
}

/**
 * Mods de la liste qui n'existent pas pour Fabric `version` (ils seront ignorés au lancement).
 * Résultat gardé en mémoire ; hors connexion, on ne signale rien.
 */
const compatCache = new Map();
async function unavailableMods(slugs, version, loader = cur()?.loader) {
  if (!slugs.length || !hasMods(loader) || !loaderOk(loader, version)) return [];
  const key = `${loader}|${version}|${[...slugs].sort().join(",")}`;
  if (!compatCache.has(key)) {
    try {
      compatCache.set(key, await invoke("unavailable_mods", { slugs, game: version, loader }));
    } catch (e) {
      console.warn(e);
      return [];
    }
  }
  return compatCache.get(key);
}
const modName = (slug) => state.details.get(slug)?.title || slug;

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
  const switching = on && !hasMods(inst.loader);
  await updateCurrent({ mods, loader: switching ? "fabric" : inst.loader });
  toast(switching ? `"${inst.name}" switched to Fabric to use mods` : on ? `${title} added to "${inst.name}"` : `${title} removed`);
}

function installButton(m) {
  if (state.kind !== "mod") return packButton(m);
  const installed = cur().mods.includes(m.slug);
  const just = installed && state.justInstalled === m.slug;
  const btn = el(
    "button",
    { class: `btn small ${installed ? "is-installed" : "btn-light"}${just ? " just-installed" : ""}` },
    icon(installed ? "check" : "download"),
    installed ? "Installed" : "Install",
  );
  btn.addEventListener("mouseenter", () => installed && (btn.lastChild.textContent = "Remove"));
  btn.addEventListener("mouseleave", () => installed && (btn.lastChild.textContent = "Installed"));
  btn.addEventListener("click", async () => {
    await setInstalled(m.slug, !installed, m.title);
    state.justInstalled = installed ? null : m.slug;
    clearTimeout(state.justTimer);
    state.justTimer = setTimeout(() => (state.justInstalled = null), 900);
    renderMods(false);
    if (!$("project-modal").hidden && project.page) renderProject(); // bouton de la page de détail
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
  const installed = state.kind === "mod" ? cur().mods.includes(m.slug) : !!packFile(m.slug);
  const tags = (m.categories || []).filter((c) => CAT_LABEL[c]).slice(0, 3).map((c) => CAT_LABEL[c]);
  return el(
    "article",
    { class: `mod-card${installed ? " installed" : ""}${installed && state.justInstalled === m.slug ? " just-installed" : ""}` },
    el("button", { class: "icon-link", title: "Details", onclick: () => openProject(m.slug) }, modIcon(m, "mod-icon")),
    el(
      "div",
      { class: "mod-body" },
      el("h3", {}, el("button", { class: "file-title", onclick: () => openProject(m.slug) }, m.title), m.author ? el("span", { class: "by" }, `by ${m.author}`) : null),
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

// ---------- Filtres (comme sur Modrinth) ----------

const filters = () => settings.modFilters;
const activeFilterCount = () => {
  const f = filters();
  return f.categories.length + (f.environment ? 1 : 0) + (f.openSource ? 1 : 0) + (f.hideInstalled ? 1 : 0);
};

/** Change les filtres, les garde, et relance la recherche (sauf « masquer les installés », fait sur place). */
function setFilters(changes) {
  const before = filters();
  settings.modFilters = { ...before, ...changes };
  save();
  renderFilters();
  const onlyLocal = Object.keys(changes).every((k) => k === "hideInstalled");
  if (onlyLocal) {
    state.animateGrid = true;
    renderMods(false);
  } else search(true);
}

function clearFilters() {
  setFilters({ categories: [], environment: null, openSource: false, hideInstalled: false });
}

function renderFilters() {
  const f = filters();
  $("categories").replaceChildren(
    ...CATEGORIES.map(([id, label]) => {
      const on = f.categories.includes(id);
      return el(
        "button",
        {
          class: "filter-cat",
          "aria-pressed": String(on),
          onclick: () =>
            setFilters({ categories: on ? f.categories.filter((c) => c !== id) : [...f.categories, id] }),
        },
        el("span", { class: "tick" }, icon("check")),
        label,
      );
    }),
  );
  for (const b of document.querySelectorAll("#env-filter [data-env]")) {
    b.setAttribute("aria-selected", String((b.dataset.env || null) === f.environment));
  }
  $("open-source").checked = f.openSource;
  $("hide-installed").checked = f.hideInstalled;
  const n = activeFilterCount();
  $("filter-count").textContent = n;
  $("filter-count").hidden = !n;
  $("filters-clear").hidden = !n;
}

for (const b of document.querySelectorAll("#env-filter [data-env]")) {
  b.onclick = () => setFilters({ environment: b.dataset.env || null });
}
$("open-source").onchange = (e) => setFilters({ openSource: e.target.checked });
$("hide-installed").onchange = (e) => setFilters({ hideInstalled: e.target.checked });
$("filters-clear").onclick = clearFilters;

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
    if (state.kind !== "mod") await loadFiles(false).catch(() => {}); // pour savoir ce qui est déjà installé
    const isMod = state.kind === "mod";
    const res = await invoke("search_mods", {
      query: state.query,
      game: version,
      kind: state.kind,
      loader: cur().loader,
      filters: {
        categories: isMod ? filters().categories : [],
        environment: isMod ? filters().environment : null,
        open_source: filters().openSource,
      },
      sort: state.sort,
      offset: state.hits.length,
    });
    if (seq !== state.searchSeq) return; // une recherche plus récente est partie entre-temps
    for (const h of res.hits) state.details.set(h.slug, h);
    state.hits = reset ? res.hits : state.hits.concat(res.hits);
    state.total = res.total;
    if (reset) state.animateGrid = true;
    renderMods(false);
  } catch (e) {
    if (seq !== state.searchSeq) return;
    $("mod-grid").replaceChildren(el("p", { class: "empty-state" }, `Cannot reach Modrinth: ${e}`));
  }
}

/** Ajoute les mods du pack de performance qui manquent, sans retirer ceux choisis à la main. */
async function restorePack() {
  const mods = [...new Set([...cur().mods, ...state.perfPack])];
  await updateCurrent({ mods });
  renderMods(false);
  toast("Performance pack restored");
}

async function renderMods(fetch = true) {
  const inst = cur();
  for (const b of document.querySelectorAll("[data-view]")) b.setAttribute("aria-selected", String(b.dataset.view === state.view));
  for (const b of document.querySelectorAll("[data-kind]")) b.setAttribute("aria-selected", String(b.dataset.kind === state.kind));
  const isMod = state.kind === "mod";
  const fileCount = state.files[state.kind]?.inst === inst.id ? state.files[state.kind].list.length : null;
  countTo($("installed-count"), isMod ? inst.mods.length : fileCount ?? 0);
  fillModsInstance();
  $("mod-search").placeholder = KINDS[state.kind].search;
  // un loader est obligatoire pour les mods ; Iris (shaders) tourne sur Fabric ou Quilt ; rien pour les packs de ressources
  $("vanilla-banner").hidden = bannerHidden(inst);
  $("vanilla-text").textContent = isMod ? "Mods need a mod loader." : "Shaders need Fabric or Quilt (Facet adds Iris to run them).";
  $("vanilla-uses").textContent = `This instance uses ${loaderLabel(inst.loader)}.`;
  for (const g of document.querySelectorAll(".filter-group.mods-only")) g.hidden = !isMod;
  $("filters").hidden = state.view !== "discover";
  $("mods-body").classList.toggle("no-filters", state.view !== "discover");
  $("mod-sort").hidden = state.view !== "discover";
  const grid = $("mod-grid");

  if (state.view === "installed") {
    state.animateGrid = false;
    return renderInstalled(fetch);
  }

  if (fetch) return search(true);
  // « masquer les installés » se fait ici ; le mod qu'on vient d'installer reste le temps de voir sa coche
  const isInstalled = (m) => (isMod ? inst.mods.includes(m.slug) : !!packFile(m.slug));
  const shown = filters().hideInstalled
    ? state.hits.filter((m) => !isInstalled(m) || m.slug === state.justInstalled)
    : state.hits;
  const hidden = state.hits.length - shown.length;
  $("results-info").textContent = state.total
    ? `${formatCount(state.total)} ${KINDS[state.kind].many} for ${isMod && hasMods(inst.loader) ? `${loaderLabel(inst.loader)} ` : ""}${inst.version}${hidden ? ` · ${hidden} installed hidden` : ""}`
    : "";
  const empty = activeFilterCount()
    ? el("div", { class: "empty-state" }, "Nothing matches these filters. ", el("button", { class: "link", onclick: clearFilters }, "Clear filters"))
    : el("p", { class: "empty-state" }, "No mods found for this search.");
  grid.replaceChildren(...(shown.length ? shown.map(modCard) : [empty]));
  if (state.animateGrid) stagger(grid);
  state.animateGrid = false;
  $("load-more").hidden = state.hits.length >= state.total;
}

// ---------- Compte ----------

function renderAccount() {
  const name = playerName();
  setAvatar(state.face || V.avatar(name));
  $("chip-name").textContent = name;
  $("welcome-name").textContent = name;
  nameTag($("hero-name"), name);
  $("chip-kind").textContent = state.account ? "Microsoft account" : "Offline";
  $("menu-name").textContent = name;
  $("menu-kind").textContent = state.account ? "Microsoft account" : "Offline (singleplayer only)";
  $("menu-login").textContent = state.account ? "Add another account" : "Sign in with Microsoft";
  $("menu-logout").textContent = state.account ? `Sign out of ${state.account}` : "Sign out";
  $("menu-logout").hidden = !state.account;
  renderAccountList();
  $("account-offline").hidden = !!state.account;
  $("account-ms").hidden = !state.account;
  $("ms-name").textContent = state.account || "";
  $("login").hidden = !!state.account;
  $("logout").hidden = !state.account;
  $("skin-tools").hidden = !state.account;
  renderSkinModel();
}

// ---------- Skin et cape (compte Microsoft) ----------

function renderSkinModel() {
  const slim = !!state.skin?.slim;
  for (const b of $("skin-model").children) b.setAttribute("aria-selected", String((b.dataset.slim === "1") === slim));
}

/** Octets d'une image en data URL. */
const dataUrlBytes = (url) => Array.from(atob(url.split(",")[1]), (c) => c.charCodeAt(0));

/** Envoie le skin à Minecraft ; l'aperçu 3D change tout de suite, et revient en arrière en cas d'erreur. */
async function applySkin(url, slim) {
  const before = state.skin;
  state.skin = { ...state.skin, url, slim };
  state.player?.setSkin(url, slim, state.skin.cape);
  applyCosmetics();
  renderSkinModel();
  try {
    await invoke("set_skin", { png: url ? dataUrlBytes(url) : null, slim });
    toast(url ? "Skin updated" : "Back to the default skin");
  } catch (e) {
    state.skin = before;
    toast(String(e));
  }
  state.face = null;
  await loadSkin(); // ce que Minecraft a vraiment enregistré
}

for (const b of $("skin-model").children) {
  b.onclick = () => {
    const slim = b.dataset.slim === "1";
    if (!state.skin?.url || slim === !!state.skin.slim) return;
    applySkin(state.skin.url, slim);
  };
}
$("skin-upload").onclick = () => $("skin-file").click();
$("skin-reset").onclick = () => applySkin(null, false);
$("skin-file").onchange = (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      if (img.width !== 64 || (img.height !== 64 && img.height !== 32)) {
        return toast("A skin must be a 64×64 (or 64×32) PNG image");
      }
      applySkin(reader.result, !!state.skin?.slim);
    };
    img.onerror = () => toast("This image cannot be read");
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
};

/** Aperçu d'une cape : sa face avant (10×16 pixels de la texture), agrandie sans flou. */
function capePreview(url) {
  const c = document.createElement("canvas");
  c.width = 30;
  c.height = 48;
  const g = c.getContext("2d");
  g.imageSmoothingEnabled = false;
  const img = new Image();
  img.onload = () => {
    const k = img.width / 64; // textures HD : 128×64, 256×128…
    g.drawImage(img, k, k, 10 * k, 16 * k, 0, 0, 30, 48);
  };
  img.src = url;
  return c;
}

async function loadCapes() {
  const list = $("cape-list");
  if (!state.account) return;
  let capes;
  try {
    capes = await invoke("capes");
  } catch (e) {
    list.replaceChildren(el("span", { class: "muted small" }, `Cannot load capes: ${e}`));
    return;
  }
  const choose = async (id, name) => {
    try {
      await invoke("set_cape", { id });
      toast(id ? `Wearing ${name}` : "Cape hidden");
    } catch (e) {
      toast(String(e));
    }
    await loadCapes();
    loadSkin();
  };
  const none = !capes.some((c) => c.active);
  list.replaceChildren(
    el("button", { class: `cape-choice${none ? " selected" : ""}`, title: "No cape", onclick: () => choose(null) }, el("span", { class: "cape-none" }, icon("x")), el("small", {}, "None")),
    ...capes.map((c) =>
      el("button", { class: `cape-choice${c.active ? " selected" : ""}`, title: c.name, onclick: () => !c.active && choose(c.id, c.name) }, capePreview(c.url), el("small", {}, c.name)),
    ),
    ...(capes.length ? [] : [el("span", { class: "muted small" }, "This account has no capes yet.")]),
  );
}

/** Les autres comptes enregistrés, dans le menu du compte : un clic pour changer. */
function renderAccountList() {
  const others = (state.accounts || []).filter((a) => !a.active);
  $("menu-accounts").replaceChildren(
    ...(others.length ? [el("small", { class: "menu-label" }, "Switch account")] : []),
    ...others.map((a) =>
      el(
        "button",
        { class: "account-row", title: `Play as ${a.name}`, onclick: () => switchAccount(a) },
        el("img", { src: V.avatar(a.name), alt: "" }),
        el("span", {}, a.name),
      ),
    ),
  );
}

async function refreshAccounts() {
  try {
    state.accounts = await invoke("accounts");
  } catch (e) {
    state.accounts = [];
  }
  renderAccountList();
}

async function switchAccount(a) {
  $("account-menu").hidden = true;
  if (state.busy) return toast("Wait for the game to start before switching account");
  try {
    state.account = await invoke("switch_account", { uuid: a.uuid });
  } catch (e) {
    return toast(String(e));
  }
  state.face = null;
  await refreshAccounts();
  renderAccount();
  loadSkin();
  toast(`Playing as ${state.account}`);
}

/** Skin du compte Microsoft sur la bannière ; sans compte, le skin de Facet. */
async function loadSkin() {
  if (!state.player) return;
  let skin = null;
  try {
    skin = state.account ? await invoke("skin") : null;
  } catch (e) {
    log(`Skin: ${e}`);
    // au démarrage, on prévient tout de suite plutôt qu'au moment de jouer
    if (String(e).includes("Microsoft session expired")) $("relogin-modal").hidden = false;
  }
  if (skin?.session_expired) $("relogin-modal").hidden = false;
  const png = (bytes) => (bytes ? `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}` : null);
  state.skin = { url: png(skin?.png), slim: !!skin?.slim, cape: png(skin?.cape) };
  state.player.setSkin(state.skin.url, state.skin.slim, state.skin.cape);
  applyCosmetics(); // cape ou ailes de la boutique
  try {
    state.face = await faceFromSkin(state.skin.url || FacetSkin.facetSkin());
    setAvatar(state.face);
  } catch (e) {
    log(`Avatar: ${e}`);
  }
}

/**
 * Survol de la tuile Facet : toutes les animations du cristal passent progressivement à ×2.2
 * (et reviennent à ×1 en sortant). On change la vitesse de lecture, pas la durée CSS,
 * donc chaque animation garde sa position et rien ne saute.
 */
function crystalSpeed(tile) {
  const anims = () => tile.querySelector(".crystal").getAnimations({ subtree: true });
  let rate = 1, target = 1, raf = 0;
  const step = () => {
    rate += (target - rate) * 0.08;
    if (Math.abs(target - rate) < 0.01) rate = target;
    for (const a of anims()) a.playbackRate = rate;
    raf = rate === target ? 0 : requestAnimationFrame(step);
  };
  const go = (t) => {
    target = t;
    if (!raf) raf = requestAnimationFrame(step);
  };
  tile.addEventListener("mouseenter", () => go(2.2));
  tile.addEventListener("mouseleave", () => go(1));
}

function setAvatar(src) {
  for (const id of ["chip-avatar", "settings-avatar", "welcome-avatar"]) $(id).src = src;
}

/** La tête du skin (visage 8×8 + couche chapeau), agrandie sans flou. */
function faceFromSkin(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const S = 64;
      const c = document.createElement("canvas");
      c.width = c.height = S;
      const g = c.getContext("2d");
      g.imageSmoothingEnabled = false;
      g.drawImage(img, 8, 8, 8, 8, 0, 0, S, S);
      g.drawImage(img, 40, 8, 8, 8, 0, 0, S, S); // chapeau / cheveux par-dessus
      resolve(c.toDataURL());
    };
    img.onerror = () => reject("skin image unreadable");
    img.src = url;
  });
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
    state.face = null;
    await refreshAccounts();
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
  // s'il reste d'autres comptes, le suivant devient actif
  state.account = await invoke("account");
  state.face = null;
  await refreshAccounts();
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
  clearTimeout(state.confirmStop);
  state.confirmStop = null;
  for (const b of playButtons()) {
    b.disabled = mode === "loading";
    b.classList.remove("confirm-stop");
    b.title = mode === "running" ? "Click to stop the game" : "";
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

const LOG_KEEP = 3000; // lignes gardées dans le journal (les logs du jeu sont longs)
function log(line) {
  const l = $("log");
  const atBottom = l.scrollHeight - l.scrollTop - l.clientHeight < 40;
  l.append(line + "\n");
  while (l.childNodes.length > LOG_KEEP) l.firstChild.remove();
  if (atBottom) l.scrollTop = l.scrollHeight; // on ne fait pas sauter la lecture si tu remontes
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
    case "game_log":
      log(e.line);
      break;
    case "crashed":
      showCrash(e);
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

/** Pendant une partie, le bouton sert à arrêter le jeu : un premier clic demande confirmation. */
function askStop() {
  if (state.playMode !== "running") return;
  if (state.confirmStop) {
    clearTimeout(state.confirmStop);
    state.confirmStop = null;
    setPlayLabel("STOPPING…");
    for (const b of playButtons()) (b.disabled = true), b.classList.remove("confirm-stop");
    invoke("stop_game");
    return;
  }
  for (const b of playButtons()) b.classList.add("confirm-stop");
  setPlayLabel("STOP?");
  state.confirmStop = setTimeout(() => {
    state.confirmStop = null;
    for (const b of playButtons()) b.classList.remove("confirm-stop");
    if (state.playMode === "running") setPlayLabel("PLAYING");
  }, 3000);
}

async function play(opts = {}) {
  if (opts instanceof Event) opts = {};
  if (state.playMode === "running") return askStop();
  if (state.busy) return;
  const inst = cur();
  state.launching = inst;
  setPlay("loading");
  setProgress(0);
  log(`— ${inst.name} (${inst.version}, ${loaderLabel(inst.loader)})${opts.label ? ` → ${opts.label}` : ""} —`);
  if (hasMods(inst.loader)) {
    // sans bloquer le lancement : la liste est souvent déjà en mémoire
    unavailableMods(wantedMods(inst), inst.version).then(async (missing) => {
      if (!missing.length) return;
      await loadDetails(missing);
      const names = missing.map(modName).join(", ");
      toast(`Skipped (not available for ${inst.version}): ${names}`);
    });
  }
  try {
    await invoke("play", {
      opts: {
        instance: inst.id,
        version: inst.version,
        loader: loaderOk(inst.loader, inst.version) ? inst.loader : "vanilla",
        mods: loaderOk(inst.loader, inst.version) && hasMods(inst.loader) ? wantedMods(inst) : [],
        quick_play: opts.quickPlay || null,
        ram_mb: inst.ram_mb || settings.ram,
        offline_name: state.account ? null : settings.pseudo || "Player",
      },
    });
    setStatus("");
  } catch (err) {
    log(`ERREUR : ${err}`);
    if (String(err).includes("Microsoft session expired")) {
      setStatus("Microsoft session expired: sign in again.", true);
      $("relogin-modal").hidden = false;
    } else {
      setStatus(String(err), true);
      toggleConsole(true);
    }
  } finally {
    setPlay("idle");
    setProgress(0);
    state.running = null;
    state.files = {}; // le lancement a pu changer les mods sur le disque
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
    if (b && !b.disabled && !state.busy && state.playMode !== "running") burst(b);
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
for (const b of document.querySelectorAll("[data-kind]")) {
  b.onclick = () => {
    if (state.kind === b.dataset.kind) return;
    state.kind = b.dataset.kind;
    state.hits = [];
    state.animateGrid = true;
    renderMods(true);
  };
}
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
    for (const id of ["account-menu", "card-menu", "inst-menu", "login-modal", "edit-modal", "delete-modal", "relogin-modal", "news-modal"]) $(id).hidden = true;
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

// ---------- Crash du jeu ----------

const crash = { data: null, tab: "report", inst: null };

/** Une phrase pour dire ce qui s'est passé, tirée du rapport de crash ou des dernières lignes du log. */
function crashSummary(c) {
  const text = c.report || c.log_tail || "";
  const desc = text.match(/^Description: (.+)$/m)?.[1];
  const error = text.match(/^((?:[\w$]+\.)+[\w$]*(?:Exception|Error)\b.*)$/m)?.[1];
  const parts = [];
  if (desc) parts.push(desc);
  if (error) parts.push(error.length > 160 ? error.slice(0, 160) + "…" : error);
  if (/Incompatible mods? found|mod resolution|requires .* which is missing/i.test(text)) {
    parts.push("A mod is missing a dependency or doesn't support this version.");
  }
  return parts.join(" — ") || `Exit code ${c.code ?? "unknown"}.`;
}

function renderCrash() {
  const c = crash.data;
  const hasReport = !!c.report;
  if (!hasReport) crash.tab = "log";
  for (const b of document.querySelectorAll("[data-crash]")) {
    b.setAttribute("aria-selected", String(b.dataset.crash === crash.tab));
    b.disabled = b.dataset.crash === "report" && !hasReport;
  }
  $("crash-text").textContent = crash.tab === "report" ? c.report : c.log_tail || "(no output)";
  $("crash-text").scrollTop = crash.tab === "log" ? $("crash-text").scrollHeight : 0;
}

function showCrash(c) {
  crash.data = c;
  crash.inst = state.launching;
  crash.tab = c.report ? "report" : "log";
  $("crash-name").textContent = crash.inst?.name || "Minecraft";
  $("crash-summary").textContent = crashSummary(c);
  renderCrash();
  $("crash-modal").hidden = false;
}

for (const b of document.querySelectorAll("[data-crash]")) {
  b.onclick = () => {
    crash.tab = b.dataset.crash;
    renderCrash();
  };
}
$("crash-copy").onclick = async () => {
  const c = crash.data;
  const text = [`Facet — ${crash.inst?.name ?? ""} (${crash.inst?.version ?? ""}, ${crash.inst ? loaderLabel(crash.inst.loader) : ""})`,
    `Mods: ${crash.inst?.mods.join(", ") || "none"}`, "", c.report || "", "---- Last log lines ----", c.log_tail].join("\n");
  await navigator.clipboard.writeText(text);
  toast("Crash report copied");
};
$("crash-folder").onclick = () => {
  const id = crash.inst?.id;
  if (id) invoke("open_folder", { sub: `instances/${id}/${crash.data.report ? "crash-reports" : "logs"}` });
};
$("crash-close").onclick = () => ($("crash-modal").hidden = true);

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
    if (settings.page === "home") stagger($("news"));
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

/** Écran de démarrage : avance la barre et dit ce qui se charge. */
const splash = { start: performance.now() };
function splashStep(text, progress) {
  $("splash-step").textContent = text;
  $("splash-fill").style.setProperty("--p", progress);
}
/** Le cache une fois tout prêt (au moins 1,2 s, le temps que le cristal s'assemble). */
async function hideSplash() {
  splashStep("Ready", 1);
  const wait = 1200 - (performance.now() - splash.start);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  const el = $("splash");
  el.classList.add("done");
  setTimeout(() => el.remove(), 600);
}
const timeout = (ms) => new Promise((r) => setTimeout(r, ms));

(async function init() {
  try {
    await start();
  } catch (e) {
    log(`Startup: ${e}`);
  } finally {
    hideSplash();
    if (state.firstRun) showOnboarding();
  }
})();

// ---------- Premier lancement ----------

function onboardStep(n) {
  $("ob-1").hidden = n !== 1;
  $("ob-2").hidden = n !== 2;
  document.querySelectorAll(".onboard-dots span").forEach((d, i) => d.classList.toggle("on", i < n));
  if (n === 2) {
    $("ob-name").value = cur()?.name || "My instance";
    fillVersionSelect($("ob-version"), cur()?.version || state.versions?.latest_release);
    $("ob-name").focus();
  }
}

function showOnboarding() {
  onboardStep(1);
  $("onboard").hidden = false;
}

$("ob-ms").onclick = async () => {
  await login();
  if (state.account) onboardStep(2);
};
$("ob-offline").onclick = () => {
  $("ob-offline-form").hidden = false;
  $("ob-pseudo").value = settings.pseudo === "Player" ? "" : settings.pseudo;
  $("ob-pseudo").focus();
};
$("ob-pseudo").oninput = (e) => (e.target.value = e.target.value.replace(/[^A-Za-z0-9_]/g, ""));
$("ob-pseudo").onkeydown = (e) => e.key === "Enter" && $("ob-offline-next").click();
$("ob-offline-next").onclick = () => {
  settings.pseudo = $("ob-pseudo").value || "Player";
  $("pseudo").value = settings.pseudo;
  save();
  renderAccount();
  onboardStep(2);
};

let obPerf = true;
const obChoose = (perf) => {
  obPerf = perf;
  $("ob-perf").classList.toggle("selected", perf);
  $("ob-vanilla").classList.toggle("selected", !perf);
};
$("ob-perf").onclick = () => obChoose(true);
$("ob-vanilla").onclick = () => obChoose(false);
$("ob-version").onchange = () => {
  // Fabric n'existe qu'à partir de 1.14 : on bascule sur Vanilla pour les versions plus anciennes
  const ok = fabricOk($("ob-version").value);
  $("ob-perf").disabled = !ok;
  if (!ok) obChoose(false);
};

$("ob-finish").onclick = async () => {
  const version = $("ob-version").value;
  const perf = obPerf && fabricOk(version);
  try {
    const inst = await persist({
      ...cur(),
      name: $("ob-name").value.trim() || "My instance",
      version,
      loader: perf ? "fabric" : "vanilla",
      mods: perf ? [...state.perfPack] : [],
    });
    select(inst.id);
  } catch (e) {
    return toast(String(e));
  }
  settings.onboarded = true;
  save();
  $("onboard").hidden = true;
  toast("All set! Press PLAY when you're ready");
};

async function start() {
  FacetSelect.enhanceAll();
  const tile = document.querySelector(".brand-tile");
  if (tile) crystalSpeed(tile);
  setPlay("idle");
  $("pseudo").value = settings.pseudo;
  $("snapshots").checked = settings.snapshots;

  splashStep("Checking your computer…", 0.1);
  state.perfPack = await invoke("perf_pack");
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

  splashStep("Loading your account…", 0.25);
  state.account = await invoke("account");
  await refreshAccounts();
  renderAccount();
  renderRam();
  renderFilters();

  splashStep("Fetching Minecraft versions…", 0.4);
  try {
    state.versions = await invoke("versions");
  } catch (err) {
    setStatus(`Cannot load versions: ${err}`, true);
  }
  splashStep("Loading your instances…", 0.6);
  await reloadInstances();
  await migrateOldSettings();
  await restorePackOnce();
  // premier lancement : ni compte ni instance (les utilisateurs existants ne voient pas l'accueil)
  state.firstRun = !settings.onboarded && !state.account && !state.instances.length;
  if (!state.firstRun && !settings.onboarded) settings.onboarded = true;
  if (!state.instances.length) await createDefault();
  if (!state.instances.some((i) => i.id === settings.selected)) settings.selected = state.instances[0].id;
  save();

  try {
    state.player = FacetSkin.mount($("player-3d"), document.querySelector(".hero"));
    // il regarde le bouton PLAY quand la souris passe dessus
    $("play").addEventListener("mouseenter", () => state.player.lookAt($("play")));
    $("play").addEventListener("mouseleave", () => state.player.lookAt(null));
  } catch (e) {
    log(`3D player unavailable: ${e}`);
  }
  renderInstances();
  showPage("home"); // on ouvre toujours sur la page du bouton PLAY
  loadNews();
  loadDetails(cur().mods);
  // le skin (et le rafraîchissement de la session) avant d'ouvrir ; 6 s au plus, hors connexion compris
  if (state.player) {
    splashStep(state.account ? "Signing in and loading your skin…" : "Loading your character…", 0.8);
    await Promise.race([loadSkin(), timeout(6000)]);
  }
}
