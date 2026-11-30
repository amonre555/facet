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
   * Installe le joueur 3D dans `canvas`. Renvoie { setSkin(url, slim), setName(name) }.
   * Le personnage respire, se tourne légèrement vers la souris et salue au clic.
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
    viewer.animation = new skinview3d.IdleAnimation();
    viewer.playerWrapper.rotation.y = 0.45;

    // suit la souris (doucement) quand elle passe sur la bannière
    let target = 0.45, pitch = 0;
    hero.addEventListener("mousemove", (e) => {
      const r = canvas.getBoundingClientRect();
      const dx = (e.clientX - (r.left + r.width / 2)) / hero.clientWidth;
      const dy = (e.clientY - (r.top + r.height * 0.25)) / hero.clientHeight;
      target = Math.max(-0.9, Math.min(0.9, dx * 1.6));
      pitch = Math.max(-0.4, Math.min(0.4, dy * 0.8));
    });
    hero.addEventListener("mouseleave", () => ((target = 0.45), (pitch = 0)));
    const head = () => viewer.playerObject.skin.head;
    (function follow() {
      requestAnimationFrame(follow);
      if (viewer.renderPaused) return;
      const w = viewer.playerWrapper.rotation;
      w.y += (target - w.y) * 0.08;
      head().rotation.x += (pitch - head().rotation.x) * 0.1;
    })();

    // l'animation suit l'état du launcher : repos, marche pendant la préparation, coucou au lancement
    let mode = "idle", timer;
    const idle = () => (viewer.animation = new skinview3d.IdleAnimation());
    const wave = (then) => {
      viewer.animation = new skinview3d.WaveAnimation();
      clearTimeout(timer);
      timer = setTimeout(then, 2400);
    };
    function setMode(next) {
      if (next === mode) return;
      mode = next;
      clearTimeout(timer);
      viewer.renderPaused = document.hidden;
      if (next === "loading") {
        const walk = new skinview3d.WalkingAnimation();
        walk.speed = 0.9;
        viewer.animation = walk;
      } else if (next === "running") {
        // il salue, puis s'immobilise : plus de rendu 3D tant que Minecraft tourne
        wave(() => {
          idle();
          timer = setTimeout(() => (viewer.renderPaused = true), 600);
        });
      } else idle();
    }
    // un clic sur le joueur : il fait coucou (sauf pendant une partie)
    canvas.addEventListener("click", () => {
      if (mode === "idle") wave(idle);
    });

    new ResizeObserver(() => {
      viewer.width = canvas.clientWidth;
      viewer.height = canvas.clientHeight;
    }).observe(canvas);

    // pas de rendu 3D quand la fenêtre est cachée (le jeu tourne, l'app est réduite)
    document.addEventListener("visibilitychange", () => {
      if (mode !== "running") viewer.renderPaused = document.hidden;
    });

    return {
      viewer,
      setMode,
      setSkin(url, slim) {
        viewer.loadSkin(url || facetSkin(), { model: slim ? "slim" : "default" });
      },
    };
  }

  window.FacetSkin = { mount, facetSkin };
})();
