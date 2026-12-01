// Le joueur en 3D sur la bannière de l'accueil (librairie skinview3d, dans vendor/).
// Sans compte Microsoft, on dessine le skin de Facet : un explorateur en sweat lavande
// avec le cristal sur la poitrine.
(function () {
  /** Skin par défaut de Facet, dessiné pixel par pixel sur une image 64×64. */
  function facetSkin() {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d");
    const px = (color, x, y, w = 1, h = 1) => {
      g.fillStyle = color;
      g.fillRect(x, y, w, h);
    };
    const SKIN = "#e2b48f", SKIN_D = "#c99a76", HAIR = "#3a2a22", HAIR_L = "#4a372c";
    const TOP = "#afa9ec", TOP_D = "#7f77dd", TOP_L = "#c4bef4", PANTS = "#2b2a3d", SHOES = "#16151f";

    // Tête : les 6 faces (dessus, dessous, droite, face, gauche, dos)
    px(SKIN, 0, 8, 32, 8);
    px(HAIR, 8, 0, 8, 8); // dessus
    px(SKIN_D, 16, 0, 8, 8); // dessous
    px(HAIR, 0, 8, 32, 2); // frange tout autour
    px(HAIR, 24, 8, 8, 8); // arrière
    px(HAIR, 0, 10, 3, 3); // côtés
    px(HAIR, 21, 10, 3, 3);
    px(HAIR_L, 10, 8, 2, 1);
    px(HAIR_L, 26, 10, 3, 1);
    // visage
    px("#ffffff", 9, 12); px("#2a2350", 10, 12);
    px("#2a2350", 13, 12); px("#ffffff", 14, 12);
    px(SKIN_D, 11, 13, 2, 1);
    px("#a5705b", 11, 14, 2, 1);

    // Corps (sweat lavande) et bras
    px(TOP, 16, 16, 24, 16);
    px(TOP, 40, 16, 16, 16);
    px(TOP, 32, 48, 16, 16);
    // bas des manches : les mains
    px(SKIN, 40, 29, 16, 3); px(SKIN, 32, 61, 16, 3);
    px(TOP_L, 44, 16, 4, 4); px(SKIN, 48, 16, 4, 4); // dessus / dessous du bras droit
    px(TOP_L, 36, 48, 4, 4); px(SKIN, 40, 48, 4, 4); // dessus / dessous du bras gauche
    // poignets et ceinture du sweat
    px(TOP_D, 40, 28, 16, 1); px(TOP_D, 32, 60, 16, 1);
    px(TOP_D, 16, 30, 24, 2);
    // capuche dans le dos, col devant
    px(TOP_D, 32, 20, 8, 3);
    px(TOP_D, 22, 20, 4, 1);
    // le cristal sur la poitrine
    px("#f1efff", 23, 23, 2, 1);
    px("#f1efff", 22, 24, 4, 2);
    px("#c4bef4", 23, 26, 2, 1);
    px("#7f77dd", 24, 24, 2, 2);

    // Jambes
    px(PANTS, 0, 16, 16, 16);
    px(PANTS, 16, 48, 16, 16);
    px(SHOES, 0, 30, 16, 2);
    px(SHOES, 16, 62, 16, 2);
    px(SHOES, 8, 16, 4, 4);
    px(SHOES, 24, 48, 4, 4);
    return c.toDataURL();
  }

  /**
   * Installe le joueur 3D dans `canvas`. Renvoie { setSkin(url, slim, cape), setMode(mode), lookAt(el) }.
   * Le personnage respire, suit la souris, salue au clic, regarde le bouton PLAY,
   * s'endort après 1 minute sans bouger, s'étire le matin et tient une lanterne la nuit.
   */
  function mount(canvas, hero) {
    const viewer = new skinview3d.SkinViewer({
      canvas,
      width: canvas.clientWidth || 300,
      height: canvas.clientHeight || 300,
      skin: facetSkin(),
      model: "default",
    });
    viewer.fov = 38;
    viewer.zoom = 0.7;
    viewer.camera.position.y = 6;
    viewer.globalLight.intensity = 2.4;
    viewer.cameraLight.intensity = 0.9;
    viewer.controls.enableZoom = false;
    viewer.controls.enablePan = false;
    viewer.controls.enableRotate = false;
    viewer.playerWrapper.rotation.y = 0.45;
    const skin = viewer.playerObject.skin;

    // ---------- la lanterne (la nuit), construite avec les briques 3D de la librairie ----------
    const Mesh = skin.head.innerLayer.constructor;
    const Box = skin.head.innerLayer.geometry.constructor;
    const Material = skin.head.innerLayer.material.constructor;
    const Group = viewer.playerWrapper.constructor;
    const Light = viewer.cameraLight.constructor;
    const lantern = new Group();
    const part = (w, h, d, y, color, glow) => {
      const m = new Mesh(new Box(w, h, d), new Material(glow ? { color, emissive: glow, emissiveIntensity: 1.6 } : { color }));
      m.position.y = y;
      lantern.add(m);
    };
    part(0.5, 1.4, 0.5, -0.7, 0x3a3a44); // la chaînette
    part(3, 0.6, 3, -1.7, 0x2b2b33); // le chapeau
    part(2.5, 2.6, 2.5, -3.3, 0xffd08a, 0xff9a2e); // la flamme derrière le verre
    part(3, 0.6, 3, -4.9, 0x2b2b33); // le fond
    const flame = new Light(0xffa040, 3, 30, 1);
    flame.position.set(0, -3.3, 2.5);
    lantern.add(flame);
    lantern.position.set(-1, -10, 0); // au bout de la main droite
    lantern.visible = false;
    skin.rightArm.add(lantern);

    // ---------- les animations ----------
    // La librairie remet tout le corps à zéro quand on change d'animation, d'où des à-coups.
    // On lui donne donc une seule animation, le « mélangeur », qui joue l'animation en cours
    // et fait un fondu depuis la pose précédente à chaque changement.
    const player = viewer.playerObject;
    const parts = [player, skin.head, skin.body, skin.leftArm, skin.rightArm, skin.leftLeg, skin.rightLeg, player.cape, lantern];
    const snap = () => parts.map((o) => [o.position.clone(), o.rotation.clone()]);
    const BLEND = 0.5; // secondes
    // angle de a vers b par le plus court chemin (la librairie utilise parfois 180 rad pour le coucou)
    const turn = (a, b, w) => {
      const d = (((b - a) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
      return a + d * w;
    };
    let current = null, from = null, blendT = 0;
    const mixer = new skinview3d.FunctionAnimation((p, _t, dt) => {
      if (!current) return;
      const headX = skin.head.rotation.x; // la tête qui suit la souris est gérée par follow()
      p.resetJoints();
      p.position.set(0, 0, 0);
      p.rotation.set(0, 0, 0);
      lantern.rotation.set(0, 0, 0);
      current.update(p, dt);
      skin.head.rotation.x = headX;
      if (!from) return;
      blendT += dt;
      const k = Math.min(blendT / BLEND, 1);
      const w = k * k * (3 - 2 * k); // départ et arrivée en douceur
      parts.forEach((o, i) => {
        const [pos, rot] = from[i];
        o.position.lerpVectors(pos, o.position.clone(), w);
        o.rotation.set(turn(rot.x, o.rotation.x, w), turn(rot.y, o.rotation.y, w), turn(rot.z, o.rotation.z, w));
      });
      skin.head.rotation.x = headX;
      if (k === 1) from = null;
    });
    const play = (anim) => {
      from = current ? snap() : null;
      blendT = 0;
      current = anim;
    };
    viewer.animation = mixer;

    // repos : la respiration de la librairie, plus le bras tendu quand il tient la lanterne
    const idleAnim = () =>
      new skinview3d.FunctionAnimation((p, t) => {
        const k = 2 * t;
        p.skin.leftArm.rotation.z = 0.03 * Math.cos(k) + 0.02 * Math.PI;
        p.skin.rightArm.rotation.z = 0.03 * Math.cos(k + Math.PI) - 0.02 * Math.PI;
        p.cape.rotation.x = 0.01 * Math.sin(k) + 0.06 * Math.PI;
        if (lantern.visible) {
          const arm = -0.55 + 0.03 * Math.sin(k);
          p.skin.rightArm.rotation.x = arm;
          lantern.rotation.x = -arm; // la lanterne reste pendue à la verticale
          lantern.rotation.z = 0.08 * Math.sin(t * 1.3);
        } else p.skin.rightArm.rotation.x = 0;
      });

    // étirement : les deux bras montent au-dessus de la tête, puis redescendent
    let stretching = false;
    const stretch = (then) => {
      stretching = true;
      let done = false;
      play(new skinview3d.FunctionAnimation((p, t) => {
        const k = Math.sin(Math.min(t / 2.2, 1) * Math.PI);
        p.skin.leftArm.rotation.x = p.skin.rightArm.rotation.x = -Math.PI * 0.9 * k;
        p.skin.leftArm.rotation.z = 0.3 * k;
        p.skin.rightArm.rotation.z = -0.3 * k;
        lantern.rotation.x = Math.PI * 0.9 * k;
        if (t > 2.3 && !done) {
          done = true;
          stretching = false;
          then();
        }
      }));
    };

    // ---------- où il regarde ----------
    let target = 0.45, pitch = 0, lookEl = null, asleep = false;
    hero.addEventListener("mousemove", (e) => {
      if (lookEl) return;
      const r = canvas.getBoundingClientRect();
      const dx = (e.clientX - (r.left + r.width / 2)) / hero.clientWidth;
      const dy = (e.clientY - (r.top + r.height * 0.25)) / hero.clientHeight;
      target = Math.max(-0.9, Math.min(0.9, dx * 1.6));
      pitch = Math.max(-0.4, Math.min(0.4, dy * 0.8));
    });
    hero.addEventListener("mouseleave", () => ((target = 0.45), (pitch = 0)));
    (function follow() {
      requestAnimationFrame(follow);
      if (viewer.renderPaused) return;
      let ty = target, tp = pitch;
      if (asleep) (ty = 0.45), (tp = 0.55); // la tête tombe
      else if (stretching) tp = -0.35; // il regarde en l'air en s'étirant
      else if (lookEl) {
        // il fixe le bouton PLAY
        const r = canvas.getBoundingClientRect(), b = lookEl.getBoundingClientRect();
        ty = Math.max(-0.9, Math.min(0.9, ((b.left + b.width / 2 - (r.left + r.width / 2)) / hero.clientWidth) * 1.6));
        tp = Math.max(-0.4, Math.min(0.4, ((b.top + b.height / 2 - (r.top + r.height * 0.25)) / hero.clientHeight) * 0.8));
      }
      const w = viewer.playerWrapper.rotation;
      w.y += (ty - w.y) * (asleep ? 0.02 : 0.08);
      skin.head.rotation.x += (tp - skin.head.rotation.x) * (asleep ? 0.015 : 0.1);
    })();

    // ---------- l'état du launcher : repos, marche pendant la préparation, coucou au lancement ----------
    let mode = "idle", timer;
    const idle = () => play(idleAnim());
    const wave = (then) => {
      play(new skinview3d.WaveAnimation());
      clearTimeout(timer);
      timer = setTimeout(then, 2400);
    };
    function setMode(next) {
      if (next === mode) return;
      mode = next;
      clearTimeout(timer);
      if (asleep) wake(false);
      stretching = false;
      viewer.renderPaused = document.hidden;
      if (next === "loading") {
        const walk = new skinview3d.WalkingAnimation();
        walk.speed = 0.9;
        play(walk);
      } else if (next === "running") {
        // il salue, puis s'immobilise : plus de rendu 3D tant que Minecraft tourne
        wave(() => {
          idle();
          timer = setTimeout(() => (viewer.renderPaused = true), 600);
        });
      } else idle();
    }
    // un clic sur le joueur : il fait coucou (sauf pendant une partie, un étirement ou son réveil)
    canvas.addEventListener("click", () => {
      if (mode === "idle" && !stretching && !asleep) wave(idle);
    });

    // ---------- il s'endort après 1 minute sans bouger ----------
    const zz = document.createElement("div");
    zz.className = "zz";
    zz.hidden = true;
    zz.setAttribute("aria-hidden", "true");
    zz.append(...["z", "z", "Z"].map((t) => Object.assign(document.createElement("span"), { textContent: t })));
    canvas.parentElement.append(zz);
    let sleepTimer;
    function sleep() {
      if (mode !== "idle" || stretching || document.hidden) return poke();
      asleep = true;
      viewer.animation.speed = 0.45; // respiration lente
      zz.hidden = false;
    }
    function wake(withStretch = true) {
      asleep = false;
      zz.hidden = true;
      viewer.animation.speed = 1;
      if (withStretch && mode === "idle") stretch(idle);
    }
    function poke() {
      if (asleep) wake();
      clearTimeout(sleepTimer);
      sleepTimer = setTimeout(sleep, 60000);
    }
    for (const ev of ["mousemove", "mousedown", "keydown", "wheel"]) window.addEventListener(ev, poke, { passive: true });
    poke();

    // ---------- selon l'heure : la lanterne la nuit, un étirement le matin ----------
    function applyTimeOfDay() {
      const h = new Date().getHours();
      const night = h >= 20 || h < 6;
      lantern.visible = night;
      hero.classList.toggle("night", night);
    }
    applyTimeOfDay();
    setInterval(applyTimeOfDay, 60000);
    const hour = new Date().getHours();
    if (hour >= 6 && hour < 11) setTimeout(() => mode === "idle" && !asleep && stretch(idle), 1200);
    idle();

    // la librairie fixe la taille du canvas en pixels : on suit donc son conteneur.
    // Quand l'accueil est caché (autre page), sa taille tombe à 0 : on garde la dernière taille connue.
    const box = canvas.parentElement;
    new ResizeObserver(() => {
      const w = box.clientWidth, h = box.clientHeight;
      if (!w || !h) return;
      viewer.width = w;
      viewer.height = h;
    }).observe(box);

    // pas de rendu 3D quand la fenêtre est cachée (le jeu tourne, l'app est réduite)
    document.addEventListener("visibilitychange", () => {
      if (mode !== "running") viewer.renderPaused = document.hidden;
    });

    // ce que le joueur porte dans le dos : un cosmétique Facet, sinon la cape de son compte Microsoft
    let accountCape = null, equipped = null;
    function applyBack() {
      const url = equipped?.url || accountCape;
      if (url) viewer.loadCape(url, { backEquipment: equipped?.wings ? "elytra" : "cape" });
      else viewer.resetCape();
    }

    return {
      viewer,
      setMode,
      setSkin(url, slim, capeUrl) {
        viewer.loadSkin(url || facetSkin(), { model: slim ? "slim" : "default" });
        accountCape = capeUrl || null;
        applyBack();
      },
      /** Cosmétique de dos choisi dans la boutique (cape ou ailes) ; null pour revenir à la cape du compte. */
      setEquipped(url, wings) {
        equipped = url ? { url, wings } : null;
        applyBack();
      },
      /** Le personnage fixe cet élément (le bouton PLAY au survol) ; null pour revenir à la souris. */
      lookAt(el) {
        lookEl = el;
      },
    };
  }

  window.FacetSkin = { mount, facetSkin };
})();
