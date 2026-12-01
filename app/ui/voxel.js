// Rendu voxel 3D de Facet, sans aucune image ni librairie externe.
// La scène de fond (un astronaute qui part vers un trou noir) est une image fixe, repeinte
// seulement quand la fenêtre change de taille. Les icônes d'instance sont des mini-îles.
// Le moteur : des cubes unitaires, seules les faces visibles sont gardées, puis on les dessine
// de la plus lointaine à la plus proche (algorithme du peintre) avec un éclairage par face.
(function () {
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
  const pick = (r, list) => list[Math.floor(r() * list.length)];

  // ---------- Palettes ----------
  const CRYSTALS = {
    amethyste: ["#f1efff", "#c4bef4", "#afa9ec", "#7f77dd", "#534ab7"],
    aigue: ["#e6fbff", "#b8f3ff", "#7fdcf0", "#3fb3d6", "#2a7fa8"],
    emeraude: ["#e9fff1", "#b9f7cf", "#6fe3a0", "#34b86f", "#1f8a52"],
    quartz: ["#fff0f6", "#ffc6dc", "#ff98bf", "#e0628f", "#ab3d68"],
    ambre: ["#fff6dc", "#ffe7a8", "#ffcc66", "#e6a23c", "#b87722"],
  };
  const GRASS = ["#7ccf5a", "#6fc152", "#63b54a", "#82d663"];
  const DIRT = ["#8a6244", "#7d583d", "#946a4a"];
  const STONE = ["#8c8a99", "#7f7d8d", "#9796a4", "#74727f"];
  const WOOD = ["#7a5634", "#6c4c2e", "#84603b"];
  const LEAVES = ["#4fae45", "#45a03d", "#5cbc50", "#3f9638"];
  const FLOWERS = ["#ffe066", "#ff7a9c", "#ffffff", "#ffb35c"];

  /** Le cristal propre à une graine (l'accueil, les cartes et l'icône d'une instance le partagent). */
  function crystalFor(seed) {
    const names = Object.keys(CRYSTALS);
    return CRYSTALS[names[hash(seed + "/cristal") % names.length]];
  }

  // ---------- Modèle ----------
  // Pour chaque direction : la normale et les 4 coins de la face d'un cube unitaire.
  const DIRS = [
    [[1, 0, 0], [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]]],
    [[-1, 0, 0], [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]]],
    [[0, 1, 0], [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]]],
    [[0, -1, 0], [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]]],
    [[0, 0, 1], [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]],
    [[0, 0, -1], [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]]],
  ];

  class Model {
    constructor(seed = 1) {
      this.v = new Map();
      this.r = rng(seed);
    }
    key(x, y, z) {
      return `${x},${y},${z}`;
    }
    /** Ajoute un voxel ; la couleur varie un peu d'un cube à l'autre pour donner de la matière. */
    set(x, y, z, color, glow = 0) {
      const c = hex(color);
      const k = 1 + (this.r() - 0.5) * 0.08;
      this.v.set(this.key(x, y, z), { x, y, z, c: c.map((v) => Math.min(255, v * k)), glow });
    }
    has(x, y, z) {
      return this.v.has(this.key(x, y, z));
    }
    /** Plus grande dimension du modèle, en voxels. */
    get size() {
      this.faces();
      return this._size;
    }
    /** Liste des faces visibles (calculée une fois), centrée sur le modèle. */
    faces() {
      if (this._faces) return this._faces;
      let min = [1e9, 1e9, 1e9], max = [-1e9, -1e9, -1e9];
      for (const { x, y, z } of this.v.values()) {
        min = [Math.min(min[0], x), Math.min(min[1], y), Math.min(min[2], z)];
        max = [Math.max(max[0], x + 1), Math.max(max[1], y + 1), Math.max(max[2], z + 1)];
      }
      const c = min.map((m, i) => (m + max[i]) / 2);
      this._size = Math.max(max[0] - min[0], max[2] - min[2], max[1] - min[1]);
      const out = [];
      for (const vx of this.v.values()) {
        for (const [n, corners] of DIRS) {
          const ox = vx.x + n[0], oy = vx.y + n[1], oz = vx.z + n[2];
          if (this.has(ox, oy, oz)) continue;
          // occlusion ambiante simple : les faces entourées de voisins sont plus sombres
          let occ = 0;
          for (const [t] of DIRS) {
            if (t[0] * n[0] + t[1] * n[1] + t[2] * n[2] !== 0) continue;
            if (this.has(ox + t[0], oy + t[1], oz + t[2])) occ++;
          }
          out.push({
            n,
            p: corners.map(([a, b, d]) => [vx.x + a - c[0], vx.y + b - c[1], vx.z + d - c[2]]),
            c: vx.c,
            glow: vx.glow,
            ao: 1 - occ * 0.07,
          });
        }
      }
      this._faces = out;
      return out;
    }
  }

  // Lumière fixe dans l'espace de la caméra : en haut à gauche, un peu devant.
  const L = (() => {
    const v = [-0.45, 0.8, 0.55];
    const n = Math.hypot(...v);
    return v.map((x) => x / n);
  })();

  /** Dessine un modèle : x, y = centre à l'écran, s = taille d'un voxel en pixels. */
  function render(ctx, model, { x, y, s, yaw = 0.6, pitch = 0.42, roll = 0, alpha = 1 }) {
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cr = Math.cos(roll), sr = Math.sin(roll);
    // position à l'écran, avec le roulis (rotation dans le plan de l'image)
    const X = (p) => x + (p[0] * cr - p[1] * sr) * s;
    const Y = (p) => y - (p[0] * sr + p[1] * cr) * s;
    const rot = (px, py, pz) => {
      const x1 = px * cy - pz * sy, z1 = px * sy + pz * cy;
      return [x1, py * cp - z1 * sp, py * sp + z1 * cp];
    };
    const list = [];
    for (const f of model.faces()) {
      const n = rot(f.n[0], f.n[1], f.n[2]);
      if (n[2] <= 0.001) continue; // face tournée vers l'arrière
      const pts = f.p.map((p) => rot(p[0], p[1], p[2]));
      const depth = (pts[0][2] + pts[1][2] + pts[2][2] + pts[3][2]) / 4;
      list.push({ f, n, pts, depth });
    }
    list.sort((a, b) => a.depth - b.depth);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(0.6, s * 0.06);
    for (const { f, n, pts } of list) {
      const diff = Math.max(0, n[0] * L[0] + n[1] * L[1] + n[2] * L[2]);
      const k = (f.glow === 2 ? 0.95 + diff * 0.15 : f.glow ? 0.5 + diff * 0.75 : 0.42 + diff * 0.68) * f.ao;
      const [r, g, b] = f.c.map((v) => Math.min(255, v * k));
      ctx.beginPath();
      ctx.moveTo(X(pts[0]), Y(pts[0]));
      for (let i = 1; i < 4; i++) ctx.lineTo(X(pts[i]), Y(pts[i]));
      ctx.closePath();
      ctx.fillStyle = `rgb(${r | 0},${g | 0},${b | 0})`;
      ctx.fill();
      // arête légèrement plus sombre : c'est ce qui donne l'aspect « cubes »
      ctx.strokeStyle = `rgb(${(r * 0.86) | 0},${(g * 0.86) | 0},${(b * 0.86) | 0})`;
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---------- Générateurs ----------

  /** Une île flottante : herbe, terre, roche en cône dessous, un arbre, des pousses de cristal. */
  function island(seed, R = 8, { tree = true } = {}) {
    const r = rng(hash(seed + "/ile"));
    const m = new Model(hash(seed + "/ile-couleurs"));
    const cr = crystalFor(seed);
    const ph1 = r() * 10, ph2 = r() * 10;
    const tops = new Map();
    for (let x = -R; x <= R; x++)
      for (let z = -R; z <= R; z++) {
        const edge = Math.sin(Math.atan2(z, x) * 3 + ph1) * 0.9 + Math.sin(Math.atan2(z, x) * 5 + ph2) * 0.5;
        const d = Math.hypot(x, z);
        if (d > R - 0.5 + edge) continue;
        const top = Math.round(Math.sin(x * 0.45 + ph1) * 0.6 + Math.cos(z * 0.4 + ph2) * 0.6);
        const depth = Math.round((R + edge - d) * 1.05 + 1 + r() * 1.6);
        tops.set(`${x},${z}`, top);
        for (let k = 0; k <= depth; k++) {
          const y = top - k;
          const col = k === 0 ? pick(r, GRASS) : k <= 2 ? pick(r, DIRT) : r() < 0.05 ? pick(r, cr.slice(2)) : pick(r, STONE);
          m.set(x, y, z, col, k > 2 && cr.includes(col) ? 1 : 0);
        }
      }
    const spots = [...tops.entries()].map(([k, top]) => [...k.split(",").map(Number), top]);
    const inner = spots.filter(([x, z]) => Math.hypot(x, z) < R * 0.55);
    if (tree && inner.length) {
      const [tx, tz, ty] = pick(r, inner);
      const h = 4 + Math.floor(r() * 2);
      for (let k = 1; k <= h; k++) m.set(tx, ty + k, tz, pick(r, WOOD));
      const cy = ty + h;
      for (let dx = -3; dx <= 3; dx++)
        for (let dy = -1; dy <= 3; dy++)
          for (let dz = -3; dz <= 3; dz++) {
            const d = Math.hypot(dx, dy * 1.2, dz);
            if (d > 2.9 || (d > 2.3 && r() < 0.5)) continue;
            if (dx === 0 && dz === 0 && dy <= 0) continue;
            m.set(tx + dx, cy + dy, tz + dz, pick(r, LEAVES));
          }
    }
    // pousses de cristal et fleurs
    for (let i = 0; i < 3; i++) {
      const [x, z, top] = pick(r, spots);
      if (m.has(x, top + 1, z)) continue;
      const h = 1 + Math.floor(r() * 3);
      for (let k = 1; k <= h; k++) m.set(x, top + k, z, cr[Math.min(4, k)], 1);
    }
    for (let i = 0; i < 6; i++) {
      const [x, z, top] = pick(r, spots);
      if (!m.has(x, top + 1, z)) m.set(x, top + 1, z, pick(r, FLOWERS));
    }
    return m;
  }

  /** Un petit bloc flottant de 3×3×3 : herbe, minerai de cristal ou roche. */
  function block(seed, kind) {
    const r = rng(hash(seed + "/bloc" + kind));
    const m = new Model(hash(seed + "/bloc-couleurs" + kind));
    const cr = crystalFor(seed);
    for (let x = 0; x < 3; x++)
      for (let y = 0; y < 3; y++)
        for (let z = 0; z < 3; z++) {
          let col = pick(r, STONE), glow = 0;
          if (kind === "herbe") col = y === 2 ? pick(r, GRASS) : pick(r, DIRT);
          else if (kind === "minerai" && r() < 0.35) (col = pick(r, cr.slice(1, 4))), (glow = 1);
          m.set(x, y, z, col, glow);
        }
    return m;
  }

  /** Une tête de joueur 8×8×8 générée à partir du pseudo (peau, cheveux, yeux). */
  function head(name) {
    const r = rng(hash(name || "Joueur"));
    const skin = pick(r, ["#f2c9a0", "#e0ac7e", "#c68a5e", "#9c6640", "#6e4529"]);
    const hair = pick(r, ["#2b1d14", "#5a3a22", "#a8692e", "#e3c06a", "#d8d8e0", "#7f77dd", "#3b6fd8", "#d84a3b"]);
    const eye = pick(r, ["#3b6fd8", "#4a9a52", "#6a4628", "#7f77dd", "#222222"]);
    const fringe = Math.floor(r() * 3);
    const m = new Model(hash(name + "/tete"));
    for (let x = 0; x < 8; x++)
      for (let y = 0; y < 8; y++)
        for (let z = 0; z < 8; z++) {
          if (x > 0 && x < 7 && y > 0 && y < 7 && z > 0 && z < 7) continue; // creux
          const row = 7 - y; // 0 = en haut
          let col = skin;
          if (y === 7 || row <= 1 || (z < 7 && row <= 2) || (z === 0 && row <= 5)) col = hair;
          if (z === 7) {
            if (row === 2 && (x === 0 || x === 7 || (fringe === 1 && x < 3) || (fringe === 2 && x > 4))) col = hair;
            if (row === 4 && (x === 1 || x === 5)) col = "#ffffff";
            if (row === 4 && (x === 2 || x === 6)) col = eye;
            if (row === 5 && (x === 3 || x === 4)) col = "#8a5a44";
            if (row === 6 && x >= 2 && x <= 5) col = "#a0524a";
          }
          m.set(x, y, z, col);
        }
    return m;
  }

  // ---------- Scène de fond : un astronaute qui part vers un trou noir ----------

  const SUIT = ["#eeeef4", "#e4e4ee", "#f6f6fb"];
  const METAL = ["#8d8b9c", "#7c7a8a", "#9a98a8"];
  const ROCK = ["#6e6a7a", "#5f5b6b", "#7a7686", "#585465"];

  /** L'astronaute, tourné vers +x (vers le trou noir), un bras tendu vers lui. */
  function astronaut() {
    const m = new Model(hash("astronaute"));
    const r = rng(hash("astronaute/forme"));
    const box = (x0, x1, y0, y1, z0, z1, colors, glow = 0) => {
      for (let x = x0; x <= x1; x++)
        for (let y = y0; y <= y1; y++)
          for (let z = z0; z <= z1; z++) m.set(x, y, z, typeof colors === "function" ? colors(x, y, z) : pick(r, colors), glow);
    };
    // jambes (l'une un peu repliée vers l'arrière), bottes grises
    box(-3, -2, 0, 5, -3, -2, (x, y) => pick(r, y <= 1 ? METAL : SUIT));
    box(-1, 0, 1, 5, 1, 2, (x, y) => pick(r, y <= 2 ? METAL : SUIT));
    // ceinture, corps, panneau de poitrine lumineux
    box(-2, 1, 6, 6, -3, 2, METAL);
    box(-2, 1, 7, 12, -3, 2, SUIT);
    m.set(2, 10, -1, "#ff5d73", 2);
    m.set(2, 10, 0, "#7f77dd", 2);
    m.set(2, 9, -1, "#5fe08f", 2);
    m.set(2, 9, 0, "#ffcc66", 2);
    // sac à dos et antenne
    box(-4, -3, 6, 12, -3, 2, METAL);
    box(-4, -4, 13, 15, 2, 2, METAL);
    m.set(-4, 16, 2, "#ff5d73", 2);
    // le bras côté caméra se tend vers le trou noir, l'autre pend le long du corps
    box(-1, 5, 11, 12, 3, 4, SUIT);
    box(6, 7, 11, 12, 3, 4, METAL);
    box(-1, 0, 6, 12, -5, -4, SUIT);
    box(-1, 0, 4, 5, -5, -4, METAL);
    // casque : coque blanche, visière sombre avec un reflet lavande
    const cx = -0.5, cy = 16, cz = -0.5, R = 3.8;
    for (let x = -5; x <= 4; x++)
      for (let y = 12; y <= 21; y++)
        for (let z = -5; z <= 4; z++) {
          const d = Math.hypot(x - cx, y - cy, z - cz);
          if (d > R || d < R - 1.3) continue;
          const visor = x - cx > 1.1 && Math.abs(z - cz) < 2.9 && y >= 14 && y <= 18;
          if (visor) {
            // reflet en diagonale : clair en haut, bleu nuit en bas
            const k = y - cy + (z - cz) * -0.4;
            m.set(x, y, z, k > 1.6 ? "#c4bef4" : k > 0.6 ? "#7f77dd" : k > -0.6 ? "#3a3480" : "#1a1640", 1);
          }
          else m.set(x, y, z, pick(r, SUIT));
        }
    return m;
  }

  /** Le trou noir : horizon noir, disque d'accrétion brûlant, anneau de photons. */
  function blackHole() {
    const m = new Model(hash("trou-noir"));
    const r = rng(hash("trou-noir/forme"));
    const DISK = [
      [0.12, "#fff6e0"],
      [0.3, "#ffd98a"],
      [0.5, "#ffa458"],
      [0.72, "#e0607a"],
      [1.01, "#7a4cc8"],
    ];
    const R0 = 8, R1 = 22;
    for (let x = -R1; x <= R1; x++)
      for (let z = -R1; z <= R1; z++) {
        const d = Math.hypot(x, z);
        if (d < R0 || d > R1) continue;
        const t = (d - R0) / (R1 - R0);
        if (t > 0.7 && r() < (t - 0.7) * 2.4) continue; // bord effiloché
        const col = DISK.find(([k]) => t < k)[1];
        m.set(x, 0, z, col, 2);
        if (t < 0.3) {
          m.set(x, 1, z, col, 2);
          m.set(x, -1, z, col, 2);
        }
      }
    for (let x = -6; x <= 6; x++)
      for (let y = -6; y <= 6; y++)
        for (let z = -6; z <= 6; z++) if (Math.hypot(x, y, z) <= 6.2) m.set(x, y, z, "#050409");
    // l'image du disque courbée par la gravité : un anneau vu de face
    for (let a = 0; a < 360; a += 1.5) {
      const rad = (a * Math.PI) / 180;
      for (const rr of [7.2, 7.9]) {
        const x = Math.round(Math.cos(rad) * rr), y = Math.round(Math.sin(rad) * rr);
        if (!m.has(x, y, 0)) m.set(x, y, 0, y > 0 ? "#ffe2a0" : "#ffb36b", 2);
      }
    }
    return m;
  }

  /** Un astéroïde bosselé, parfois veiné de cristal. */
  function asteroid(seed, R = 3) {
    const m = new Model(hash(seed + "/asteroide-couleurs"));
    const r = rng(hash(seed + "/asteroide"));
    const p = [r() * 6, r() * 6, r() * 6];
    const n = Math.ceil(R + 2);
    for (let x = -n; x <= n; x++)
      for (let y = -n; y <= n; y++)
        for (let z = -n; z <= n; z++) {
          const lump = 1 + 0.28 * Math.sin(x * 1.1 + p[0]) * Math.cos(z * 0.9 + p[1]) + 0.18 * Math.sin(y * 1.4 + p[2]);
          if (Math.hypot(x, y * 1.1, z) > R * lump) continue;
          if (r() < 0.06) m.set(x, y, z, pick(r, ["#afa9ec", "#7f77dd"]), 1);
          else m.set(x, y, z, pick(r, ROCK));
        }
    return m;
  }

  /** Une lune grise et cratérisée, au loin. */
  function moon(R = 6) {
    const m = new Model(hash("lune-couleurs"));
    const r = rng(hash("lune"));
    const craters = Array.from({ length: 7 }, () => {
      const a = r() * 6.28, b = (r() - 0.5) * 3;
      return [Math.cos(a) * Math.cos(b) * R, Math.sin(b) * R, Math.sin(a) * Math.cos(b) * R, 1.2 + r() * 1.6];
    });
    for (let x = -R; x <= R; x++)
      for (let y = -R; y <= R; y++)
        for (let z = -R; z <= R; z++) {
          if (Math.hypot(x, y, z) > R + 0.3) continue;
          const crater = craters.some(([cx, cy, cz, cr]) => Math.hypot(x - cx, y - cy, z - cz) < cr);
          m.set(x, y, z, crater ? pick(r, ["#7d7b88", "#72707d"]) : pick(r, ["#b9b7c4", "#aeacba", "#c4c2ce"]));
        }
    return m;
  }

  function glow(ctx, x, y, rad, color, a) {
    const [r, g, b] = hex(color);
    const rg = ctx.createRadialGradient(x, y, 0, x, y, rad);
    rg.addColorStop(0, `rgba(${r},${g},${b},${a})`);
    rg.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = rg;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }

  /** Peint toute la scène dans le canvas, et la repeint seulement si sa taille change. */
  function space(canvas) {
    const models = { astro: astronaut(), hole: blackHole(), moon: moon() };
    const rocks = [1, 2, 3, 4, 5].map((i) => asteroid("roche" + i, i === 3 ? 5 : 3));
    const bits = Array.from({ length: 9 }, (_, i) => asteroid("debris" + i, 1.2));

    const paint = () => {
      const box = canvas.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(box.width * dpr);
      canvas.height = Math.round(box.height * dpr);
      const ctx = canvas.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const W = box.width, H = box.height, U = Math.min(H * 1.2, W * 0.62); // U : unité de taille

      // ciel profond et nébuleuses
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, "#0c0a1c");
      g.addColorStop(1, "#050409");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      glow(ctx, W * 0.72, H * 0.36, W * 0.55, "#3c3489", 0.4);
      glow(ctx, W * 0.15, H * 0.8, W * 0.45, "#1d5a74", 0.22);
      glow(ctx, W * 0.92, H * 0.85, W * 0.35, "#7a2c6a", 0.2);
      glow(ctx, W * 0.3, H * 0.1, W * 0.3, "#534ab7", 0.14);
      const r = rng(hash("etoiles"));
      for (let i = 0; i < (W * H) / 1600; i++) {
        ctx.globalAlpha = 0.2 + r() * 0.7;
        ctx.fillStyle = r() < 0.15 ? "#c4bef4" : "#f1efff";
        ctx.beginPath();
        ctx.arc(r() * W, r() * H, 0.35 + r() * r() * 1.4, 0, 6.283);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // le trou noir et sa lueur
      const hx = W * 0.77, hy = H * 0.38;
      ctx.globalCompositeOperation = "lighter";
      glow(ctx, hx, hy, U * 0.55, "#ff9a4a", 0.22);
      glow(ctx, hx, hy, U * 0.9, "#7f77dd", 0.18);
      ctx.globalCompositeOperation = "source-over";
      render(ctx, models.hole, { x: hx, y: hy, s: (U * 0.74) / models.hole.size, yaw: 0, pitch: 0.24, roll: 0.3 });
      ctx.globalCompositeOperation = "lighter";
      glow(ctx, hx, hy, U * 0.22, "#ffd98a", 0.16);
      ctx.globalCompositeOperation = "source-over";

      // la lune et les astéroïdes
      render(ctx, models.moon, { x: W * 0.08, y: H * 0.17, s: (U * 0.13) / models.moon.size, yaw: 0.4, pitch: 0.3 });
      const spots = [
        [0.46, 0.13, 0.05],
        [0.58, 0.76, 0.08],
        [0.96, 0.7, 0.15],
        [0.05, 0.64, 0.07],
        [0.36, 0.86, 0.05],
      ];
      spots.forEach(([fx, fy, size], i) =>
        render(ctx, rocks[i], { x: W * fx, y: H * fy, s: (U * size) / rocks[i].size, yaw: i * 1.3, pitch: 0.5, roll: i * 0.7 }),
      );

      // des débris aspirés en spirale vers le trou noir
      // (une courbe qui passe au-dessus du bouton Jouer, de la main de l'astronaute au disque)
      bits.forEach((b, i) => {
        const t = 0.08 + (i / bits.length) * 0.88;
        const x = W * (0.31 + t * 0.36), y = H * (0.36 - Math.sin(t * Math.PI) * 0.17 + t * 0.02);
        render(ctx, b, { x, y, s: (U * (0.04 - t * 0.026)) / b.size, yaw: i, pitch: 0.6, roll: i * 0.9 });
      });

      // l'astronaute, penché vers le trou noir
      render(ctx, models.astro, { x: W * 0.2, y: H * 0.46, s: (U * 0.46) / models.astro.size, yaw: 0.3, pitch: 0.16, roll: -0.15 });

      // assombrit le centre pour que le bouton Jouer reste lisible
      glow(ctx, W * 0.5, H * 0.5, W * 0.2, "#050409", 0.5);
    };

    let timer;
    new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(paint, 120);
    }).observe(canvas);
    paint();
  }

  // ---------- Images fixes (cartes, icônes, avatars), mises en cache ----------

  const cache = new Map();
  function image(key, w, h, paint) {
    if (!cache.has(key)) {
      const c = document.createElement("canvas");
      c.width = w * 2;
      c.height = h * 2;
      const ctx = c.getContext("2d");
      ctx.scale(2, 2);
      paint(ctx, w, h);
      cache.set(key, c.toDataURL());
    }
    return cache.get(key);
  }

  /** Icône d'instance : une mini-île sur fond sombre teinté de la couleur du cristal. */
  function icon(seed, size = 96) {
    return image(`icon|${seed}|${size}`, size, size, (ctx, S) => {
      const pal = crystalFor(seed);
      const g = ctx.createLinearGradient(0, 0, 0, S);
      g.addColorStop(0, "#1b1838");
      g.addColorStop(1, "#0d0c18");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, S, S);
      glow(ctx, S * 0.5, S * 0.45, S * 0.6, pal[3], 0.35);
      render(ctx, island(seed, 5), { x: S * 0.5, y: S * 0.52, s: (S * 0.8) / 12, yaw: 0.7, pitch: 0.5 });
    });
  }

  /** Avatar : la tête du joueur en voxels, vue de trois quarts. */
  function avatar(name, size = 96) {
    return image(`avatar|${name}|${size}`, size, size, (ctx, S) => {
      const g = ctx.createLinearGradient(0, 0, 0, S);
      g.addColorStop(0, "#26233f");
      g.addColorStop(1, "#14131f");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, S, S);
      render(ctx, head(name || "Joueur"), { x: S * 0.5, y: S * 0.52, s: (S * 0.5) / 8, yaw: 0.55, pitch: 0.35 });
    });
  }

  /** Icône de secours pour un mod sans image : un bloc voxel. */
  function blockIcon(seed, size = 96, kind = ["herbe", "minerai", "roche"][hash(seed) % 3]) {
    return image(`block|${seed}|${kind}|${size}`, size, size, (ctx, S) => {
      render(ctx, block(seed, kind), { x: S * 0.5, y: S * 0.5, s: (S * 0.56) / 3, yaw: 0.78, pitch: 0.55 });
    });
  }

  /** Icône d'instance choisie : un bloc sur le même fond que les îles. */
  function blockTile(kind, size = 96) {
    return image(`tile|${kind}|${size}`, size, size, (ctx, S) => {
      const g = ctx.createLinearGradient(0, 0, 0, S);
      g.addColorStop(0, "#1b1838");
      g.addColorStop(1, "#0d0c18");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, S, S);
      render(ctx, block(kind, kind), { x: S * 0.5, y: S * 0.5, s: (S * 0.5) / 3, yaw: 0.78, pitch: 0.55 });
    });
  }

  window.Voxel = { space, icon, avatar, blockIcon, blockTile, render, island, block, head, astronaut, blackHole, asteroid, hash };
})();
