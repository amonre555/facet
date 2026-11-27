// Tout le pixel art de Facet est généré ici, sans aucune image externe :
// police pixel, paysage animé, textures, avatars.
(function () {
  // ---------- Police pixel 7 lignes ----------
  // Chaque glyphe = 7 lignes ; la largeur vient de la longueur des lignes.
  const G = {
    A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
    B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
    C: ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
    D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
    E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
    F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
    G: ["01111", "10000", "10000", "10111", "10001", "10001", "01111"],
    H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
    I: ["111", "010", "010", "010", "010", "010", "111"],
    J: ["00111", "00010", "00010", "00010", "00010", "10010", "01100"],
    K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
    L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
    M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
    N: ["10001", "11001", "11001", "10101", "10011", "10011", "10001"],
    O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
    P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
    Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
    R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
    S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
    T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
    U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
    V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
    W: ["10001", "10001", "10001", "10101", "10101", "10101", "01010"],
    X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
    Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
    Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
    0: ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
    1: ["010", "110", "010", "010", "010", "010", "111"],
    2: ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
    3: ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
    4: ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
    5: ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
    6: ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
    7: ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
    8: ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
    9: ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
    ".": ["00", "00", "00", "00", "00", "11", "11"],
    ",": ["00", "00", "00", "00", "11", "01", "10"],
    ":": ["00", "11", "11", "00", "11", "11", "00"],
    "!": ["1", "1", "1", "1", "1", "0", "1"],
    "'": ["1", "1", "0", "0", "0", "0", "0"],
    "-": ["0000", "0000", "0000", "1111", "0000", "0000", "0000"],
    "+": ["000", "000", "010", "111", "010", "000", "000"],
    "/": ["001", "001", "010", "010", "010", "100", "100"],
    "?": ["01110", "10001", "00001", "00010", "00100", "00000", "00100"],
    "×": ["000", "000", "101", "010", "101", "000", "000"],
    " ": ["000", "000", "000", "000", "000", "000", "000"],
  };
  const ACCENTS = { É: "E", È: "E", Ê: "E", Ë: "E", À: "A", Â: "A", Ç: "C", Ô: "O", Î: "I", Ï: "I", Û: "U", Ù: "U" };

  /** Rend un texte en SVG pixel art. */
  function text(str, { scale = 3, color = "#fff", shadow = "rgba(0,0,0,.5)", gap = 1 } = {}) {
    const chars = [...String(str).toUpperCase()].map((c) => ACCENTS[c] || c);
    const rects = [];
    let x = 0;
    for (const c of chars) {
      const g = G[c] || G["?"];
      const w = g[0].length;
      for (let r = 0; r < 7; r++) {
        let run = -1;
        for (let col = 0; col <= w; col++) {
          const on = col < w && g[r][col] === "1";
          if (on && run < 0) run = col;
          if (!on && run >= 0) {
            rects.push([x + run, r, col - run]);
            run = -1;
          }
        }
      }
      x += w + gap;
    }
    const width = Math.max(1, x - gap) + 1;
    const draw = (fill, dx, dy) =>
      rects.map(([rx, ry, rw]) => `<rect x="${rx + dx}" y="${ry + dy}" width="${rw}" height="1" fill="${fill}"/>`).join("");
    return (
      `<svg class="px-text" viewBox="0 0 ${width} 8" width="${width * scale}" height="${8 * scale}" ` +
      `shape-rendering="crispEdges" aria-hidden="true">${shadow ? draw(shadow, 1, 1) : ""}${draw(color, 0, 0)}</svg>`
    );
  }

  /** Remplace le contenu d'un élément par du texte pixel (lisible par les lecteurs d'écran). */
  function set(el, str, opts) {
    if (!el) return;
    const o = { ...(el.dataset.scale ? { scale: Number(el.dataset.scale) } : {}), ...opts };
    el.innerHTML = text(str, o);
    el.setAttribute("aria-label", str);
  }

  // ---------- Aléatoire déterministe ----------
  function hash(str) {
    let h = 2166136261;
    for (const c of String(str)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    return h >>> 0;
  }
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const css = ([r, g, b]) => `rgb(${r | 0},${g | 0},${b | 0})`;
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

  // ---------- Textures (fond des panneaux) ----------
  function texture(colors, size = 32, seed = 1) {
    const c = document.createElement("canvas");
    c.width = c.height = size;
    const ctx = c.getContext("2d");
    const r = rng(seed);
    const pal = colors.map(hex);
    for (let y = 0; y < size; y += 2)
      for (let x = 0; x < size; x += 2) {
        ctx.fillStyle = css(pal[Math.floor(r() * pal.length)]);
        ctx.fillRect(x, y, 2, 2);
      }
    return `url(${c.toDataURL()})`;
  }

  // ---------- Avatar 8x8 généré à partir du pseudo ----------
  function avatar(name, size = 64) {
    const r = rng(hash(name || "Joueur"));
    const skins = ["#f2c9a0", "#e0ac7e", "#c68a5e", "#9c6640", "#6e4529"];
    const hairs = ["#2b1d14", "#5a3a22", "#a8692e", "#e3c06a", "#d8d8e0", "#9d5cf0", "#3b6fd8", "#d84a3b"];
    const eyes = ["#3b6fd8", "#4a9a52", "#6a4628", "#7a4ac0", "#222"];
    const S = hex(skins[Math.floor(r() * skins.length)]);
    const H = hex(hairs[Math.floor(r() * hairs.length)]);
    const E = eyes[Math.floor(r() * eyes.length)];
    const fringe = Math.floor(r() * 3);
    const c = document.createElement("canvas");
    c.width = c.height = 8;
    const ctx = c.getContext("2d");
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++) {
        let col = mix(S, [255, 255, 255], (r() - 0.5) * 0.06);
        const hair = y < 2 || (y === 2 && (x === 0 || x === 7 || (fringe === 1 && x < 3) || (fringe === 2 && x > 4)));
        if (hair) col = mix(H, [0, 0, 0], r() * 0.2);
        ctx.fillStyle = css(col);
        ctx.fillRect(x, y, 1, 1);
      }
    ctx.fillStyle = "#fff";
    ctx.fillRect(1, 4, 1, 1);
    ctx.fillRect(5, 4, 1, 1);
    ctx.fillStyle = E;
    ctx.fillRect(2, 4, 1, 1);
    ctx.fillRect(6, 4, 1, 1);
    ctx.fillStyle = css(mix(S, [60, 20, 10], 0.25));
    ctx.fillRect(3, 5, 2, 1);
    ctx.fillStyle = css(mix(S, [80, 20, 20], 0.5));
    ctx.fillRect(2, 6, 4, 1);
    const out = document.createElement("canvas");
    out.width = out.height = size;
    const o = out.getContext("2d");
    o.imageSmoothingEnabled = false;
    o.drawImage(c, 0, 0, size, size);
    return out.toDataURL();
  }

  // ---------- Icône de secours pour les mods sans image ----------
  function blockIcon(seedStr) {
    const r = rng(hash(seedStr));
    const base = hex(["#9d5cf0", "#5fd389", "#f0a35c", "#5cb4f0", "#f05c8a"][Math.floor(r() * 5)]);
    const c = document.createElement("canvas");
    c.width = c.height = 8;
    const ctx = c.getContext("2d");
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++) {
        const edge = x === 0 || y === 0 ? 0.25 : x === 7 || y === 7 ? -0.3 : (r() - 0.5) * 0.25;
        ctx.fillStyle = css(edge > 0 ? mix(base, [255, 255, 255], edge) : mix(base, [0, 0, 0], -edge));
        ctx.fillRect(x, y, 1, 1);
      }
    return c.toDataURL();
  }

  // ---------- Paysage animé ----------
  const PALETTES = {
    day: { top: "#5aa8ff", bottom: "#c4e6ff", sun: "#fff4b8", far: "#86a9d6", far2: "#6f93c4", cloud: "#ffffff", light: 1 },
    dusk: { top: "#2e2a6e", bottom: "#ff9a6a", sun: "#ffd27a", far: "#6a4f86", far2: "#4f3b70", cloud: "#ffc9b0", light: 0.8 },
    night: { top: "#0b0920", bottom: "#2a2058", sun: "#ebe8ff", far: "#2a2250", far2: "#1f1940", cloud: "#3a3366", light: 0.5 },
  };
  function timeOfDay(d = new Date()) {
    const h = d.getHours() + d.getMinutes() / 60;
    if (h >= 7.5 && h < 17.5) return "day";
    if ((h >= 5.5 && h < 7.5) || (h >= 17.5 && h < 20.5)) return "dusk";
    return "night";
  }

  class Scene {
    constructor(canvas, { observe = true } = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.seed = "facet";
      this.px = 4; // 1 pixel de la scène = 4 pixels écran
      this.running = false;
      this.t0 = performance.now();
      if (observe) new ResizeObserver(() => this.build()).observe(canvas.parentElement);
    }

    setSeed(seed) {
      if (seed === this.seed && this.terrain) return;
      this.seed = seed;
      this.build();
    }

    build(size) {
      const box = size || this.canvas.parentElement?.getBoundingClientRect();
      if (!box || !box.width || !box.height) return;
      const W = size ? size.width : Math.ceil(box.width / this.px);
      const H = size ? size.height : Math.ceil(box.height / this.px);
      this.canvas.width = W;
      this.canvas.height = H;
      this.W = W;
      this.H = H;
      this.mode = timeOfDay();
      const P = PALETTES[this.mode];
      const r = rng(hash(this.seed + this.mode));
      const light = P.light;
      const shade = (h, k = 1) => css(mix(hex(h), hex(P.top), (1 - light) * 0.55).map((v) => v * k));

      // Ciel (bandes horizontales façon pixel art)
      const sky = document.createElement("canvas");
      sky.width = W;
      sky.height = H;
      const s = sky.getContext("2d");
      const top = hex(P.top), bottom = hex(P.bottom);
      const bands = 10;
      for (let i = 0; i < bands; i++) {
        s.fillStyle = css(mix(top, bottom, i / (bands - 1)));
        s.fillRect(0, Math.floor((i * H) / bands), W, Math.ceil(H / bands) + 1);
      }
      if (this.mode === "night") {
        for (let i = 0; i < W * H * 0.004; i++) {
          s.fillStyle = r() > 0.7 ? "#c9b6ff" : "#fff6d8";
          s.fillRect(Math.floor(r() * W), Math.floor(r() * H * 0.6), 1, 1);
        }
      }
      // Soleil / lune carrés avec halo
      const sx = Math.floor(W * (0.62 + r() * 0.25)), sy = Math.floor(H * (this.mode === "dusk" ? 0.42 : 0.16));
      s.fillStyle = css(mix(hex(P.sun), top, 0.6));
      s.fillRect(sx - 3, sy - 3, 14, 14);
      s.fillStyle = P.sun;
      s.fillRect(sx - 1, sy - 1, 10, 10);
      if (this.mode === "night") {
        s.fillStyle = css(mix(hex(P.sun), [150, 140, 200], 0.4));
        s.fillRect(sx + 1, sy + 2, 2, 2);
        s.fillRect(sx + 5, sy + 5, 2, 1);
      }
      // Montagnes lointaines (deux couches)
      const ridge = (color, base, amp, freq) => {
        s.fillStyle = color;
        const ph = r() * 100;
        for (let x = 0; x < W; x++) {
          const h = base + amp * (Math.sin(x * freq + ph) * 0.6 + Math.sin(x * freq * 2.7 + ph * 2) * 0.3 + Math.sin(x * freq * 6.1) * 0.1);
          s.fillRect(x, Math.floor(H - h), 1, Math.ceil(h));
        }
      };
      ridge(P.far, H * 0.55, H * 0.12, 0.035);
      ridge(P.far2, H * 0.42, H * 0.1, 0.06);
      this.sky = sky;

      // Terrain en blocs de 4x4
      const B = 4;
      const cols = Math.ceil(W / B), rows = Math.ceil(H / B);
      const ph1 = r() * 100, ph2 = r() * 100;
      const heights = [];
      for (let i = 0; i < cols; i++) {
        const h = rows * 0.3 + Math.sin(i * 0.13 + ph1) * rows * 0.08 + Math.sin(i * 0.31 + ph2) * rows * 0.05;
        heights.push(Math.max(3, Math.round(h)));
      }
      const waterRow = rows - Math.round(rows * 0.24);
      const ter = document.createElement("canvas");
      ter.width = W;
      ter.height = H;
      const t = ter.getContext("2d");
      const block = (bx, by, pal, k = 1) => {
        for (let y = 0; y < B; y++)
          for (let x = 0; x < B; x++) {
            t.fillStyle = shade(pal[Math.floor(r() * pal.length)], k);
            t.fillRect(bx * B + x, by * B + y, 1, 1);
          }
      };
      const GRASS = ["#7fd65a", "#6cc44c", "#5aae40"];
      const DIRT = ["#8d6346", "#7a553b", "#6a4931"];
      const STONE = ["#8a8696", "#7a7688", "#6a6678"];
      const ORE = ["#c99bff", "#9d5cf0"];
      const WATER = ["#3f7fe0", "#3672d0"];
      const surfaces = [];
      for (let i = 0; i < cols; i++) {
        const sRow = rows - heights[i];
        surfaces.push(sRow);
        for (let y = Math.min(sRow, waterRow); y < rows; y++) {
          if (y < sRow) {
            // eau dans les creux
            t.globalAlpha = 0.85;
            block(i, y, WATER, y === waterRow ? 1.15 : 1);
            t.globalAlpha = 1;
          } else if (y === sRow) {
            block(i, y, sRow >= waterRow ? ["#e6d38c", "#d9c47a"] : GRASS);
          } else if (y < sRow + 3) block(i, y, DIRT, 1 - (y - sRow) * 0.04);
          else block(i, y, r() < 0.05 ? ORE : STONE, 0.9 - Math.min(0.4, (y - sRow) * 0.03));
        }
        // fleurs et herbes hautes
        if (sRow < waterRow && r() < 0.25) {
          t.fillStyle = shade(["#ffe066", "#ff6b8a", "#c99bff", "#ffffff"][Math.floor(r() * 4)]);
          t.fillRect(i * B + 1 + Math.floor(r() * 2), sRow * B - 2, 1, 1);
          t.fillStyle = shade("#4e9e36");
          t.fillRect(i * B + 1 + Math.floor(r() * 2), sRow * B - 1, 1, 1);
        }
      }
      // Arbres
      for (let i = 2; i < cols - 2; i++) {
        const sRow = surfaces[i];
        if (sRow >= waterRow || r() > 0.09) continue;
        const h = 3 + Math.floor(r() * 2);
        for (let k = 1; k <= h; k++) block(i, sRow - k, ["#7a5634", "#6a4a2c"]);
        const ly = sRow - h - 1;
        for (let dy = -2; dy <= 1; dy++)
          for (let dx = -2; dx <= 2; dx++) {
            if (Math.abs(dx) + Math.abs(dy) > 3 || (Math.abs(dx) === 2 && dy === -2) || (dy === 1 && Math.abs(dx) === 2 && r() < 0.6)) continue;
            block(i + dx, ly + dy, ["#4fae45", "#3f9a3a", "#5fc050"]);
          }
        i += 4;
      }
      this.terrain = ter;
      this.surfaces = surfaces.map((v) => v * B);

      // Nuages en blocs
      this.clouds = [];
      const n = Math.ceil(W / 60);
      for (let i = 0; i < n; i++) {
        const w = 10 + Math.floor(r() * 14), h = 3 + Math.floor(r() * 3);
        this.clouds.push({ x: r() * W, y: 4 + r() * H * 0.3, w, h, speed: 0.6 + r() * 0.8, cut: Math.floor(r() * 4) });
      }
      // Lucioles la nuit
      this.flies = this.mode === "night" ? Array.from({ length: Math.ceil(W / 25) }, () => ({ x: r() * W, y: H * (0.45 + r() * 0.35), p: r() * 6 })) : [];
      this.palette = P;
      this.draw(performance.now());
    }

    draw(now) {
      const { ctx, W, H } = this;
      if (!this.sky) return;
      const time = (now - this.t0) / 1000;
      ctx.drawImage(this.sky, 0, 0);
      ctx.fillStyle = this.palette.cloud;
      for (const c of this.clouds) {
        const x = Math.floor(((c.x + time * c.speed) % (W + c.w * 2)) - c.w);
        ctx.globalAlpha = this.mode === "night" ? 0.6 : 0.92;
        ctx.fillRect(x, Math.floor(c.y), c.w, c.h);
        ctx.fillRect(x + 3 + c.cut, Math.floor(c.y) - 2, c.w - 8, 2);
        ctx.globalAlpha = 1;
      }
      ctx.drawImage(this.terrain, 0, 0);
      for (const f of this.flies) {
        const a = (Math.sin(time * 1.7 + f.p) + 1) / 2;
        if (a < 0.35) continue;
        ctx.fillStyle = `rgba(255, 236, 120, ${a})`;
        ctx.fillRect(Math.floor(f.x + Math.sin(time * 0.5 + f.p) * 4), Math.floor(f.y + Math.cos(time * 0.7 + f.p) * 3), 1, 1);
      }
    }

    start() {
      if (this.running) return;
      this.running = true;
      let last = 0;
      const loop = (now) => {
        if (!this.running) return;
        if (now - last > 66) {
          // ~15 images/s : largement assez pour des nuages, et ça ne consomme presque rien
          this.draw(now);
          last = now;
        }
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    }

    stop() {
      this.running = false;
    }
  }

  /** Image fixe d'un paysage (pour les bannières floutées des cartes). Mise en cache par graine. */
  const snapshots = new Map();
  function landscape(seed, width = 160, height = 60) {
    const key = `${seed}|${width}x${height}|${timeOfDay()}`;
    if (!snapshots.has(key)) {
      const c = document.createElement("canvas");
      const sc = new Scene(c, { observe: false });
      sc.seed = seed;
      sc.build({ width, height });
      snapshots.set(key, c.toDataURL());
    }
    return snapshots.get(key);
  }

  window.Pixel = { text, set, texture, avatar, blockIcon, Scene, timeOfDay, hash, landscape };
})();
