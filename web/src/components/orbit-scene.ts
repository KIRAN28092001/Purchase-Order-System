// The Procurement Orbit: a Three.js scene behind the sign-in panel.
//
// A project building stands at the center of three tilted orbits. Purchase orders, a
// delivery truck, vendor packages, steel and pipe, an invoice and a payment travel around it,
// each speeding up on the near side of its orbit and easing off on the far side, the way a
// body in a real elliptical orbit does. Everything is built from simple shapes here, so there
// are no model files to download.
//
// Loaded only on the sign-in screen, in its own chunk. The caller gets a function that stops
// the loop and frees every GPU resource.
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

type Opts = { still: boolean; light: boolean };

const C = {
  ink: 0x070d18, paper: 0xe9eef7, graphite: 0x26324a, steel: 0x8d9ab0, brass: 0xc9a462,
  signal: 0x5b9bff, glass: 0x1e3a66, concrete: 0x3a465c,
};

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  draw(c.getContext("2d")!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

// A printed document: header bar, ruled lines and a total box.
function docTexture(kind: "po" | "invoice") {
  return canvasTexture(256, 340, (g) => {
    g.fillStyle = "#eef2f8"; g.fillRect(0, 0, 256, 340);
    g.fillStyle = kind === "po" ? "#1d5fe0" : "#0d1524"; g.fillRect(0, 0, 256, 46);
    g.fillStyle = "#c9a462"; g.fillRect(18, 58, 70, 5);
    g.font = "bold 22px sans-serif"; g.fillStyle = "#fff"; g.fillText(kind === "po" ? "PURCHASE ORDER" : "INVOICE", 18, 31);
    g.fillStyle = "#b8c3d4";
    for (let i = 0; i < 9; i++) { g.fillRect(18, 86 + i * 22, 150 - (i % 3) * 30, 6); g.fillRect(200, 86 + i * 22, 38, 6); }
    g.strokeStyle = "#0d1524"; g.lineWidth = 3; g.strokeRect(140, 290, 98, 32);
    g.fillStyle = "#0d1524"; g.fillRect(152, 302, 74, 8);
  });
}

function windowsTexture() {
  return canvasTexture(128, 256, (g) => {
    g.fillStyle = "#0e1a2e"; g.fillRect(0, 0, 128, 256);
    for (let y = 6; y < 256; y += 16) for (let x = 6; x < 128; x += 20) {
      const lit = Math.random();
      g.fillStyle = lit > 0.86 ? "#f3d9a4" : lit > 0.6 ? "#2f5ea8" : "#152742";
      g.fillRect(x, y, 13, 9);
    }
  });
}

function gridTexture() {
  const t = canvasTexture(512, 512, (g) => {
    g.fillStyle = "#070d18"; g.fillRect(0, 0, 512, 512);
    g.strokeStyle = "rgba(120,160,230,0.10)"; g.lineWidth = 1;
    for (let i = 0; i <= 512; i += 32) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 512); g.stroke(); g.beginPath(); g.moveTo(0, i); g.lineTo(512, i); g.stroke(); }
    g.strokeStyle = "rgba(120,160,230,0.24)"; g.lineWidth = 1.5;
    for (let i = 0; i <= 512; i += 256) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 512); g.stroke(); g.beginPath(); g.moveTo(0, i); g.lineTo(512, i); g.stroke(); }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(10, 10);
  return t;
}

export function mountOrbit(canvas: HTMLCanvasElement, opts: Opts): () => void {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, opts.light ? 1.25 : 1.75));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.2;
  renderer.shadowMap.enabled = !opts.light;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(C.ink);
  scene.fog = new THREE.FogExp2(C.ink, 0.045);

  // A soft studio environment, so metal and glass pick up real reflections.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  scene.environment = envTex;
  scene.environmentIntensity = 0.32;

  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 120);
  const disposables: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(x: T) => { disposables.push(x); return x; };

  // Light: a cool key from above right, a warm low fill, blue rim light from behind.
  scene.add(new THREE.HemisphereLight(0x8fb0e8, 0x05080f, 0.55));
  const key = new THREE.DirectionalLight(0xdfe8ff, 2.1);
  key.position.set(7, 11, 6);
  key.castShadow = !opts.light;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = key.shadow.camera.bottom = -9;
  key.shadow.camera.right = key.shadow.camera.top = 9;
  key.shadow.bias = -0.0004;
  scene.add(key);
  const warm = new THREE.PointLight(0xffc98a, 18, 30, 2);
  warm.position.set(-6, 2.5, 5);
  scene.add(warm);
  const rim = new THREE.PointLight(C.signal, 60, 40, 2);
  rim.position.set(-2, 6, -9);
  scene.add(rim);

  // Ground: a blueprint grid fading into fog.
  const gTex = keep(gridTexture());
  const ground = new THREE.Mesh(keep(new THREE.PlaneGeometry(80, 80)), keep(new THREE.MeshStandardMaterial({ map: gTex, roughness: 0.95, metalness: 0 })));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -1.6;
  ground.receiveShadow = true;
  scene.add(ground);

  const mat = {
    paper: keep(new THREE.MeshStandardMaterial({ color: C.paper, roughness: 0.75 })),
    graphite: keep(new THREE.MeshStandardMaterial({ color: C.graphite, roughness: 0.4, metalness: 0.55 })),
    steel: keep(new THREE.MeshStandardMaterial({ color: C.steel, roughness: 0.28, metalness: 0.92 })),
    brass: keep(new THREE.MeshStandardMaterial({ color: C.brass, roughness: 0.32, metalness: 0.95 })),
    concrete: keep(new THREE.MeshStandardMaterial({ color: C.concrete, roughness: 0.9 })),
    signal: keep(new THREE.MeshStandardMaterial({ color: C.signal, emissive: C.signal, emissiveIntensity: 1.6, roughness: 0.4 })),
    tire: keep(new THREE.MeshStandardMaterial({ color: 0x0b0f17, roughness: 0.8 })),
    cab: keep(new THREE.MeshStandardMaterial({ color: 0xdfe6f1, roughness: 0.35, metalness: 0.3 })),
    cardboard: keep(new THREE.MeshStandardMaterial({ color: 0xb99366, roughness: 0.85 })),
    tape: keep(new THREE.MeshStandardMaterial({ color: 0x2a5bc4, roughness: 0.5 })),
    windows: keep(new THREE.MeshStandardMaterial({ map: keep(windowsTexture()), roughness: 0.25, metalness: 0.6, emissive: 0xffffff, emissiveIntensity: 0.15, emissiveMap: null })),
  };
  (mat.windows as THREE.MeshStandardMaterial).emissiveMap = mat.windows.map;

  const box = (w: number, h: number, d: number) => keep(new THREE.BoxGeometry(w, h, d));
  const mesh = (g: THREE.BufferGeometry, m: THREE.Material) => {
    const x = new THREE.Mesh(g, m);
    x.castShadow = !opts.light; x.receiveShadow = !opts.light;
    return x;
  };

  // The project: an aquatic center. A glazed hall under a curved metal roof, a lit lap
  // pool on the deck in front, and a crane still over the build.
  const project = new THREE.Group();
  const podium = mesh(box(4.6, 0.32, 3.4), mat.concrete); podium.position.y = -1.44; project.add(podium);
  const deck = mesh(box(4.4, 0.04, 1.5), keep(new THREE.MeshStandardMaterial({ color: 0x5a6578, roughness: 0.7 }))); deck.position.set(0, -1.26, 0.85); project.add(deck);
  const laneTex = keep(canvasTexture(256, 64, (g) => {
    g.fillStyle = "#1f74d6"; g.fillRect(0, 0, 256, 64);
    g.fillStyle = "rgba(255,255,255,.55)"; for (let y = 8; y < 64; y += 12) g.fillRect(6, y, 244, 1.5);
    g.fillStyle = "#0b3f8a"; g.fillRect(0, 0, 256, 3); g.fillRect(0, 61, 256, 3);
  }));
  const pool = mesh(box(3.0, 0.05, 0.9), keep(new THREE.MeshStandardMaterial({ map: laneTex, emissive: 0x0a4fae, emissiveIntensity: 0.85, roughness: 0.08, metalness: 0.25 })));
  pool.position.set(-0.1, -1.22, 0.85); project.add(pool);
  const coping = mesh(box(3.12, 0.03, 1.02), mat.paper); coping.position.set(-0.1, -1.235, 0.85); project.add(coping);
  // The hall: glass on the long faces, solid ends.
  const hall = mesh(box(4.0, 1.25, 1.7), [mat.graphite, mat.graphite, mat.graphite, mat.graphite, mat.windows, mat.windows] as unknown as THREE.Material);
  hall.position.set(0, -0.66, -0.55); project.add(hall);
  for (let i = 0; i < 9; i++) { const fin = mesh(box(0.04, 1.27, 0.06), mat.steel); fin.position.set(-1.9 + i * 0.475, -0.66, 0.31); project.add(fin); }
  // The roof: a shallow barrel vault with a brass edge.
  const vault = keep(new THREE.CylinderGeometry(1.25, 1.25, 4.2, 40, 1, true, Math.PI * 0.18, Math.PI * 0.64));
  const roof = mesh(vault, keep(new THREE.MeshStandardMaterial({ color: 0x9aa6b8, roughness: 0.3, metalness: 0.9, side: THREE.DoubleSide })));
  roof.rotation.set(0, 0, Math.PI / 2);
  roof.position.set(0, -0.72, -0.55); project.add(roof);
  const edge = mesh(box(4.24, 0.035, 0.035), mat.brass); edge.position.set(0, -0.05, 0.5); project.add(edge);
  // A lower wing for plant and changing rooms.
  const wing = mesh(box(1.3, 0.7, 1.2), mat.graphite); wing.position.set(2.55, -0.93, -0.75); project.add(wing);
  const wingGlass = mesh(box(1.31, 0.18, 1.21), mat.windows); wingGlass.position.set(2.55, -0.75, -0.75); project.add(wingGlass);
  // The crane.
  const mast = mesh(box(0.07, 4.0, 0.07), mat.steel); mast.position.set(-2.6, 0.5, -1.4); project.add(mast);
  const jib = mesh(box(3.6, 0.05, 0.05), mat.steel); jib.position.set(-1.6, 2.5, -1.4); project.add(jib);
  const counter = mesh(box(0.35, 0.22, 0.2), mat.concrete); counter.position.set(-3.25, 2.42, -1.4); project.add(counter);
  const hook = mesh(box(0.012, 1.6, 0.012), mat.steel); hook.position.set(0.0, 1.7, -1.4); project.add(hook);
  const load = mesh(box(0.5, 0.08, 0.14), mat.brass); load.position.set(0.0, 0.88, -1.4); project.add(load);
  const beacon = mesh(keep(new THREE.SphereGeometry(0.045, 12, 12)), mat.signal); beacon.position.set(-2.6, 2.58, -1.4); project.add(beacon);
  scene.add(project);

  // The things that travel.
  function documentSheet(kind: "po" | "invoice") {
    const g = new THREE.Group();
    const face = keep(new THREE.MeshStandardMaterial({ map: keep(docTexture(kind)), roughness: 0.7 }));
    const sheet = mesh(box(0.62, 0.82, 0.012), [mat.paper, mat.paper, mat.paper, mat.paper, face, mat.paper] as unknown as THREE.Material);
    g.add(sheet);
    const clip = mesh(box(0.18, 0.05, 0.03), mat.brass); clip.position.set(0, 0.41, 0.01); g.add(clip);
    return g;
  }
  function truck() {
    const g = new THREE.Group();
    const bed = mesh(box(0.95, 0.42, 0.42), mat.graphite); bed.position.set(-0.12, 0.26, 0); g.add(bed);
    const stripe = mesh(box(0.96, 0.05, 0.43), mat.brass); stripe.position.set(-0.12, 0.1, 0); g.add(stripe);
    const cab = mesh(box(0.34, 0.34, 0.4), mat.cab); cab.position.set(0.5, 0.2, 0); g.add(cab);
    const glass = mesh(box(0.02, 0.14, 0.32), mat.windows); glass.position.set(0.675, 0.28, 0); g.add(glass);
    const wheel = keep(new THREE.CylinderGeometry(0.09, 0.09, 0.06, 18));
    for (const [x, z] of [[-0.42, 0.2], [-0.42, -0.2], [0.05, 0.2], [0.05, -0.2], [0.5, 0.2], [0.5, -0.2]]) {
      const w = mesh(wheel, mat.tire); w.rotation.x = Math.PI / 2; w.position.set(x, 0.02, z); g.add(w);
    }
    return g;
  }
  function crate() {
    const g = new THREE.Group();
    g.add(mesh(box(0.42, 0.34, 0.42), mat.cardboard));
    const t1 = mesh(box(0.43, 0.345, 0.08), mat.tape); g.add(t1);
    return g;
  }
  function beam() {
    const s = new THREE.Shape();
    s.moveTo(-0.16, -0.16); s.lineTo(0.16, -0.16); s.lineTo(0.16, -0.12); s.lineTo(0.03, -0.12); s.lineTo(0.03, 0.12);
    s.lineTo(0.16, 0.12); s.lineTo(0.16, 0.16); s.lineTo(-0.16, 0.16); s.lineTo(-0.16, 0.12); s.lineTo(-0.03, 0.12);
    s.lineTo(-0.03, -0.12); s.lineTo(-0.16, -0.12); s.closePath();
    const geo = keep(new THREE.ExtrudeGeometry(s, { depth: 1.3, bevelEnabled: false }));
    geo.center();
    const g = new THREE.Group(); g.add(mesh(geo, mat.steel));
    return g;
  }
  function pipes() {
    const g = new THREE.Group();
    const geo = keep(new THREE.CylinderGeometry(0.06, 0.06, 1.1, 16));
    for (const [y, z] of [[0, 0], [0.12, 0.07], [0, 0.14], [0.12, -0.07], [0, -0.14]]) {
      const p = mesh(geo, mat.paper); p.rotation.z = Math.PI / 2; p.position.set(0, y, z); g.add(p);
    }
    const band = mesh(keep(new THREE.TorusGeometry(0.21, 0.015, 8, 24)), mat.tape); band.rotation.y = Math.PI / 2; g.add(band);
    return g;
  }
  function payment() {
    const g = new THREE.Group();
    const coin = keep(new THREE.CylinderGeometry(0.17, 0.17, 0.035, 32));
    for (let i = 0; i < 6; i++) { const c = mesh(coin, mat.brass); c.position.y = i * 0.038; c.position.x = (i % 2) * 0.01; g.add(c); }
    const card = mesh(box(0.5, 0.012, 0.32), mat.graphite); card.position.set(0.32, 0.02, 0.12); card.rotation.y = 0.5; g.add(card);
    const chip = mesh(box(0.08, 0.014, 0.06), mat.brass); chip.position.set(0.24, 0.03, 0.14); chip.rotation.y = 0.5; g.add(chip);
    return g;
  }

  // Orbits: [semi-major, semi-minor, tilt, eccentric speed, base speed, height]
  type Orbit = { a: number; b: number; tilt: THREE.Euler; e: number; speed: number; y: number };
  const orbits: Orbit[] = [
    { a: 4.2, b: 2.9, tilt: new THREE.Euler(0.08, 0, 0.05), e: 0.35, speed: 0.16, y: -0.4 },
    { a: 5.6, b: 3.6, tilt: new THREE.Euler(-0.05, 0.4, -0.12), e: 0.45, speed: 0.11, y: 0.4 },
    { a: 7.1, b: 4.4, tilt: new THREE.Euler(0.1, -0.3, 0.09), e: 0.3, speed: 0.075, y: 1.2 },
  ];
  // Trails: the paths themselves, drawn as fine lines.
  for (const [i, o] of orbits.entries()) {
    const pts: THREE.Vector3[] = [];
    for (let k = 0; k <= 160; k++) { const t = (k / 160) * Math.PI * 2; pts.push(new THREE.Vector3(Math.cos(t) * o.a, o.y, Math.sin(t) * o.b).applyEuler(o.tilt)); }
    const geo = keep(new THREE.BufferGeometry().setFromPoints(pts));
    const lineMat = keep(i === 1
      ? new THREE.LineDashedMaterial({ color: C.brass, dashSize: 0.12, gapSize: 0.22, transparent: true, opacity: 0.45 })
      : new THREE.LineBasicMaterial({ color: 0x7ea6e8, transparent: true, opacity: 0.22 }));
    const line = new THREE.Line(geo, lineMat);
    if (i === 1) line.computeLineDistances();
    scene.add(line);
  }

  type Body = { obj: THREE.Object3D; orbit: Orbit; theta: number; spin: number; bob: number; scale: number };
  const bodies: Body[] = [];
  const add = (obj: THREE.Object3D, orbit: number, theta: number, scale = 1, spin = 0.3) => {
    obj.scale.setScalar(scale * 1.35); scene.add(obj);
    bodies.push({ obj, orbit: orbits[orbit], theta, spin, bob: Math.random() * 10, scale });
  };
  add(documentSheet("po"), 0, 0.2, 1.05, 0.5);
  add(crate(), 0, 2.4, 1.1, 0.25);
  add(payment(), 0, 4.3, 1.05, 0.35);
  add(truck(), 1, 1.0, 1.25, 0);
  add(documentSheet("invoice"), 1, 3.3, 1.05, 0.45);
  add(crate(), 1, 5.1, 0.9, 0.3);
  add(beam(), 2, 0.6, 1.0, 0.18);
  add(documentSheet("po"), 2, 2.5, 0.95, 0.4);
  add(pipes(), 2, 4.2, 1.0, 0.2);
  if (!opts.light) add(crate(), 2, 5.6, 0.85, 0.3);

  // Background structures: frames of buildings in the distance, drawn as edges only.
  const skyline = new THREE.Group();
  const edgeMat = keep(new THREE.LineBasicMaterial({ color: 0x5b7fb8, transparent: true, opacity: 0.18 }));
  for (let i = 0; i < 9; i++) {
    const h = 3 + ((i * 37) % 7);
    const g = box(1.4 + (i % 3) * 0.5, h, 1.4);
    const e = new THREE.LineSegments(keep(new THREE.EdgesGeometry(g)), edgeMat);
    e.position.set(-16 + i * 4.2, h / 2 - 1.6, -14 - (i % 3) * 3);
    skyline.add(e);
  }
  scene.add(skyline);

  // Dust in the light.
  const N = opts.light ? 160 : 420;
  const dustPos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) { dustPos[i * 3] = (Math.random() - 0.5) * 26; dustPos[i * 3 + 1] = Math.random() * 9 - 1.5; dustPos[i * 3 + 2] = (Math.random() - 0.5) * 20; }
  const dustGeo = keep(new THREE.BufferGeometry());
  dustGeo.setAttribute("position", new THREE.BufferAttribute(dustPos, 3));
  const dust = new THREE.Points(dustGeo, keep(new THREE.PointsMaterial({ color: 0x9fc0ff, size: 0.035, transparent: true, opacity: 0.55, depthWrite: false })));
  scene.add(dust);

  // Composition: the orbit sits left of center so the panel on the right stays clear.
  const focus = new THREE.Vector3(2.4, -1.5, 0);
  const rest = new THREE.Vector3(-0.6, 4.4, 17.5);
  const intro = new THREE.Vector3(-4, 8.5, 12.5);
  const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  const onPointer = (e: PointerEvent) => { pointer.tx = e.clientX / window.innerWidth - 0.5; pointer.ty = e.clientY / window.innerHeight - 0.5; };
  window.addEventListener("pointermove", onPointer, { passive: true });

  const resize = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // Narrow screens: pull back and center the orbit.
    const narrow = w / h < 1.1;
    focus.x = narrow ? 0 : 2.4;
    camera.fov = narrow ? 46 : 34;
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(() => { resize(); if (opts.still) renderer.render(scene, camera); });
  ro.observe(canvas);
  resize();

  const tmp = new THREE.Vector3();
  const step = (dt: number, elapsed: number) => {
    for (const b of bodies) {
      const o = b.orbit;
      // Faster on the near side, slower on the far side (Kepler's second law, roughly).
      const v = o.speed * Math.pow(1 + o.e * Math.sin(b.theta), 2);
      b.theta = (b.theta + v * dt) % (Math.PI * 2);
      tmp.set(Math.cos(b.theta) * o.a, o.y + Math.sin(elapsed * 0.6 + b.bob) * 0.08, Math.sin(b.theta) * o.b).applyEuler(o.tilt);
      b.obj.position.copy(tmp);
      // Face the direction of travel, with a gentle turn of its own.
      b.obj.rotation.y = -b.theta + Math.PI / 2 + Math.sin(elapsed * b.spin + b.bob) * 0.35;
      b.obj.rotation.x = Math.sin(elapsed * b.spin * 0.7 + b.bob) * 0.12;
    }
    project.rotation.y = Math.sin(elapsed * 0.05) * 0.1 - 0.5;
    beacon.visible = Math.sin(elapsed * 3.2) > -0.2;
    dust.rotation.y = elapsed * 0.01;
    // Camera: eases from the opening position to rest over a few seconds, then drifts with the pointer.
    const k = Math.min(1, elapsed / 3.2);
    const ease = 1 - Math.pow(1 - k, 3);
    pointer.x += (pointer.tx - pointer.x) * Math.min(1, dt * 2.5);
    pointer.y += (pointer.ty - pointer.y) * Math.min(1, dt * 2.5);
    camera.position.lerpVectors(intro, rest, ease);
    camera.position.x += pointer.x * 1.2 + Math.sin(elapsed * 0.07) * 0.4;
    camera.position.y += -pointer.y * 0.6;
    camera.lookAt(focus);
  };

  let raf = 0;
  let last = performance.now();
  let elapsed = opts.still ? 4 : 0;
  let disposed = false;
  let stopped = opts.still;
  // Adaptive quality. If the device can't hold about 30 frames a second, drop the shadows
  // and the pixel ratio; if it still can't, settle on a single still frame so the sign-in
  // form never competes with the scene for the main thread.
  // Judged over each second of wall time, so a very slow device steps down within seconds.
  let level = 0, slowSum = 0, slowN = 0, frames = 0;
  const adapt = (ms: number) => {
    if (++frames < 4) return; // the first frames include shader warm-up
    slowSum += ms; slowN++;
    if (slowSum < 1000 && slowN < 60) return;
    const avg = slowSum / slowN; slowSum = 0; slowN = 0;
    if (avg <= 34) return;
    if (level === 0) {
      level = 1; renderer.shadowMap.enabled = false; renderer.setPixelRatio(1); resize();
      scene.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined; for (const x of [m].flat()) if (x) x.needsUpdate = true; });
    } else { stopped = true; cancelAnimationFrame(raf); }
  };
  const frame = (now: number) => {
    const ms = now - last;
    const dt = Math.min(0.05, ms / 1000);
    last = now;
    elapsed += dt;
    step(dt, elapsed);
    renderer.render(scene, camera);
    adapt(ms);
    if (!stopped) raf = requestAnimationFrame(frame);
  };
  const onVisibility = () => {
    cancelAnimationFrame(raf);
    if (!document.hidden && !stopped) { last = performance.now(); raf = requestAnimationFrame(frame); }
  };
  const start = () => {
    if (disposed) return;
    canvas.classList.add("on");
    if (opts.still) {
      // Reduced motion: one composed frame, no movement.
      step(0, elapsed);
      renderer.render(scene, camera);
    } else {
      last = performance.now();
      raf = requestAnimationFrame(frame);
      document.addEventListener("visibilitychange", onVisibility);
    }
  };
  // Compile the shaders before the first frame. Where the browser can compile in parallel,
  // this keeps the work off the main thread instead of stalling the first render.
  const compiling = (renderer as unknown as { compileAsync?: (s: THREE.Object3D, c: THREE.Camera) => Promise<unknown> }).compileAsync;
  if (compiling) compiling.call(renderer, scene, camera).then(start, start); else start();

  return () => {
    disposed = true;
    cancelAnimationFrame(raf);
    ro.disconnect();
    window.removeEventListener("pointermove", onPointer);
    document.removeEventListener("visibilitychange", onVisibility);
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
    });
    for (const d of disposables) d.dispose();
    envTex.dispose();
    renderer.dispose();
  };
}
