'use strict';

/*
 * Eco3D: Interactive 3D Trees, 3D Solar Arrays & 3D UI Depth Engine for EcoTrack.
 * Uses Three.js (WebGL + OrbitControls + PCFSoftShadowMap) when available,
 * and seamlessly falls back to a zero-dependency 3D-projected Canvas polygon renderer
 * if WebGL or the CDN is unavailable.
 */

(() => {
  const prefersReducedMotion = () =>
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const isDarkTheme = () =>
    window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;

  /* ---------------- 3D UI Card Tilt + Glare ---------------- */

  function initCardTilt() {
    if (prefersReducedMotion()) return;
    if (window.matchMedia && window.matchMedia('(hover: none)').matches) return;

    const cards = document.querySelectorAll('.card');
    cards.forEach((card) => {
      if (card.dataset.tiltBound) return;
      if (card.classList.contains('no-tilt') || card.classList.contains('eco-world-card')) return;
      card.dataset.tiltBound = '1';

      let raf = 0;
      const reset = () => {
        if (raf) cancelAnimationFrame(raf);
        card.classList.remove('is-tilting');
        card.style.setProperty('--rx', '0deg');
        card.style.setProperty('--ry', '0deg');
        card.style.setProperty('--tz', '0px');
        card.style.setProperty('--glare-op', '0');
      };

      card.addEventListener('pointermove', (e) => {
        if (e.pointerType !== 'mouse') return;
        const targetTag = e.target && e.target.tagName;
        if (
          targetTag === 'INPUT' ||
          targetTag === 'SELECT' ||
          targetTag === 'TEXTAREA' ||
          targetTag === 'CANVAS' ||
          targetTag === 'IFRAME'
        ) {
          reset();
          return;
        }
        const rect = card.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const px = (e.clientX - rect.left) / rect.width;
        const py = (e.clientY - rect.top) / rect.height;
        const maxTilt = card.classList.contains('stat') ? 6 : 2.6;
        const ry = (px - 0.5) * (maxTilt * 2);
        const rx = (0.5 - py) * (maxTilt * 2);

        if (raf) cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
          card.classList.add('is-tilting');
          card.style.setProperty('--rx', `${rx.toFixed(2)}deg`);
          card.style.setProperty('--ry', `${ry.toFixed(2)}deg`);
          card.style.setProperty('--tz', card.classList.contains('stat') ? '8px' : '4px');
          card.style.setProperty('--mx', `${(px * 100).toFixed(1)}%`);
          card.style.setProperty('--my', `${(py * 100).toFixed(1)}%`);
          card.style.setProperty('--glare-op', '1');
        });
      });

      card.addEventListener('pointerleave', reset);
    });
  }

  /* ---------------- Three.js Loader ---------------- */

  let threeBundlePromise = null;
  function loadThree() {
    if (threeBundlePromise) return threeBundlePromise;
    threeBundlePromise = Promise.all([
      import('three'),
      import('three/addons/controls/OrbitControls.js'),
    ])
      .then(([THREE, controlsMod]) => ({ THREE, OrbitControls: controlsMod.OrbitControls }))
      .catch(() => null);
    return threeBundlePromise;
  }

  function replaceCanvasFresh(oldCanvas) {
    const fresh = oldCanvas.cloneNode(false);
    oldCanvas.replaceWith(fresh);
    return fresh;
  }

  /* ---------------- Shared Solar / Sun Math ---------------- */

  function computeSunMetrics(sunHour, cleanShare, solarKw) {
    const clampedHour = Math.max(6, Math.min(21, Number(sunHour) || 13));
    // Daylight arc from 6:00 (0 rad) to 19:00 (PI rad), then dusk/night
    const dayPhase = Math.max(0, Math.min(1, (clampedHour - 6) / 13));
    const elevation = Math.sin(dayPhase * Math.PI); // 0 at dawn/dusk, 1 at solar noon
    const isNight = clampedHour >= 19.3;
    const azimuth = (dayPhase - 0.5) * Math.PI * 0.9;
    const panelTilt = 0.25 + (1 - elevation) * 0.42; // panels tilt steeper when sun is low
    const solarEfficiency = isNight ? 0.04 : Math.max(0.12, elevation);
    const activeClean = Math.max(5, Math.min(100, Number(cleanShare) || 30));
    const liveOutputKw = Number(solarKw || 3) * solarEfficiency * (0.55 + activeClean / 200);
    return {
      hour: clampedHour,
      dayPhase,
      elevation,
      isNight,
      azimuth,
      panelTilt,
      solarEfficiency,
      liveOutputKw,
    };
  }

  function formatHourLabel(hour) {
    const h = Math.floor(hour);
    const m = Math.round((hour - h) * 60);
    const suffix = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
  }

  /* ---------------- Procedural Canvas Textures (Three.js) ---------------- */

  function createSolarCellTexture(THREE) {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 192;
    const ctx = c.getContext('2d');

    const grad = ctx.createLinearGradient(0, 0, 256, 192);
    grad.addColorStop(0, '#0f3057');
    grad.addColorStop(0.5, '#17487e');
    grad.addColorStop(1, '#0b2240');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 192);

    // Individual silicon cells (6x4)
    const cols = 6;
    const rows = 4;
    const cw = 256 / cols;
    const ch = 192 / rows;
    ctx.strokeStyle = 'rgba(155, 225, 255, 0.72)';
    ctx.lineWidth = 2;
    for (let x = 0; x <= cols; x++) {
      ctx.beginPath();
      ctx.moveTo(x * cw, 0);
      ctx.lineTo(x * cw, 192);
      ctx.stroke();
    }
    for (let y = 0; y <= rows; y++) {
      ctx.beginPath();
      ctx.moveTo(0, y * ch);
      ctx.lineTo(256, y * ch);
      ctx.stroke();
    }

    // Fine silver busbars
    ctx.strokeStyle = 'rgba(210, 240, 255, 0.25)';
    ctx.lineWidth = 1;
    for (let x = 0; x < cols; x++) {
      for (let b = 1; b <= 2; b++) {
        const bx = x * cw + (cw * b) / 3;
        ctx.beginPath();
        ctx.moveTo(bx, 0);
        ctx.lineTo(bx, 192);
        ctx.stroke();
      }
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /* ---------------- Three.js 3D Object Builders ---------------- */

  function buildThreePineTree(THREE, scale = 1, tint = 0) {
    const group = new THREE.Group();
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6d472b, roughness: 0.92 });
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.11 * scale, 0.17 * scale, 0.95 * scale, 8), trunkMat);
    trunk.position.y = 0.47 * scale;
    trunk.castShadow = true;
    trunk.receiveShadow = true;
    group.add(trunk);

    const canopy = new THREE.Group();
    const greens = [0x1c6b42, 0x248251, 0x2f9c63];
    const tiers = [
      { r: 0.78, h: 1.05, y: 1.15 },
      { r: 0.62, h: 0.95, y: 1.72 },
      { r: 0.42, h: 0.82, y: 2.25 },
    ];
    tiers.forEach((t, idx) => {
      const color = new THREE.Color(greens[idx]).offsetHSL(tint * 0.03, 0, tint * 0.04);
      const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.8, flatShading: true });
      const cone = new THREE.Mesh(new THREE.ConeGeometry(t.r * scale, t.h * scale, 7), mat);
      cone.position.y = t.y * scale;
      cone.rotation.y = idx * 0.45;
      cone.castShadow = true;
      cone.receiveShadow = true;
      canopy.add(cone);
    });
    group.add(canopy);
    group.userData = { kind: 'tree', species: 'Alpine Pine', canopy };
    return group;
  }

  function buildThreeBroadleafTree(THREE, scale = 1, tint = 0) {
    const group = new THREE.Group();
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x744d31, roughness: 0.9 });
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.12 * scale, 0.2 * scale, 1.15 * scale, 8), trunkMat);
    trunk.position.y = 0.57 * scale;
    trunk.castShadow = true;
    trunk.receiveShadow = true;
    group.add(trunk);

    // Side branch
    const branch = new THREE.Mesh(new THREE.CylinderGeometry(0.05 * scale, 0.08 * scale, 0.55 * scale, 6), trunkMat);
    branch.position.set(0.18 * scale, 0.92 * scale, 0);
    branch.rotation.z = -0.65;
    branch.castShadow = true;
    group.add(branch);

    const canopy = new THREE.Group();
    const puffs = [
      { x: 0, y: 1.58, z: 0, r: 0.66, c: 0x268b57 },
      { x: 0.36, y: 1.42, z: 0.16, r: 0.46, c: 0x33a669 },
      { x: -0.34, y: 1.44, z: -0.14, r: 0.48, c: 0x1e7447 },
      { x: 0.05, y: 1.88, z: -0.1, r: 0.42, c: 0x43b978 },
    ];
    puffs.forEach((p) => {
      const color = new THREE.Color(p.c).offsetHSL(tint * 0.03, 0, tint * 0.04);
      const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.78, flatShading: true });
      const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(p.r * scale, 1), mat);
      crown.position.set(p.x * scale, p.y * scale, p.z * scale);
      crown.castShadow = true;
      crown.receiveShadow = true;
      canopy.add(crown);
    });
    group.add(canopy);
    group.userData = { kind: 'tree', species: 'Broadleaf Canopy', canopy };
    return group;
  }

  function buildThreeSapling(THREE, scale = 0.7) {
    const group = new THREE.Group();
    const trunk = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05 * scale, 0.08 * scale, 0.65 * scale, 6),
      new THREE.MeshStandardMaterial({ color: 0x7e5a3a, roughness: 0.9 })
    );
    trunk.position.y = 0.32 * scale;
    trunk.castShadow = true;
    group.add(trunk);

    const canopy = new THREE.Group();
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x52cc84, roughness: 0.7, flatShading: true });
    const leaf = new THREE.Mesh(new THREE.DodecahedronGeometry(0.42 * scale, 0), leafMat);
    leaf.position.y = 0.82 * scale;
    leaf.castShadow = true;
    canopy.add(leaf);
    group.add(canopy);
    group.userData = { kind: 'tree', species: 'New Eco Sapling', canopy };
    return group;
  }

  function buildThreeSolarPanel(THREE, cellTexture, width = 1.65, depth = 1.15) {
    const group = new THREE.Group();

    const concreteMat = new THREE.MeshStandardMaterial({ color: 0x9aa8a0, roughness: 0.85 });
    const steelMat = new THREE.MeshStandardMaterial({ color: 0xc8d4dd, metalness: 0.65, roughness: 0.35 });
    const frameMat = new THREE.MeshStandardMaterial({ color: 0xdbe6ee, metalness: 0.72, roughness: 0.28 });
    const cellMat = new THREE.MeshStandardMaterial({
      map: cellTexture,
      roughness: 0.18,
      metalness: 0.45,
      emissive: new THREE.Color(0x0a2e52),
      emissiveIntensity: 0.25,
    });

    // Footing + twin pedestals
    const footing = new THREE.Mesh(new THREE.BoxGeometry(width * 0.76, 0.1, 0.36), concreteMat);
    footing.position.y = 0.05;
    footing.receiveShadow = true;
    group.add(footing);

    [-width * 0.28, width * 0.28].forEach((px) => {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.68, 8), steelMat);
      post.position.set(px, 0.38, 0);
      post.castShadow = true;
      group.add(post);
    });

    // Tilting panel head
    const head = new THREE.Group();
    head.position.set(0, 0.72, 0);
    head.rotation.x = 0.45;

    const frame = new THREE.Mesh(new THREE.BoxGeometry(width, 0.06, depth), frameMat);
    frame.castShadow = true;
    frame.receiveShadow = true;
    head.add(frame);

    const surface = new THREE.Mesh(new THREE.BoxGeometry(width - 0.1, 0.025, depth - 0.1), cellMat);
    surface.position.y = 0.03;
    surface.receiveShadow = true;
    head.add(surface);

    // Subtle status LED on rack frame
    const ledMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.8,
    });
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 8), ledMat);
    led.position.set(width * 0.43, 0.045, depth * 0.42);
    head.add(led);

    group.add(head);
    group.userData = { kind: 'solar', head, cellMat, ledMat };
    return group;
  }

  function buildThreeEcoBuilding(THREE, cellTexture, isBusiness) {
    const group = new THREE.Group();
    const wallMat = new THREE.MeshStandardMaterial({
      color: isBusiness ? 0xe7f1ed : 0xf4efe4,
      roughness: 0.7,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: 0x227c50,
      roughness: 0.6,
    });
    const windowMat = new THREE.MeshStandardMaterial({
      color: 0x7dd3fc,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.15,
      roughness: 0.2,
      metalness: 0.3,
    });

    const w = isBusiness ? 2.5 : 2.0;
    const h = isBusiness ? 2.2 : 1.35;
    const d = isBusiness ? 2.0 : 1.7;

    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
    body.position.y = h / 2;
    body.castShadow = true;
    body.receiveShadow = true;
    group.add(body);

    // Base plinth
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(w + 0.18, 0.16, d + 0.18), accentMat);
    plinth.position.y = 0.08;
    plinth.receiveShadow = true;
    group.add(plinth);

    // Windows
    const rows = isBusiness ? 2 : 1;
    for (let r = 0; r < rows; r++) {
      for (let c = -1; c <= 1; c++) {
        if (!isBusiness && c === 0) continue;
        const win = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.36, 0.06), windowMat);
        win.position.set(c * 0.62, 0.68 + r * 0.78, d / 2 + 0.01);
        group.add(win);
      }
    }

    // Door
    const door = new THREE.Mesh(
      new THREE.BoxGeometry(0.42, 0.68, 0.06),
      new THREE.MeshStandardMaterial({ color: 0x1a5c3c, roughness: 0.5 })
    );
    door.position.set(0, 0.42, d / 2 + 0.01);
    group.add(door);

    // Roof slab
    const roof = new THREE.Mesh(
      new THREE.BoxGeometry(w + 0.24, 0.14, d + 0.24),
      new THREE.MeshStandardMaterial({ color: 0x33473b, roughness: 0.75 })
    );
    roof.position.y = h + 0.07;
    roof.castShadow = true;
    roof.receiveShadow = true;
    group.add(roof);

    // Rooftop 3D Solar Panels
    const roofPanels = [];
    const cols = isBusiness ? 2 : 2;
    for (let i = 0; i < cols; i++) {
      const rp = buildThreeSolarPanel(THREE, cellTexture, 0.9, 0.72);
      rp.scale.set(0.95, 0.75, 0.95);
      rp.position.set((i - 0.5) * 1.02, h + 0.13, -0.1);
      group.add(rp);
      roofPanels.push(rp);
    }

    group.userData = { kind: 'building', windowMat, roofPanels };
    return group;
  }

  function buildThreeWindTurbine(THREE) {
    const group = new THREE.Group();
    const poleMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.4, metalness: 0.2 });
    const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.13, 3.0, 10), poleMat);
    tower.position.y = 1.5;
    tower.castShadow = true;
    group.add(tower);

    const nacelle = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.2, 0.42), poleMat);
    nacelle.position.set(0, 3.0, 0.06);
    nacelle.castShadow = true;
    group.add(nacelle);

    const rotor = new THREE.Group();
    rotor.position.set(0, 3.0, 0.28);
    for (let i = 0; i < 3; i++) {
      const bladeWrap = new THREE.Group();
      bladeWrap.rotation.z = (i * Math.PI * 2) / 3;
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.05, 0.03), poleMat);
      blade.position.y = 0.54;
      blade.castShadow = true;
      bladeWrap.add(blade);
      rotor.add(bladeWrap);
    }
    group.add(rotor);
    group.userData = { rotor };
    return group;
  }

  /* ---------------- Three.js Main EcoWorld Scene ---------------- */

  function createThreeWorldScene(THREE, OrbitControls, canvas, callbacks) {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const scene = new THREE.Scene();

    const camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.1, 140);
    camera.position.set(10.5, 7.6, 12.2);

    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.maxPolarAngle = Math.PI * 0.46;
    controls.minPolarAngle = 0.22;
    controls.minDistance = 6.5;
    controls.maxDistance = 23;
    controls.target.set(0, 0.7, 0);

    // Lighting
    const hemiLight = new THREE.HemisphereLight(0xdff5ff, 0x2f6841, 0.85);
    scene.add(hemiLight);

    const sunLight = new THREE.DirectionalLight(0xfff5dc, 1.85);
    sunLight.position.set(8, 12, 6);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.set(1024, 1024);
    sunLight.shadow.camera.near = 1;
    sunLight.shadow.camera.far = 36;
    const d = 11;
    sunLight.shadow.camera.left = -d;
    sunLight.shadow.camera.right = d;
    sunLight.shadow.camera.top = d;
    sunLight.shadow.camera.bottom = -d;
    sunLight.shadow.bias = -0.0005;
    scene.add(sunLight);

    // 3D Sun + Glow Halo
    const sunGroup = new THREE.Group();
    const sunSphere = new THREE.Mesh(
      new THREE.SphereGeometry(0.75, 20, 20),
      new THREE.MeshBasicMaterial({ color: 0xffd15c })
    );
    const sunHalo = new THREE.Mesh(
      new THREE.SphereGeometry(1.15, 20, 20),
      new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.26 })
    );
    sunGroup.add(sunSphere, sunHalo);
    scene.add(sunGroup);

    // Floating 3D Island Base
    const worldGroup = new THREE.Group();
    scene.add(worldGroup);

    const earthBase = new THREE.Mesh(
      new THREE.CylinderGeometry(8.5, 7.4, 1.15, 36),
      new THREE.MeshStandardMaterial({ color: 0x6f533c, roughness: 0.95, flatShading: true })
    );
    earthBase.position.y = -0.62;
    earthBase.receiveShadow = true;
    worldGroup.add(earthBase);

    const meadow = new THREE.Mesh(
      new THREE.CylinderGeometry(8.65, 8.5, 0.28, 36),
      new THREE.MeshStandardMaterial({ color: 0x58ab6b, roughness: 0.88 })
    );
    meadow.position.y = -0.08;
    meadow.receiveShadow = true;
    worldGroup.add(meadow);

    // Elevated Forest Knoll on the Left (-X)
    const forestHill = new THREE.Mesh(
      new THREE.CylinderGeometry(3.7, 4.4, 0.35, 24),
      new THREE.MeshStandardMaterial({ color: 0x4a9b5d, roughness: 0.88 })
    );
    forestHill.position.set(-3.1, 0.12, -0.4);
    forestHill.receiveShadow = true;
    worldGroup.add(forestHill);

    // Solar Park Concrete Pad on the Right (+X)
    const solarPad = new THREE.Mesh(
      new THREE.BoxGeometry(5.6, 0.14, 4.9),
      new THREE.MeshStandardMaterial({ color: 0xd4e2da, roughness: 0.82 })
    );
    solarPad.position.set(2.9, 0.06, 0.7);
    solarPad.receiveShadow = true;
    worldGroup.add(solarPad);

    // Connecting Eco-Path
    const path = new THREE.Mesh(
      new THREE.BoxGeometry(2.4, 0.06, 0.85),
      new THREE.MeshStandardMaterial({ color: 0xe6dec8, roughness: 0.9 })
    );
    path.position.set(0.1, 0.06, 1.3);
    path.receiveShadow = true;
    worldGroup.add(path);

    const cellTexture = createSolarCellTexture(THREE);

    // Dynamic Collections
    const treesGroup = new THREE.Group();
    const solarGroup = new THREE.Group();
    const buildingGroup = new THREE.Group();
    const particleGroup = new THREE.Group();
    const cloudGroup = new THREE.Group();
    worldGroup.add(treesGroup, solarGroup, buildingGroup, particleGroup, cloudGroup);

    // Wind turbine on back hill
    const turbine = buildThreeWindTurbine(THREE);
    turbine.position.set(0.3, 0.05, -4.7);
    turbine.rotation.y = -0.3;
    worldGroup.add(turbine);

    // 3D Clouds
    const cloudMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, transparent: true, opacity: 0.88 });
    const clouds = [];
    [
      { x: -4.2, y: 6.1, z: -3.2, s: 0.85 },
      { x: 3.5, y: 6.7, z: -2.0, s: 1.0 },
      { x: 0.2, y: 5.8, z: 3.4, s: 0.75 },
    ].forEach((c) => {
      const cg = new THREE.Group();
      [
        [0, 0, 0, 0.55],
        [0.45, -0.05, 0.08, 0.42],
        [-0.42, -0.08, -0.05, 0.4],
      ].forEach(([px, py, pz, r]) => {
        const puff = new THREE.Mesh(new THREE.SphereGeometry(r, 10, 10), cloudMat);
        puff.position.set(px, py, pz);
        cg.add(puff);
      });
      cg.scale.setScalar(c.s);
      cg.position.set(c.x, c.y, c.z);
      cloudGroup.add(cg);
      clouds.push({ group: cg, baseX: c.x, speed: 0.18 + Math.random() * 0.14 });
    });

    // Energy Flow Orbs (Solar -> Eco Building)
    const energyOrbs = [];
    const orbGeo = new THREE.SphereGeometry(0.09, 10, 10);
    const orbMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
    for (let i = 0; i < 10; i++) {
      const orb = new THREE.Mesh(orbGeo, orbMat);
      particleGroup.add(orb);
      energyOrbs.push({ mesh: orb, phase: i / 10, lane: i % 2 });
    }

    // Oxygen / Leaf Sparkles around 3D Trees
    const oxygenOrbs = [];
    const oxyGeo = new THREE.SphereGeometry(0.055, 8, 8);
    const oxyMat = new THREE.MeshBasicMaterial({ color: 0x6ee7b7, transparent: true, opacity: 0.75 });
    for (let i = 0; i < 14; i++) {
      const o = new THREE.Mesh(oxyGeo, oxyMat);
      particleGroup.add(o);
      oxygenOrbs.push({
        mesh: o,
        angle: (i / 14) * Math.PI * 2,
        radius: 1.2 + (i % 4) * 0.85,
        speed: 0.35 + (i % 3) * 0.15,
        baseY: 0.8 + (i % 5) * 0.45,
      });
    }

    // Predefined scenic tree slots around the forest knoll & perimeter
    const TREE_SLOTS = [
      { x: -3.2, y: 0.28, z: -0.5, type: 'pine', s: 1.15 },
      { x: -4.4, y: 0.28, z: 0.5, type: 'broad', s: 1.05 },
      { x: -2.1, y: 0.28, z: -1.6, type: 'broad', s: 1.1 },
      { x: -4.6, y: 0.28, z: -1.3, type: 'pine', s: 0.98 },
      { x: -1.9, y: 0.28, z: 0.9, type: 'pine', s: 0.95 },
      { x: -3.5, y: 0.28, z: 1.7, type: 'broad', s: 0.92 },
      { x: -5.6, y: 0.05, z: -0.2, type: 'pine', s: 1.05 },
      { x: -5.2, y: 0.05, z: 2.3, type: 'broad', s: 0.95 },
      { x: -3.2, y: 0.28, z: -2.3, type: 'pine', s: 0.88 },
      { x: -1.6, y: 0.05, z: -3.5, type: 'broad', s: 1.0 },
      { x: -4.1, y: 0.05, z: -3.2, type: 'pine', s: 1.12 },
      { x: -6.1, y: 0.05, z: 1.2, type: 'sapling', s: 0.9 },
      { x: -2.4, y: 0.05, z: 3.1, type: 'broad', s: 0.9 },
      { x: -0.8, y: 0.05, z: 3.8, type: 'sapling', s: 0.85 },
      { x: -6.2, y: 0.05, z: -1.9, type: 'pine', s: 0.92 },
      { x: -0.6, y: 0.05, z: -2.8, type: 'sapling', s: 0.85 },
      { x: 4.5, y: 0.05, z: -3.5, type: 'broad', s: 0.92 },
      { x: 5.9, y: 0.05, z: -1.8, type: 'pine', s: 0.95 },
      { x: 6.1, y: 0.05, z: 2.1, type: 'sapling', s: 0.88 },
      { x: -4.0, y: 0.05, z: 3.6, type: 'pine', s: 0.9 },
      { x: -1.2, y: 0.05, z: -5.2, type: 'broad', s: 0.95 },
      { x: 2.3, y: 0.05, z: -5.0, type: 'pine', s: 0.95 },
    ];

    const SOLAR_SLOTS = [
      { x: 1.6, y: 0.12, z: -0.4 },
      { x: 3.5, y: 0.12, z: -0.4 },
      { x: 5.2, y: 0.12, z: -0.4 },
      { x: 1.6, y: 0.12, z: 1.6 },
      { x: 3.5, y: 0.12, z: 1.6 },
      { x: 5.2, y: 0.12, z: 1.6 },
    ];

    let currentState = {
      treeCount: 12,
      solarRackCount: 4,
      cleanShare: 30,
      solarKw: 3,
      sunHour: 13,
      isBusiness: false,
      autoOrbit: !prefersReducedMotion(),
    };

    let treeMeshes = [];
    let solarMeshes = [];
    let buildingMesh = null;
    let cameraGoal = null;

    function rebuildEntities() {
      // Trees
      treesGroup.clear();
      treeMeshes = [];
      const count = Math.max(4, Math.min(TREE_SLOTS.length, currentState.treeCount));
      for (let i = 0; i < count; i++) {
        const slot = TREE_SLOTS[i];
        const tint = ((i % 5) - 2) * 0.4;
        const tree =
          slot.type === 'pine'
            ? buildThreePineTree(THREE, slot.s, tint)
            : slot.type === 'sapling'
            ? buildThreeSapling(THREE, slot.s)
            : buildThreeBroadleafTree(THREE, slot.s, tint);
        tree.position.set(slot.x, slot.y, slot.z);
        tree.rotation.y = i * 0.9;
        tree.userData.swayOffset = i * 0.8;
        treesGroup.add(tree);
        treeMeshes.push(tree);
      }

      // Solar Farm Racks
      solarGroup.clear();
      solarMeshes = [];
      const rackCount = Math.max(2, Math.min(SOLAR_SLOTS.length, currentState.solarRackCount));
      for (let i = 0; i < rackCount; i++) {
        const slot = SOLAR_SLOTS[i];
        const panel = buildThreeSolarPanel(THREE, cellTexture, 1.55, 1.08);
        panel.position.set(slot.x, slot.y, slot.z);
        solarGroup.add(panel);
        solarMeshes.push(panel);
      }

      // Eco Building with Rooftop Solars
      buildingGroup.clear();
      buildingMesh = buildThreeEcoBuilding(THREE, cellTexture, currentState.isBusiness);
      buildingMesh.position.set(-0.2, 0.05, -1.8);
      buildingGroup.add(buildingMesh);
    }

    function applySunAndEnergy() {
      const m = computeSunMetrics(currentState.sunHour, currentState.cleanShare, currentState.solarKw);

      // Sun arc position
      const sunX = Math.sin(m.azimuth) * 12;
      const sunY = Math.max(1.2, m.elevation * 11.5);
      const sunZ = 4.8 - m.elevation * 2.2;
      sunGroup.position.set(sunX, sunY, sunZ);
      sunLight.position.set(sunX, Math.max(3, sunY), sunZ);

      // Warmth & intensity by time of day
      if (m.isNight) {
        sunLight.color.setHex(0x6e9eff);
        sunLight.intensity = 0.55;
        hemiLight.intensity = 0.45;
        sunSphere.material.color.setHex(0xdbeafe);
        sunHalo.material.opacity = 0.15;
      } else if (m.elevation < 0.38) {
        sunLight.color.setHex(0xffb469);
        sunLight.intensity = 1.35;
        hemiLight.intensity = 0.72;
        sunSphere.material.color.setHex(0xffb74d);
        sunHalo.material.opacity = 0.32;
      } else {
        sunLight.color.setHex(0xfff6e0);
        sunLight.intensity = 1.85;
        hemiLight.intensity = 0.9;
        sunSphere.material.color.setHex(0xffd55a);
        sunHalo.material.opacity = 0.25;
      }

      // Tilt solar panels toward sun & set photovoltaic glow
      const allSolars = [
        ...solarMeshes,
        ...(buildingMesh?.userData?.roofPanels || []),
      ];
      allSolars.forEach((p) => {
        if (p.userData.head) {
          p.userData.head.rotation.x = m.panelTilt;
          p.userData.head.rotation.y = -m.azimuth * 0.25;
        }
        if (p.userData.cellMat) {
          p.userData.cellMat.emissiveIntensity = m.isNight ? 0.08 : 0.18 + m.solarEfficiency * 0.4;
        }
        if (p.userData.ledMat) {
          p.userData.ledMat.emissiveIntensity = m.isNight ? 0.35 : 1.0;
        }
      });

      // Building window glow at dusk/night
      if (buildingMesh?.userData?.windowMat) {
        buildingMesh.userData.windowMat.emissiveIntensity = m.isNight ? 0.95 : m.elevation < 0.35 ? 0.55 : 0.15;
      }

      // Update parent HUD callback if provided
      if (callbacks?.onUpdate) {
        callbacks.onUpdate({
          treeCount: treeMeshes.length,
          solarPanelsCount: allSolars.length,
          liveOutputKw: m.liveOutputKw,
          sunLabel: formatHourLabel(m.hour),
          isNight: m.isNight,
        });
      }
    }

    // Raycasting for hover tooltips on 3D trees & 3D solar panels
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2(-99, -99);

    function checkHover(clientX, clientY) {
      if (!callbacks?.onHover) return;
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);

      const hits = raycaster.intersectObjects([...treesGroup.children, ...solarGroup.children, ...buildingGroup.children], true);
      if (!hits.length) {
        callbacks.onHover(null);
        return;
      }
      let obj = hits[0].object;
      while (obj && !obj.userData?.kind) obj = obj.parent;
      if (!obj) {
        callbacks.onHover(null);
        return;
      }
      if (obj.userData.kind === 'tree') {
        callbacks.onHover({
          title: `🌳 3D ${obj.userData.species}`,
          detail: 'Absorbs ~21 kg CO₂/year and stabilizes local microclimate.',
        });
      } else if (obj.userData.kind === 'solar') {
        const m = computeSunMetrics(currentState.sunHour, currentState.cleanShare, currentState.solarKw);
        callbacks.onHover({
          title: '☀️ 3D Photovoltaic Solar Array',
          detail: `Sun-tracking tilt ${Math.round((m.panelTilt * 180) / Math.PI)}° · Est. ${m.liveOutputKw.toFixed(1)} kW live clean power`,
        });
      } else if (obj.userData.kind === 'building') {
        callbacks.onHover({
          title: currentState.isBusiness ? '🏢 3D Solar Eco-Office' : '🏡 3D Solar Eco-Home',
          detail: 'Powered by rooftop solar panels & clean-grid energy.',
        });
      }
    }

    canvas.addEventListener('pointermove', (e) => checkHover(e.clientX, e.clientY));
    canvas.addEventListener('pointerleave', () => callbacks?.onHover?.(null));

    function resize() {
      const parent = canvas.parentElement;
      if (!parent) return;
      const w = Math.max(200, parent.clientWidth);
      const h = Math.max(160, parent.clientHeight);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }

    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);

    rebuildEntities();
    applySunAndEnergy();
    resize();

    const PRESETS = {
      overview: { pos: [10.5, 7.6, 12.2], target: [0, 0.7, 0] },
      forest: { pos: [-7.8, 5.2, 7.4], target: [-3.2, 1.0, -0.3] },
      solar: { pos: [7.8, 4.6, 7.2], target: [3.2, 0.7, 0.6] },
      rooftop: { pos: [3.6, 4.8, 4.2], target: [-0.2, 1.4, -1.8] },
    };

    const clock = new THREE.Clock();
    let rafId = 0;
    let disposed = false;

    function animate() {
      if (disposed) return;
      rafId = requestAnimationFrame(animate);
      const t = clock.getElapsedTime();
      const reduced = prefersReducedMotion();

      if (cameraGoal) {
        camera.position.lerp(cameraGoal.pos, 0.08);
        controls.target.lerp(cameraGoal.target, 0.08);
        if (camera.position.distanceTo(cameraGoal.pos) < 0.08) cameraGoal = null;
      } else if (currentState.autoOrbit && !reduced) {
        controls.autoRotate = true;
        controls.autoRotateSpeed = 0.65;
      } else {
        controls.autoRotate = false;
      }

      if (!reduced) {
        // Gentle tree canopy wind sway
        for (const tree of treeMeshes) {
          if (tree.userData.canopy) {
            const off = tree.userData.swayOffset || 0;
            tree.userData.canopy.rotation.z = Math.sin(t * 1.4 + off) * 0.032;
            tree.userData.canopy.rotation.x = Math.cos(t * 1.1 + off) * 0.022;
          }
        }
        // Wind turbine spin
        if (turbine.userData.rotor) {
          turbine.userData.rotor.rotation.z -= 0.022 + (currentState.cleanShare / 100) * 0.025;
        }
        // Drifting clouds
        for (const c of clouds) {
          c.group.position.x = c.baseX + Math.sin(t * c.speed) * 1.1;
        }
        // Flowing solar energy orbs from Solar Pad (3.2, 0.6, 0.5) to Building (-0.2, 0.6, -1.8)
        const m = computeSunMetrics(currentState.sunHour, currentState.cleanShare, currentState.solarKw);
        const speed = m.isNight ? 0.12 : 0.35 + m.solarEfficiency * 0.35;
        for (const orb of energyOrbs) {
          const p = (orb.phase + t * speed) % 1;
          const sx = orb.lane ? 3.6 : 2.1;
          const sz = orb.lane ? 1.4 : -0.3;
          orb.mesh.position.set(
            sx + (-0.2 - sx) * p,
            0.45 + Math.sin(p * Math.PI) * 0.55,
            sz + (-1.6 - sz) * p
          );
          orb.mesh.visible = !m.isNight || orb.lane === 0;
        }
        // Rising oxygen orbs around trees
        for (const o of oxygenOrbs) {
          const a = o.angle + t * o.speed;
          o.mesh.position.set(
            -3.2 + Math.cos(a) * o.radius,
            o.baseY + Math.sin(t * 1.8 + o.angle) * 0.35,
            -0.4 + Math.sin(a) * o.radius
          );
        }
      }

      controls.update();
      renderer.render(scene, camera);
    }
    animate();

    return {
      update(next) {
        const needsRebuild =
          (next.treeCount != null && next.treeCount !== currentState.treeCount) ||
          (next.solarRackCount != null && next.solarRackCount !== currentState.solarRackCount) ||
          (next.isBusiness != null && next.isBusiness !== currentState.isBusiness);
        Object.assign(currentState, next);
        if (needsRebuild) rebuildEntities();
        applySunAndEnergy();
      },
      setPreset(name) {
        const p = PRESETS[name] || PRESETS.overview;
        cameraGoal = {
          pos: new THREE.Vector3(...p.pos),
          target: new THREE.Vector3(...p.target),
        };
      },
      zoom(delta) {
        const dir = new THREE.Vector3().subVectors(camera.position, controls.target);
        const len = Math.max(controls.minDistance, Math.min(controls.maxDistance, dir.length() + delta));
        dir.setLength(len);
        camera.position.copy(controls.target).add(dir);
      },
      dispose() {
        disposed = true;
        cancelAnimationFrame(rafId);
        ro.disconnect();
        controls.dispose();
        renderer.dispose();
      },
    };
  }

  /* ---------------- Three.js Welcome & Solar Mini Scenes ---------------- */

  function createThreeWelcomeScene(THREE, OrbitControls, canvas) {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 2.4, 0.1, 80);
    camera.position.set(6.8, 4.6, 8.2);

    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.enableZoom = false;
    controls.maxPolarAngle = Math.PI * 0.46;
    controls.target.set(0, 0.6, 0);

    scene.add(new THREE.HemisphereLight(0xe6f8ff, 0x2e6a42, 0.95));
    const sun = new THREE.DirectionalLight(0xfff4d6, 1.7);
    sun.position.set(6, 9, 5);
    sun.castShadow = true;
    scene.add(sun);

    const sunBall = new THREE.Mesh(
      new THREE.SphereGeometry(0.55, 16, 16),
      new THREE.MeshBasicMaterial({ color: 0xffd257 })
    );
    sunBall.position.set(4.6, 4.2, -2.5);
    scene.add(sunBall);

    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(5.2, 4.5, 0.85, 28),
      new THREE.MeshStandardMaterial({ color: 0x674e38, roughness: 0.95, flatShading: true })
    );
    base.position.y = -0.45;
    scene.add(base);

    const grass = new THREE.Mesh(
      new THREE.CylinderGeometry(5.3, 5.2, 0.2, 28),
      new THREE.MeshStandardMaterial({ color: 0x55ab68, roughness: 0.88 })
    );
    grass.position.y = -0.02;
    grass.receiveShadow = true;
    scene.add(grass);

    const cellTex = createSolarCellTexture(THREE);
    const house = buildThreeEcoBuilding(THREE, cellTex, false);
    house.position.set(-0.2, 0.05, -0.7);
    scene.add(house);

    const solar1 = buildThreeSolarPanel(THREE, cellTex, 1.35, 0.95);
    solar1.position.set(2.3, 0.08, 0.6);
    const solar2 = buildThreeSolarPanel(THREE, cellTex, 1.35, 0.95);
    solar2.position.set(2.3, 0.08, 1.9);
    scene.add(solar1, solar2);

    const trees = [
      buildThreePineTree(THREE, 1.05, 0),
      buildThreeBroadleafTree(THREE, 0.98, 0.4),
      buildThreePineTree(THREE, 0.85, -0.4),
      buildThreeSapling(THREE, 0.9),
      buildThreeBroadleafTree(THREE, 0.86, 0.2),
    ];
    [
      [-2.8, 0.05, -0.6],
      [-2.3, 0.05, 1.4],
      [-3.5, 0.05, 0.5],
      [0.4, 0.05, 2.2],
      [2.6, 0.05, -1.6],
    ].forEach(([x, y, z], i) => {
      trees[i].position.set(x, y, z);
      scene.add(trees[i]);
    });

    function resize() {
      const p = canvas.parentElement;
      if (!p) return;
      renderer.setSize(Math.max(200, p.clientWidth), Math.max(140, p.clientHeight), false);
      camera.aspect = p.clientWidth / Math.max(1, p.clientHeight);
      camera.updateProjectionMatrix();
    }
    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);
    resize();

    const clock = new THREE.Clock();
    let raf = 0;
    function tick() {
      raf = requestAnimationFrame(tick);
      const t = clock.getElapsedTime();
      if (!prefersReducedMotion()) {
        controls.autoRotate = true;
        controls.autoRotateSpeed = 0.75;
        trees.forEach((tr, i) => {
          if (tr.userData.canopy) tr.userData.canopy.rotation.z = Math.sin(t * 1.5 + i) * 0.03;
        });
      }
      controls.update();
      renderer.render(scene, camera);
    }
    tick();

    return {
      dispose() {
        cancelAnimationFrame(raf);
        ro.disconnect();
        controls.dispose();
        renderer.dispose();
      },
    };
  }

  function createThreeSolarMiniScene(THREE, OrbitControls, canvas) {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, 2.5, 0.1, 60);
    camera.position.set(4.2, 2.8, 5.2);

    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.enableZoom = false;
    controls.maxPolarAngle = Math.PI * 0.45;
    controls.target.set(0, 0.45, 0);

    scene.add(new THREE.HemisphereLight(0xe8f7ff, 0x306a45, 0.9));
    const sun = new THREE.DirectionalLight(0xfff4d4, 1.8);
    sun.position.set(4, 7, 4);
    sun.castShadow = true;
    scene.add(sun);

    const ground = new THREE.Mesh(
      new THREE.CylinderGeometry(3.8, 3.5, 0.35, 24),
      new THREE.MeshStandardMaterial({ color: 0x5aa86e, roughness: 0.88 })
    );
    ground.position.y = -0.2;
    ground.receiveShadow = true;
    scene.add(ground);

    const cellTex = createSolarCellTexture(THREE);
    const racksGroup = new THREE.Group();
    scene.add(racksGroup);

    // Companion 3D tree beside solar array
    const sideTree = buildThreeBroadleafTree(THREE, 0.85, 0.2);
    sideTree.position.set(-2.35, 0, -0.7);
    scene.add(sideTree);

    // Sun + rays
    const sunOrb = new THREE.Mesh(
      new THREE.SphereGeometry(0.36, 14, 14),
      new THREE.MeshBasicMaterial({ color: 0xfbbf24 })
    );
    sunOrb.position.set(2.8, 2.7, -1.6);
    scene.add(sunOrb);

    let panels = [];
    function setRacks(kw, offset) {
      racksGroup.clear();
      panels = [];
      const count = kw >= 6 ? 4 : kw >= 3 ? 3 : 2;
      const spread = 1.48;
      for (let i = 0; i < count; i++) {
        const p = buildThreeSolarPanel(THREE, cellTex, 1.28, 0.95);
        p.position.set((i - (count - 1) / 2) * spread + 0.35, 0, 0.25);
        if (p.userData.cellMat) {
          p.userData.cellMat.emissiveIntensity = 0.15 + (Math.min(100, offset) / 100) * 0.45;
        }
        racksGroup.add(p);
        panels.push(p);
      }
    }
    setRacks(3, 70);

    function resize() {
      const p = canvas.parentElement;
      if (!p) return;
      renderer.setSize(Math.max(180, p.clientWidth), Math.max(120, p.clientHeight), false);
      camera.aspect = p.clientWidth / Math.max(1, p.clientHeight);
      camera.updateProjectionMatrix();
    }
    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);
    resize();

    const clock = new THREE.Clock();
    let raf = 0;
    function tick() {
      raf = requestAnimationFrame(tick);
      const t = clock.getElapsedTime();
      if (!prefersReducedMotion()) {
        controls.autoRotate = true;
        controls.autoRotateSpeed = 0.9;
        if (sideTree.userData.canopy) sideTree.userData.canopy.rotation.z = Math.sin(t * 1.5) * 0.03;
      }
      controls.update();
      renderer.render(scene, camera);
    }
    tick();

    return {
      update({ kw = 3, offset = 70 } = {}) {
        setRacks(Number(kw) || 3, Number(offset) || 70);
      },
      dispose() {
        cancelAnimationFrame(raf);
        ro.disconnect();
        controls.dispose();
        renderer.dispose();
      },
    };
  }

  /* ---------------- Zero-Dependency Pure-JS 3D Polygon Fallback ---------------- */
  /* Renders true 3D-projected, Z-sorted, directional-lit 3D trees & 3D solar panels */

  function createFallback3DScene(canvas, mode, callbacks) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return { update() {}, setPreset() {}, zoom() {}, dispose() {} };

    let yaw = mode === 'solar' ? -0.55 : -0.62;
    let pitch = 0.56;
    let zoomScale = mode === 'mini' ? 1.25 : 1.0;
    let targetYaw = yaw;
    let targetPitch = pitch;
    let targetZoom = zoomScale;

    let state = {
      treeCount: 12,
      solarRackCount: 4,
      cleanShare: 30,
      solarKw: 3,
      sunHour: 13,
      isBusiness: false,
      autoOrbit: !prefersReducedMotion(),
    };

    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    canvas.addEventListener('pointerdown', (e) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.setPointerCapture?.(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      targetYaw += dx * 0.008;
      targetPitch = Math.max(0.22, Math.min(1.18, targetPitch + dy * 0.006));
    });
    const endDrag = () => { dragging = false; };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    function project(x, y, z, w, h) {
      const cy = Math.cos(yaw), sy = Math.sin(yaw);
      const cp = Math.cos(pitch), sp = Math.sin(pitch);
      const rx = x * cy - z * sy;
      const rz = x * sy + z * cy;
      const ry = y * cp - rz * sp;
      const rz2 = y * sp + rz * cp;
      const dist = 19 / zoomScale;
      const persp = dist / Math.max(2.5, dist - rz2);
      const scale = Math.min(w, h) * 0.072 * persp;
      return {
        x: w * 0.5 + rx * scale,
        y: h * 0.56 - ry * scale,
        z: rz2,
        scale,
      };
    }

    function shadeHex(hex, factor) {
      const r = Math.min(255, Math.max(0, Math.round(((hex >> 16) & 255) * factor)));
      const g = Math.min(255, Math.max(0, Math.round(((hex >> 8) & 255) * factor)));
      const b = Math.min(255, Math.max(0, Math.round((hex & 255) * factor)));
      return `rgb(${r},${g},${b})`;
    }

    function pushPoly(list, pts, colorHex, lightDir, stroke = null) {
      if (pts.length < 3) return;
      const a = pts[0], b = pts[1], c = pts[2];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      const dot = Math.max(0, nx * lightDir[0] + ny * lightDir[1] + nz * lightDir[2]);
      const shade = 0.52 + dot * 0.56;
      list.push({ pts, fill: shadeHex(colorHex, shade), stroke });
    }

    function addBox(list, cx, cy, cz, sx, sy, sz, colorHex, lightDir, tiltX = 0) {
      const hx = sx / 2, hy = sy / 2, hz = sz / 2;
      const raw = [
        [-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz],
        [-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz],
      ].map(([x, y, z]) => {
        if (tiltX) {
          const ct = Math.cos(tiltX), st = Math.sin(tiltX);
          const ny = y * ct - z * st;
          const nz = y * st + z * ct;
          y = ny; z = nz;
        }
        return [x + cx, y + cy, z + cz];
      });
      const faces = [
        [0, 3, 2, 1], [4, 5, 6, 7],
        [0, 1, 5, 4], [2, 3, 7, 6],
        [1, 2, 6, 5], [0, 4, 7, 3],
      ];
      faces.forEach((f) => pushPoly(list, f.map((idx) => raw[idx]), colorHex, lightDir));
    }

    function addPrismCone(list, cx, baseY, cz, r, h, sides, colorHex, lightDir, sway = 0) {
      const tip = [cx + sway, baseY + h, cz];
      const ring = [];
      for (let i = 0; i < sides; i++) {
        const a = (i / sides) * Math.PI * 2;
        ring.push([cx + Math.cos(a) * r, baseY, cz + Math.sin(a) * r]);
      }
      for (let i = 0; i < sides; i++) {
        const next = (i + 1) % sides;
        pushPoly(list, [ring[i], ring[next], tip], colorHex, lightDir);
      }
    }

    function renderFrame(t) {
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(200, Math.round(rect.width));
      const h = Math.max(140, Math.round(rect.height));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      const dark = isDarkTheme();
      const m = computeSunMetrics(state.sunHour, state.cleanShare, state.solarKw);

      // Sky gradient
      const sky = ctx.createLinearGradient(0, 0, 0, h);
      if (m.isNight) {
        sky.addColorStop(0, '#091524');
        sky.addColorStop(1, '#122a23');
      } else if (m.elevation < 0.38) {
        sky.addColorStop(0, dark ? '#1f2538' : '#fbd4a8');
        sky.addColorStop(1, dark ? '#132920' : '#dcf2e4');
      } else {
        sky.addColorStop(0, dark ? '#0e2436' : '#b8e6ff');
        sky.addColorStop(1, dark ? '#132b21' : '#e4f7ec');
      }
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, h);

      if (!dragging && state.autoOrbit && !prefersReducedMotion()) {
        targetYaw += 0.0035;
      }
      yaw += (targetYaw - yaw) * 0.1;
      pitch += (targetPitch - pitch) * 0.1;
      zoomScale += (targetZoom - zoomScale) * 0.1;

      const sunDir = [Math.sin(m.azimuth) * 0.7, 0.75 + m.elevation * 0.3, 0.55];
      const dl = Math.hypot(...sunDir);
      const lightDir = sunDir.map((v) => v / dl);

      // Draw Sun
      const sunPt = project(Math.sin(m.azimuth) * 7, 3.2 + m.elevation * 4.5, -3.5, w, h);
      ctx.save();
      ctx.beginPath();
      ctx.arc(sunPt.x, sunPt.y, 18, 0, Math.PI * 2);
      ctx.fillStyle = m.isNight ? 'rgba(180,210,255,0.25)' : 'rgba(251,191,36,0.28)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(sunPt.x, sunPt.y, 10, 0, Math.PI * 2);
      ctx.fillStyle = m.isNight ? '#dbeafe' : '#ffd55a';
      ctx.fill();
      ctx.restore();

      const polys = [];
      const islandW = mode === 'mini' ? 7.2 : 12.6;
      const islandD = mode === 'mini' ? 5.6 : 9.6;

      // Ground earth + meadow
      addBox(polys, 0, -0.45, 0, islandW, 0.6, islandD, 0x6f533c, lightDir);
      addBox(polys, 0, -0.08, 0, islandW + 0.25, 0.16, islandD + 0.25, 0x56a86a, lightDir);

      const sway = prefersReducedMotion() ? 0 : Math.sin(t * 1.6) * 0.08;

      if (mode === 'mini') {
        // Focused 3D Solar Array + 1 companion 3D Tree
        addBox(polys, 0.4, 0.02, 0.2, 4.4, 0.08, 2.4, 0xd4e2da, lightDir);
        const count = state.solarKw >= 6 ? 4 : state.solarKw >= 3 ? 3 : 2;
        for (let i = 0; i < count; i++) {
          const px = (i - (count - 1) / 2) * 1.25 + 0.4;
          addBox(polys, px, 0.32, 0.2, 0.12, 0.6, 0.12, 0x94a3b8, lightDir);
          addBox(polys, px, 0.66, 0.2, 1.05, 0.06, 0.85, 0xdce7ef, lightDir, m.panelTilt);
          addBox(polys, px, 0.7, 0.2, 0.94, 0.04, 0.74, 0x164a84, lightDir, m.panelTilt);
        }
        // Companion 3D Tree
        addBox(polys, -2.3, 0.45, -0.5, 0.22, 0.9, 0.22, 0x6f4a2e, lightDir);
        addPrismCone(polys, -2.3, 0.78, -0.5, 0.85, 1.15, 7, 0x22804e, lightDir, sway);
        addPrismCone(polys, -2.3, 1.38, -0.5, 0.62, 1.0, 7, 0x2fa164, lightDir, sway * 1.3);
      } else {
        // Forest Knoll + Eco Building + Solar Farm
        const treeCoords = [
          [-3.2, -0.6, 1.1], [-4.4, 0.6, 0.95], [-2.0, -1.6, 1.0],
          [-4.2, -1.5, 0.9], [-2.1, 1.1, 0.92], [-3.6, 1.8, 0.85],
          [-5.2, 0.0, 1.0], [-1.5, -3.1, 0.95], [-4.0, -2.9, 1.0],
          [-5.1, 2.0, 0.82], [-2.5, 2.7, 0.86], [4.5, -2.9, 0.88],
        ];
        const tCount = Math.min(treeCoords.length, Math.max(4, state.treeCount));
        for (let i = 0; i < tCount; i++) {
          const [tx, tz, ts] = treeCoords[i];
          const tw = sway * (i % 2 === 0 ? 1 : -0.8);
          addBox(polys, tx, 0.42 * ts, tz, 0.2 * ts, 0.85 * ts, 0.2 * ts, 0x6d472b, lightDir);
          addPrismCone(polys, tx, 0.72 * ts, tz, 0.78 * ts, 1.05 * ts, 7, i % 2 ? 0x268b57 : 0x1c6b42, lightDir, tw);
          addPrismCone(polys, tx, 1.32 * ts, tz, 0.56 * ts, 0.88 * ts, 7, i % 2 ? 0x35a86b : 0x29945b, lightDir, tw * 1.3);
        }

        // Eco Building
        const bh = state.isBusiness ? 2.1 : 1.35;
        addBox(polys, -0.1, bh / 2, -1.6, 2.0, bh, 1.6, state.isBusiness ? 0xe5f0ec : 0xf4efe4, lightDir);
        addBox(polys, -0.1, bh + 0.08, -1.6, 2.2, 0.14, 1.8, 0x33473b, lightDir);
        // Rooftop solar panels
        addBox(polys, -0.55, bh + 0.34, -1.6, 0.82, 0.05, 0.65, 0x164a84, lightDir, m.panelTilt);
        addBox(polys, 0.35, bh + 0.34, -1.6, 0.82, 0.05, 0.65, 0x164a84, lightDir, m.panelTilt);

        // Solar Park Pad & Racks
        addBox(polys, 2.9, 0.03, 0.7, 4.8, 0.08, 4.0, 0xd4e2da, lightDir);
        const solarCoords = [
          [1.6, -0.2], [3.1, -0.2], [4.5, -0.2],
          [1.6, 1.6], [3.1, 1.6], [4.5, 1.6],
        ];
        const sCount = Math.min(solarCoords.length, Math.max(2, state.solarRackCount));
        for (let i = 0; i < sCount; i++) {
          const [sx, sz] = solarCoords[i];
          addBox(polys, sx, 0.32, sz, 0.12, 0.62, 0.12, 0x94a3b8, lightDir);
          addBox(polys, sx, 0.66, sz, 1.24, 0.06, 0.92, 0xdce7ef, lightDir, m.panelTilt);
          addBox(polys, sx, 0.7, sz, 1.12, 0.04, 0.8, 0x154a84, lightDir, m.panelTilt);
        }
      }

      // Project & Z-sort polygons
      const projected = polys.map((p) => {
        const screen = p.pts.map((pt) => project(pt[0], pt[1], pt[2], w, h));
        const avgZ = screen.reduce((s, v) => s + v.z, 0) / screen.length;
        return { screen, avgZ, fill: p.fill, stroke: p.stroke };
      });
      projected.sort((a, b) => a.avgZ - b.avgZ);

      for (const p of projected) {
        ctx.beginPath();
        p.screen.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
        ctx.closePath();
        ctx.fillStyle = p.fill;
        ctx.fill();
        ctx.strokeStyle = p.stroke || 'rgba(0,0,0,0.08)';
        ctx.lineWidth = 0.75;
        ctx.stroke();
      }

      // Animated energy pulse orbs in fallback
      if (mode !== 'mini' && !prefersReducedMotion()) {
        for (let i = 0; i < 4; i++) {
          const p = (t * 0.45 + i * 0.25) % 1;
          const ox = 2.8 + (-0.1 - 2.8) * p;
          const oy = 0.55 + Math.sin(p * Math.PI) * 0.45;
          const oz = 0.7 + (-1.4 - 0.7) * p;
          const pt = project(ox, oy, oz, w, h);
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
          ctx.fillStyle = '#38bdf8';
          ctx.fill();
        }
      }

      if (callbacks?.onUpdate) {
        callbacks.onUpdate({
          treeCount: state.treeCount,
          solarPanelsCount: state.solarRackCount + 2,
          liveOutputKw: m.liveOutputKw,
          sunLabel: formatHourLabel(m.hour),
          isNight: m.isNight,
        });
      }
    }

    let raf = 0;
    let disposed = false;
    const start = performance.now();
    function loop(now) {
      if (disposed) return;
      renderFrame((now - start) / 1000);
      raf = requestAnimationFrame(loop);
    }
    raf = requestAnimationFrame(loop);

    return {
      update(next) {
        Object.assign(state, next);
      },
      setPreset(name) {
        if (name === 'forest') { targetYaw = 0.35; targetPitch = 0.52; targetZoom = 1.25; }
        else if (name === 'solar') { targetYaw = -0.95; targetPitch = 0.48; targetZoom = 1.28; }
        else if (name === 'rooftop') { targetYaw = -0.35; targetPitch = 0.65; targetZoom = 1.35; }
        else { targetYaw = -0.62; targetPitch = 0.56; targetZoom = 1.0; }
      },
      zoom(delta) {
        targetZoom = Math.max(0.7, Math.min(1.65, targetZoom - delta * 0.08));
      },
      dispose() {
        disposed = true;
        cancelAnimationFrame(raf);
      },
    };
  }

  /* ---------------- Public API ---------------- */

  async function initWorldScene(canvas, callbacks = {}) {
    if (!canvas) return null;
    const bundle = await loadThree();
    if (bundle) {
      try {
        return createThreeWorldScene(bundle.THREE, bundle.OrbitControls, canvas, callbacks);
      } catch {
        canvas = replaceCanvasFresh(canvas);
      }
    }
    return createFallback3DScene(canvas, 'world', callbacks);
  }

  async function initWelcomeScene(canvas) {
    if (!canvas) return null;
    const bundle = await loadThree();
    if (bundle) {
      try {
        return createThreeWelcomeScene(bundle.THREE, bundle.OrbitControls, canvas);
      } catch {
        canvas = replaceCanvasFresh(canvas);
      }
    }
    return createFallback3DScene(canvas, 'welcome', {});
  }

  async function initSolarMiniScene(canvas) {
    if (!canvas) return null;
    const bundle = await loadThree();
    if (bundle) {
      try {
        return createThreeSolarMiniScene(bundle.THREE, bundle.OrbitControls, canvas);
      } catch {
        canvas = replaceCanvasFresh(canvas);
      }
    }
    return createFallback3DScene(canvas, 'mini', {});
  }

  window.Eco3D = {
    initCardTilt,
    initWorldScene,
    initWelcomeScene,
    initSolarMiniScene,
  };
})();
