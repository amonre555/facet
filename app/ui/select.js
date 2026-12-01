// Menus déroulants de Facet. Chaque <select> reste dans la page (caché) : il garde la valeur,
// les options et l'événement « change », donc le reste du code ne change pas. On affiche à la place
// un bouton et une liste maison, avec une recherche quand la liste est longue (versions du jeu).
(function () {
  let current = null; // menu ouvert : { sel, btn, pop }
  const SEARCH_FROM = 12; // nombre d'options à partir duquel on ajoute un champ de recherche

  const chevron = () => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#i-chevron");
    svg.append(use);
    return svg;
  };

  function close() {
    if (!current) return;
    current.pop.remove();
    current.btn.classList.remove("open");
    current = null;
  }

  function choose(sel, value) {
    if (value !== sel.value) {
      sel.value = value;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  function open(sel, btn) {
    close();
    const options = [...sel.options];
    const pop = document.createElement("div");
    pop.className = "fselect-pop";
    pop.setAttribute("role", "listbox");
    const list = document.createElement("div");
    list.className = "fselect-list";
    let shown = [];
    let active = 0;

    const highlight = (i) => {
      active = Math.max(0, Math.min(shown.length - 1, i));
      [...list.children].forEach((el, k) => el.classList.toggle("active", k === active));
      list.children[active]?.scrollIntoView({ block: "nearest" });
    };
    const pick = (opt) => {
      choose(sel, opt.value);
      close();
      btn.focus();
    };
    const render = (query = "") => {
      const q = query.trim().toLowerCase();
      shown = options.filter((o) => !o.disabled && (!q || o.textContent.toLowerCase().includes(q)));
      list.replaceChildren(
        ...shown.map((o) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = `fselect-opt${o.value === sel.value ? " selected" : ""}`;
          b.setAttribute("role", "option");
          b.textContent = o.textContent;
          b.onclick = () => pick(o);
          b.onmouseenter = () => highlight(shown.indexOf(o));
          return b;
        }),
      );
      if (!shown.length) {
        const empty = document.createElement("div");
        empty.className = "fselect-empty";
        empty.textContent = "No match";
        list.append(empty);
      }
      highlight(Math.max(0, shown.findIndex((o) => o.value === sel.value)));
    };

    let search = null;
    if (options.length >= SEARCH_FROM) {
      search = document.createElement("input");
      search.className = "fselect-search";
      search.placeholder = "Search…";
      search.spellcheck = false;
      search.oninput = () => render(search.value);
      pop.append(search);
    }
    pop.append(list);
    render();

    // touches : flèches, Entrée, Échap (sans fermer la fenêtre qui contient le menu)
    pop.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") highlight(active + 1);
      else if (e.key === "ArrowUp") highlight(active - 1);
      else if (e.key === "Enter") shown[active] && pick(shown[active]);
      else if (e.key === "Escape") {
        close();
        btn.focus();
      } else return;
      e.preventDefault();
      e.stopPropagation();
    });

    // position : sous le bouton, ou au-dessus s'il n'y a pas la place
    document.body.append(pop);
    const r = btn.getBoundingClientRect();
    const width = Math.max(r.width, 180);
    pop.style.width = `${width}px`;
    pop.style.left = `${Math.min(r.left, window.innerWidth - width - 8)}px`;
    const below = window.innerHeight - r.bottom - 12;
    const h = pop.offsetHeight;
    if (h > below && r.top > below) pop.style.top = `${Math.max(8, r.top - h - 6)}px`;
    else pop.style.top = `${r.bottom + 6}px`;

    btn.classList.add("open");
    current = { sel, btn, pop };
    // le clavier va à la recherche, sinon à la liste
    pop.tabIndex = -1;
    (search || pop).focus();
  }

  function enhance(sel) {
    if (sel._fselect) return;
    const wrap = document.createElement("div");
    wrap.className = "fselect";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "fselect-btn";
    const text = document.createElement("span");
    btn.append(text, chevron());
    if (sel.getAttribute("aria-label")) btn.setAttribute("aria-label", sel.getAttribute("aria-label"));
    sel.parentNode.insertBefore(wrap, sel);
    wrap.append(sel, btn);

    const refresh = () => {
      text.textContent = sel.selectedOptions[0]?.textContent ?? "";
      btn.disabled = sel.disabled;
    };
    // une valeur changée par le code (sel.value = …) met aussi le bouton à jour
    const native = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
    Object.defineProperty(sel, "value", {
      configurable: true,
      get: () => native.get.call(sel),
      set: (v) => {
        native.set.call(sel, v);
        refresh();
      },
    });
    new MutationObserver(refresh).observe(sel, { childList: true, subtree: true, characterData: true });
    sel.addEventListener("change", refresh);

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      current?.sel === sel ? close() : open(sel, btn);
    });
    btn.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const i = sel.selectedIndex + (e.key === "ArrowDown" ? 1 : -1);
        if (sel.options[i]) choose(sel, sel.options[i].value);
      }
    });
    sel._fselect = { refresh };
    refresh();
  }

  document.addEventListener("click", (e) => current && !current.pop.contains(e.target) && close());
  document.addEventListener("scroll", (e) => current && !current.pop.contains(e.target) && close(), true);
  window.addEventListener("resize", close);

  window.FacetSelect = {
    enhance,
    enhanceAll: (root = document) => root.querySelectorAll("select").forEach(enhance),
    close,
  };
})();
