// Le contenu d'une instance : fichiers installés (mods, packs de ressources, shaders),
// page de détail d'un projet Modrinth, mondes et captures d'écran.
// Chargé avant main.js : on n'y définit que des fonctions, appelées une fois l'app prête.

const KINDS = {
  mod: { one: "mod", many: "mods", search: "Search mods on Modrinth…" },
  resourcepack: { one: "resource pack", many: "resource packs", search: "Search resource packs on Modrinth…" },
  shader: { one: "shader", many: "shaders", search: "Search shaders on Modrinth…" },
};

function formatSize(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

function timeAgo(secs) {
  if (!secs) return "";
  const d = Math.floor((Date.now() / 1000 - secs) / 86400);
  if (d <= 0) return "today";
  if (d === 1) return "yesterday";
  if (d < 30) return `${d} days ago`;
  return new Date(secs * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

// ---------- Fichiers installés ----------

/** Relit (ou reprend du cache) les fichiers du dossier de l'instance pour le type affiché. */
async function loadFiles(refresh, kind = state.kind) {
  const inst = cur();
  const cached = state.files?.[kind];
  if (!refresh && cached && cached.inst === inst.id) return cached.list;
  const list = await invoke("instance_files", { instance: inst.id, kind, game: inst.version });
  state.files = { ...state.files, [kind]: { inst: inst.id, list } };
  return list;
}

/** Le rôle d'un fichier de mods : choisi dans Facet, dépendance ajoutée par Facet, ou ajouté à la main. */
function fileRole(f, inst) {
  if (state.kind !== "mod") return "pack";
  if (f.slug && inst.mods.includes(f.slug)) return "facet";
  return f.managed ? "dependency" : "manual";
}

const ROLE_TAG = {
  dependency: ["Dependency", "Added because another mod needs it"],
  manual: ["Added by hand", "This file was put in the mods folder outside Facet"],
  pending: ["Next launch", "Facet downloads it when you press Play"],
};

/** Onglet « Installed » : tout ce qui est dans le dossier, avec activation, mises à jour et suppression. */
async function renderInstalled(refresh = true) {
  const inst = cur(), kind = state.kind, grid = $("mod-grid");
  $("load-more").hidden = true;
  if (refresh) grid.replaceChildren(...Array.from({ length: 4 }, () => el("div", { class: "skeleton" })));
  let files;
  try {
    files = await loadFiles(refresh);
  } catch (e) {
    grid.replaceChildren(el("p", { class: "empty-state" }, `Cannot read the ${KINDS[kind].many} folder: ${e}`));
    return;
  }
  if (cur() !== inst || state.view !== "installed" || state.kind !== kind) return; // l'écran a changé entre-temps

  const rows = files.map((f) => ({ f, role: fileRole(f, inst) }));
  if (kind === "mod") {
    // mods de la liste pas encore téléchargés (jamais lancés)
    const onDisk = new Set(files.map((f) => f.slug).filter(Boolean));
    const pending = inst.mods.filter((s) => !onDisk.has(s));
    await loadDetails(pending);
    for (const slug of pending) {
      const d = state.details.get(slug) || { slug, title: slug };
      rows.push({
        role: "pending",
        f: { file: null, slug, title: d.title, icon_url: d.icon_url, enabled: !(inst.disabled || []).includes(slug) },
      });
    }
    // mods de la liste sans version pour ce jeu : signalés sur leur ligne
    const missing = new Set(await unavailableMods(wantedMods(inst), inst.version));
    if (cur() !== inst || state.view !== "installed" || state.kind !== kind) return;
    for (const r of rows) if (r.f.slug && missing.has(r.f.slug)) r.unavailable = inst.version;
    const order = { facet: 0, pending: 1, manual: 2, dependency: 3 };
    rows.sort((a, b) => order[a.role] - order[b.role] || (a.f.title || a.f.file).localeCompare(b.f.title || b.f.file));
  }

  const updates = rows.filter((r) => r.f.latest).length;
  const info = [`${rows.length} ${rows.length === 1 ? KINDS[kind].one : KINDS[kind].many}`];
  if (updates) info.push(`${updates} update${updates > 1 ? "s" : ""} available`);
  const parts = [
    info.join(" · ") + " ",
    updates ? el("button", { class: "link", onclick: () => updateAll(rows) }, "Update all") : null,
    updates ? " · " : null,
    kind === "mod" ? el("button", { class: "link", onclick: restorePack }, "Restore the performance pack") : null,
    kind === "mod" ? " · " : null,
    el("button", { class: "link", onclick: () => invoke("open_folder", { sub: `instances/${inst.id}/${kind === "mod" ? "mods" : kind === "shader" ? "shaderpacks" : "resourcepacks"}` }) }, "Open folder"),
  ];
  $("results-info").replaceChildren(...parts.filter((x) => x !== null));
  const emptyText = kind === "mod" ? "No mods yet. Go to Discover to add some." : `No ${KINDS[kind].many} yet. Go to Discover to add some.`;
  grid.replaceChildren(...(rows.length ? rows.map(fileRow) : [el("p", { class: "empty-state" }, emptyText)]));
  if (refresh) stagger(grid);
}

function fileRow({ f, role, unavailable }) {
  const inst = cur();
  const tag = ROLE_TAG[role];
  const name = f.title || f.file;
  const title = f.slug
    ? el("button", { class: "file-title", onclick: () => openProject(f.slug, state.kind) }, name)
    : el("span", { class: "file-title" }, name);
  const sw = el("input", {
    type: "checkbox",
    class: "switch",
    title: role === "dependency" ? "Required by another mod" : f.enabled ? "Turn off" : "Turn on",
    disabled: role === "dependency" ? "" : null,
  });
  sw.checked = f.enabled;
  sw.onchange = () => toggleFile(f, role, sw.checked);
  return el(
    "article",
    { class: `file-row${f.enabled ? "" : " off"}` },
    el("img", { class: "mod-icon", src: f.icon_url || V.blockIcon(f.slug || f.file || "x"), alt: "", loading: "lazy", onerror: (e) => (e.target.src = V.blockIcon(f.file || "x")) }),
    el(
      "div",
      { class: "mod-body" },
      el(
        "h3",
        {},
        title,
        tag ? el("span", { class: `tag-mini ${role}`, title: tag[1] }, tag[0]) : null,
        unavailable
          ? el("span", { class: "tag-mini unavailable", title: `No ${loaderLabel(cur().loader)} version for ${unavailable} on Modrinth yet: skipped at launch` }, `Not for ${unavailable}`)
          : null,
      ),
      el(
        "div",
        { class: "mod-meta" },
        f.version ? el("span", {}, `v${f.version}`) : null,
        f.file && f.file !== name ? el("span", { class: "file-name", title: f.file }, f.file) : null,
        f.size ? el("span", {}, formatSize(f.size)) : null,
        f.latest
          ? el("button", { class: "update-chip", title: `Update to ${f.latest}`, onclick: (e) => updateOne(f, role, e.currentTarget) }, icon("download"), `Update to ${f.latest}`)
          : null,
      ),
    ),
    el(
      "div",
      { class: "file-actions" },
      sw,
      role === "dependency"
        ? null
        : el("button", { class: "icon-btn", title: "Remove", onclick: () => removeFile(f, role) }, icon("trash")),
    ),
  );
}

async function toggleFile(f, role, on) {
  const inst = cur();
  try {
    if (role === "facet" || role === "pending") {
      const disabled = new Set(inst.disabled || []);
      on ? disabled.delete(f.slug) : disabled.add(f.slug);
      await updateCurrent({ disabled: [...disabled] });
    }
    if (f.file) await invoke("set_file_enabled", { instance: inst.id, kind: state.kind, file: f.file, enabled: on });
    f.enabled = on;
    toast(`${f.title || f.file} ${on ? "turned on" : "turned off"}`);
  } catch (e) {
    toast(String(e));
  }
  renderInstalled(false);
}

async function removeFile(f, role) {
  const inst = cur();
  try {
    if (role === "facet" || role === "pending") await setInstalled(f.slug, false, f.title);
    if (f.file) await invoke("trash_file", { instance: inst.id, kind: state.kind, file: f.file });
    if (role !== "facet" && role !== "pending") toast(`${f.title || f.file} moved to Facet's trash`);
  } catch (e) {
    toast(String(e));
  }
  renderInstalled(true);
}

/** Mods de la liste Facet (moins ceux en pause) : c'est ce que le jeu charge au lancement. */
const wantedMods = (inst = cur()) => inst.mods.filter((m) => !(inst.disabled || []).includes(m));

async function updateOne(f, role, btn) {
  const inst = cur();
  btn.disabled = true;
  btn.lastChild.textContent = "Updating…";
  try {
    if (role === "facet" || role === "dependency") {
      // les mods choisis dans Facet se mettent à jour ensemble (avec leurs dépendances)
      await invoke("update_mods", { instance: inst.id, game: inst.version, mods: wantedMods(inst) });
    } else {
      await invoke("update_file", { instance: inst.id, kind: state.kind, file: f.file, game: inst.version });
    }
    toast(`${f.title || f.file} updated to ${f.latest}`);
  } catch (e) {
    toast(String(e));
  }
  renderInstalled(true);
}

async function updateAll(rows) {
  const inst = cur();
  const todo = rows.filter((r) => r.f.latest);
  toast(`Updating ${todo.length} file${todo.length > 1 ? "s" : ""}…`);
  try {
    if (todo.some((r) => r.role === "facet" || r.role === "dependency")) {
      await invoke("update_mods", { instance: inst.id, game: inst.version, mods: wantedMods(inst) });
    }
    for (const r of todo.filter((r) => r.role === "manual" || r.role === "pack")) {
      await invoke("update_file", { instance: inst.id, kind: state.kind, file: r.f.file, game: inst.version });
    }
    toast("Everything is up to date");
  } catch (e) {
    toast(String(e));
  }
  renderInstalled(true);
}

// ---------- Packs de ressources et shaders (onglet Discover) ----------

/** Le fichier installé d'un pack, s'il y en a un (d'après le dernier scan du dossier). */
const packFile = (slug) => state.files?.[state.kind]?.list.find((f) => f.slug === slug);

function packButton(m) {
  const file = packFile(m.slug);
  const just = file && state.justInstalled === m.slug;
  const btn = el(
    "button",
    { class: `btn small ${file ? "is-installed" : "btn-light"}${just ? " just-installed" : ""}` },
    icon(file ? "check" : "download"),
    file ? "Installed" : "Install",
  );
  btn.addEventListener("mouseenter", () => file && (btn.lastChild.textContent = "Remove"));
  btn.addEventListener("mouseleave", () => file && (btn.lastChild.textContent = "Installed"));
  btn.addEventListener("click", async () => {
    const inst = cur(), kind = state.kind;
    btn.disabled = true;
    try {
      if (file) {
        await invoke("trash_file", { instance: inst.id, kind, file: file.file });
        toast(`${m.title} removed`);
      } else {
        btn.lastChild.textContent = "Installing…";
        await invoke("install_pack", { instance: inst.id, kind, slug: m.slug, game: inst.version });
        if (kind === "shader") await ensureIris();
        else toast(`${m.title} added. Turn it on in Minecraft: Options → Resource Packs`);
        state.justInstalled = m.slug;
        clearTimeout(state.justTimer);
        state.justTimer = setTimeout(() => (state.justInstalled = null), 900);
      }
      await loadFiles(true, kind);
    } catch (e) {
      toast(String(e));
    }
    renderMods(false);
    if (!$("project-modal").hidden && project.page) renderProject();
  });
  return btn;
}

/** Les shaders ont besoin d'Iris (sur Fabric) : on l'ajoute à la liste des mods si besoin. */
async function ensureIris() {
  const inst = cur();
  if (!fabricLike(inst.loader)) {
    toast("Shader added. Switch this instance to Fabric or Quilt to use it (Iris needs one of them)");
    return;
  }
  if (!inst.mods.includes("iris")) {
    await updateCurrent({ mods: [...inst.mods, "iris"] });
    toast("Shader added, with Iris to run it. Pick it in Options → Video Settings → Shader Packs");
  } else toast("Shader added. Pick it in Options → Video Settings → Shader Packs");
}

// ---------- Page de détail d'un projet ----------

/** Markdown (avec un peu de HTML) vers HTML : le résultat passe ensuite par safeHtml. */
function markdown(src) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (s) =>
    s
      .replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, '<img alt="$1" src="$2">')
      .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, '<a href="$2">$1</a>')
      .replace(/`([^`]+)`/g, (_, c) => `<code>${esc(c)}</code>`)
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/__([^_]+)__/g, "<strong>$1</strong>")
      .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
      .replace(/(^|[\s(])_([^_\s][^_]*)_/g, "$1<em>$2</em>");
  const out = [];
  let para = [], list = null, code = null;
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(" "))}</p>`);
    para = [];
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (const line of src.replace(/\r/g, "").split("\n")) {
    if (code !== null) {
      if (/^```/.test(line)) {
        out.push(`<pre><code>${esc(code)}</code></pre>`);
        code = null;
      } else code += line + "\n";
      continue;
    }
    if (/^```/.test(line)) {
      flush();
      code = "";
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    const li = line.match(/^\s*(?:[-*+]|(\d+)\.)\s+(.*)$/);
    if (h) {
      flush();
      out.push(`<h${Math.min(h[1].length + 1, 4)}>${inline(h[2])}</h${Math.min(h[1].length + 1, 4)}>`);
    } else if (li) {
      if (para.length) {
        out.push(`<p>${inline(para.join(" "))}</p>`);
        para = [];
      }
      const type = li[1] ? "ol" : "ul";
      if (list !== type) {
        if (list) out.push(`</${list}>`);
        out.push(`<${type}>`);
        list = type;
      }
      out.push(`<li>${inline(li[2])}</li>`);
    } else if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
      flush();
      out.push("<hr>");
    } else if (/^>\s?/.test(line)) {
      flush();
      out.push(`<blockquote>${inline(line.replace(/^>\s?/, ""))}</blockquote>`);
    } else if (!line.trim()) flush();
    else if (/^\s*<\/?[a-z]/i.test(line)) {
      // HTML brut (courant sur Modrinth) : gardé tel quel, nettoyé ensuite
      flush();
      out.push(line);
    } else {
      if (list) flush();
      para.push(line.trim());
    }
  }
  flush();
  if (code !== null) out.push(`<pre><code>${esc(code)}</code></pre>`);
  return out.join("\n");
}

/** Nettoie du HTML venu d'internet : seules quelques balises restent, liens et images en https uniquement. */
function safeHtml(html) {
  const KEEP = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "LI", "CODE", "PRE", "STRONG", "EM", "B", "I", "BR", "HR", "BLOCKQUOTE", "TABLE", "THEAD", "TBODY", "TR", "TD", "TH", "DETAILS", "SUMMARY"]);
  const doc = new DOMParser().parseFromString(html, "text/html");
  const copy = (node) => {
    const out = document.createDocumentFragment();
    for (const c of node.childNodes) {
      if (c.nodeType === Node.TEXT_NODE) out.append(c.textContent);
      if (c.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = c.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "IFRAME") continue;
      if (tag === "IMG") {
        const src = c.getAttribute("src") || "";
        if (src.startsWith("https://")) out.append(el("img", { src, alt: c.getAttribute("alt") || "", loading: "lazy" }));
        continue;
      }
      if (tag === "A") {
        const href = c.getAttribute("href") || "";
        if (href.startsWith("https://")) {
          out.append(el("a", { href: "#", title: href, onclick: (ev) => (ev.preventDefault(), invoke("open_url", { url: href })) }, copy(c)));
        } else out.append(copy(c));
        continue;
      }
      if (!KEEP.has(tag)) {
        // balise inconnue (div, center, span…) : on garde son contenu
        const block = ["DIV", "CENTER", "SECTION"].includes(tag);
        out.append(block ? el("div", {}, copy(c)) : copy(c));
        continue;
      }
      const e = document.createElement(tag);
      e.append(copy(c));
      out.append(e);
    }
    return out;
  };
  return copy(doc.body);
}

const project = { page: null, tab: "description", kind: "mod" };

async function openProject(slug, kind = state.kind) {
  const inst = cur();
  project.kind = kind;
  project.tab = "description";
  project.page = null;
  $("project-title").textContent = state.details.get(slug)?.title || slug;
  $("project-desc").textContent = state.details.get(slug)?.description || "";
  $("project-icon").src = state.details.get(slug)?.icon_url || V.blockIcon(slug);
  $("project-stats").replaceChildren();
  $("project-links").replaceChildren();
  $("project-action").replaceChildren();
  $("project-content").replaceChildren(el("p", { class: "muted" }, "Loading…"));
  $("project-modal").hidden = false;
  try {
    const p = await invoke("project_page", { slug, game: inst.version, kind, loader: inst.loader });
    if ($("project-modal").hidden) return;
    project.page = p;
    renderProject();
  } catch (e) {
    $("project-content").replaceChildren(el("p", { class: "error" }, String(e)));
  }
}

function renderProject() {
  const p = project.page;
  const info = { slug: p.slug, title: p.title, description: p.description, icon_url: p.icon_url, downloads: p.downloads, categories: p.categories };
  state.details.set(p.slug, { ...state.details.get(p.slug), ...info });
  $("project-title").textContent = p.title;
  $("project-desc").textContent = p.description;
  $("project-icon").src = p.icon_url || V.blockIcon(p.slug);
  $("project-stats").replaceChildren(
    el("span", {}, icon("download"), formatCount(p.downloads)),
    el("span", { title: "Followers" }, "♥ ", formatCount(p.followers)),
    el("span", {}, `Updated ${new Date(p.updated).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`),
    p.license ? el("span", {}, p.license) : null,
  );
  const link = (label, url) => (url ? el("button", { class: "chip", onclick: () => invoke("open_url", { url }) }, label) : null);
  $("project-links").replaceChildren(
    link("Modrinth", `https://modrinth.com/${project.kind === "resourcepack" ? "resourcepack" : project.kind}/${p.slug}`),
    link("Source", p.source_url),
    link("Issues", p.issues_url),
    link("Wiki", p.wiki_url),
    link("Discord", p.discord_url),
  );
  // le même bouton que sur la carte, si le projet est disponible pour cette version
  const available = p.versions.length > 0;
  $("project-action").replaceChildren(
    available
      ? project.kind === "mod" ? installButton(info) : packButton(info)
      : el("span", { class: "muted small" }, `Not available for ${cur().version}`),
  );
  for (const b of document.querySelectorAll("[data-ptab]")) {
    b.setAttribute("aria-selected", String(b.dataset.ptab === project.tab));
    if (b.dataset.ptab === "gallery") b.textContent = `Gallery${p.gallery.length ? ` (${p.gallery.length})` : ""}`;
    if (b.dataset.ptab === "gallery") b.disabled = !p.gallery.length;
  }
  const box = $("project-content");
  box.scrollTop = 0;
  if (project.tab === "gallery") {
    box.replaceChildren(
      el(
        "div",
        { class: "gallery" },
        ...p.gallery.map((g) =>
          el(
            "figure",
            { onclick: () => invoke("open_url", { url: g.url }), title: "Open full size" },
            el("img", { src: g.url, alt: g.title || "", loading: "lazy" }),
            g.title ? el("figcaption", {}, g.title) : null,
          ),
        ),
      ),
    );
  } else if (project.tab === "versions") {
    box.replaceChildren(
      p.versions.length
        ? el(
            "div",
            { class: "versions" },
            ...p.versions.map((v, i) =>
              el(
                "div",
                { class: "version-row" },
                el("strong", {}, v.version_number),
                el("span", { class: `tag-mini ${v.version_type}` }, v.version_type),
                i === 0 ? el("span", { class: "tag-mini latest" }, "Installed at launch") : null,
                el("span", { class: "muted" }, new Date(v.date_published).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })),
                el("span", { class: "muted" }, icon("download"), formatCount(v.downloads)),
              ),
            ),
          )
        : el("p", { class: "muted" }, `No version for ${cur().version} yet.`),
    );
  } else {
    box.replaceChildren(el("div", { class: "reader-text project-body" }, safeHtml(markdown(p.body))));
  }
}

for (const b of document.querySelectorAll("[data-ptab]")) {
  b.onclick = () => {
    project.tab = b.dataset.ptab;
    if (project.page) renderProject();
  };
}
document.getElementById("project-close").onclick = () => (document.getElementById("project-modal").hidden = true);
document.getElementById("project-modal").addEventListener("click", (e) => {
  if (e.target.id === "project-modal") e.target.hidden = true;
});

// ---------- Mondes et captures d'écran ----------

const box = { inst: null, tab: "worlds" };

/** Quick Play (ouvrir un monde directement) existe depuis Minecraft 1.20. */
function supportsQuickPlay(version) {
  const [a, b] = version.split(/[.\-]/).map(Number);
  return a > 1 || (a === 1 && b >= 20);
}

function openInstanceContent(inst, tab = "worlds") {
  box.inst = inst;
  box.tab = tab;
  $("content-name").textContent = inst.name;
  $("content-icon").src = instIcon(inst);
  $("content-modal").hidden = false;
  renderInstanceContent();
}

async function renderInstanceContent() {
  const inst = box.inst;
  for (const b of document.querySelectorAll("[data-ctab]")) b.setAttribute("aria-selected", String(b.dataset.ctab === box.tab));
  const list = $("content-list");
  list.replaceChildren(el("p", { class: "muted" }, "Loading…"));
  try {
    if (box.tab === "worlds") {
      const worlds = await invoke("worlds", { instance: inst.id });
      const quick = supportsQuickPlay(inst.version);
      list.replaceChildren(
        ...(worlds.length
          ? worlds.map((w) =>
              el(
                "div",
                { class: "world-row" },
                el("img", { src: w.icon ? `data:image/png;base64,${btoa(String.fromCharCode(...w.icon))}` : V.icon(w.folder), alt: "" }),
                el(
                  "div",
                  { class: "mod-body" },
                  el("h3", {}, w.name),
                  el("div", { class: "mod-meta" }, el("span", {}, `Played ${timeAgo(w.last_played)}`), el("span", {}, formatSize(w.size)), w.name !== w.folder ? el("span", { class: "file-name" }, w.folder) : null),
                ),
                el(
                  "div",
                  { class: "file-actions" },
                  el("button", { class: "icon-btn", title: "Open folder", onclick: () => invoke("open_folder", { sub: `instances/${inst.id}/saves/${w.folder}` }) }, icon("folder")),
                  el("button", { class: "btn small", title: "Save a copy as .zip in the instance's backups folder", onclick: (e) => backupWorld(w, e.currentTarget) }, icon("copy"), "Back up"),
                  quick
                    ? el("button", { class: "btn small btn-light", disabled: state.busy ? "" : null, onclick: () => playWorld(inst, w) }, icon("play"), "Play")
                    : null,
                ),
              ),
            )
          : [el("p", { class: "empty-state" }, "No worlds yet. Create one in Minecraft and it shows up here.")]),
      );
    } else {
      const shots = await invoke("screenshots", { instance: inst.id });
      const src = window.__TAURI__.core.convertFileSrc;
      list.replaceChildren(
        shots.length
          ? el(
              "div",
              { class: "shots" },
              ...shots.map((s) =>
                el(
                  "figure",
                  { class: "shot" },
                  el("img", { src: src(s.path), alt: s.file, loading: "lazy", onclick: () => invoke("open_screenshot", { instance: inst.id, file: s.file }), title: "Open" }),
                  el(
                    "figcaption",
                    {},
                    el("span", {}, timeAgo(s.taken)),
                    el("button", { class: "icon-btn", title: "Move to Facet's trash", onclick: async () => {
                      await invoke("trash_screenshot", { instance: inst.id, file: s.file });
                      toast("Screenshot moved to Facet's trash");
                      renderInstanceContent();
                    } }, icon("trash")),
                  ),
                ),
              ),
            )
          : el("p", { class: "empty-state" }, "No screenshots yet. Press F2 in game to take one."),
      );
    }
  } catch (e) {
    list.replaceChildren(el("p", { class: "error" }, String(e)));
  }
}

async function backupWorld(w, btn) {
  btn.disabled = true;
  btn.lastChild.textContent = "Saving…";
  try {
    await invoke("backup_world", { instance: box.inst.id, folder: w.folder });
    toast(`"${w.name}" saved in the backups folder`);
  } catch (e) {
    toast(String(e));
  }
  btn.disabled = false;
  btn.lastChild.textContent = "Back up";
}

function playWorld(inst, w) {
  $("content-modal").hidden = true;
  select(inst.id);
  play({ quickPlay: w.folder, label: w.name });
}

for (const b of document.querySelectorAll("[data-ctab]")) {
  b.onclick = () => {
    box.tab = b.dataset.ctab;
    renderInstanceContent();
  };
}
document.getElementById("content-close").onclick = () => (document.getElementById("content-modal").hidden = true);
document.getElementById("content-folder").onclick = () =>
  invoke("open_folder", { sub: `instances/${box.inst.id}/${box.tab === "worlds" ? "saves" : "screenshots"}` });
