// Splash Studio app: the 3D view, touch handling, panels, lessons and saving.
import * as THREE from '../lib/three.module.js';
import { OrbitControls } from '../lib/OrbitControls.js';
import Module from '../lib/manifold.js';
import wasmB64 from '../lib/manifold-wasm.js';
import { createCore, SHAPES, SHAPE_BY_KIND, shapeName, COLORS, PRINTERS, DEFAULT_SETTINGS } from './core.js';
import { LESSONS, IDEAS, SETUPS } from './content.js';

const $ = id => document.getElementById(id);
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
};
const store = {
  get(k, d) { try { const v = localStorage.getItem('splash.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('splash.' + k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem('splash.' + k); } catch (e) {} },
};
const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const clone = o => JSON.parse(JSON.stringify(o));
let counter = 0;
const nid = () => 'p' + Date.now().toString(36) + (++counter).toString(36);

// ---------- state
let C = null;
let settings = { ...DEFAULT_SETTINGS, ...store.get('settings', {}) };
let doc = null;      // { id, name, steps, redo }
let parts = [];
let sel = new Set();
let many = false;
let lastCheck = null;
let checking = false;
let tab = 'learn';
let lesson = null;   // { id, step, events:Set, lastAct, hintShown, done }
let stepSize = 1;
let downloads = null, tts = null;

// ---------- boot
boot().catch(fatal);

async function boot() {
  const bin = atob(wasmB64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const M = await Module({ wasmBinary: bytes });
  M.setup();
  C = createCore(THREE, M);

  setupScene();
  setupPointer();
  buildShapeDrawer();
  wireStatic();

  // capabilities light up later; the page works without them
  if (window.claude && typeof window.claude.use === 'function') {
    window.claude.use('downloads').then(d => { downloads = d; }).catch(() => {});
    window.claude.use('tts').then(t => { tts = t; }).catch(() => {});
  }

  const cur = store.get('current', null);
  const saved = cur && store.get('d.' + cur, null);
  if (saved) openDoc(cur, saved);
  else newDoc();

  $('loading').remove();
  if (!store.get('setupDone', false)) showPrinterSetup(true);
  setInterval(lessonTick, 1000);
}

function fatal(err) {
  console.error(err);
  const m = $('loadMsg');
  if (m) {
    m.textContent = 'Something went wrong while starting: ' + (err && err.message ? err.message : err);
    m.after(h('button', { class: 'btn main', type: 'button', onclick: () => location.reload() }, 'Try again'));
  }
}

// ---------- the 3D scene
let renderer, scene, camera, controls, plateGroup, highlightGroup, selBox;
const meshes = new Map(); // id -> { mesh, key }
const geoCache = new Map(); // geoKey -> BufferGeometry
let renderQueued = false;

function setupScene() {
  const view = $('view');
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  view.append(renderer.domElement);
  scene = new THREE.Scene();
  scene.background = new THREE.Color('#e8f6fb');
  camera = new THREE.PerspectiveCamera(40, 1, 1, 6000);
  camera.up.set(0, 0, 1);
  scene.add(new THREE.HemisphereLight('#ffffff', '#a9cfdc', 1.9));
  const sun = new THREE.DirectionalLight('#ffffff', 1.7);
  sun.position.set(-160, -260, 420);
  scene.add(sun);
  const fill = new THREE.DirectionalLight('#dff4ff', 0.6);
  fill.position.set(240, 180, 120);
  scene.add(fill);
  plateGroup = new THREE.Group();
  scene.add(plateGroup);
  highlightGroup = new THREE.Group();
  scene.add(highlightGroup);
  selBox = new THREE.Box3Helper(new THREE.Box3(), new THREE.Color('#ffb000'));
  selBox.visible = false;
  scene.add(selBox);
  buildPlate();
  new ResizeObserver(resize).observe(view);
  resize();
}

function resize() {
  const v = $('view');
  const w = Math.max(1, v.clientWidth), ht = Math.max(1, v.clientHeight);
  renderer.setSize(w, ht, false);
  camera.aspect = w / ht;
  camera.updateProjectionMatrix();
  requestRender();
}

function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; renderer.render(scene, camera); });
}

function buildPlate() {
  for (const c of [...plateGroup.children]) { plateGroup.remove(c); c.geometry?.dispose(); c.material?.dispose(); }
  const [bx, by, bz] = settings.bed;
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(bx, by), new THREE.MeshStandardMaterial({ color: '#d6eef7', roughness: 0.9 }));
  plate.position.z = -0.15;
  plateGroup.add(plate);
  const pts = [];
  for (let x = -bx / 2; x <= bx / 2 + 0.01; x += 10) pts.push(x, -by / 2, 0, x, by / 2, 0);
  for (let y = -by / 2; y <= by / 2 + 0.01; y += 10) pts.push(-bx / 2, y, 0, bx / 2, y, 0);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  plateGroup.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: '#a8d3e3' })));
  const vol = new THREE.Box3Helper(new THREE.Box3(new THREE.Vector3(-bx / 2, -by / 2, 0), new THREE.Vector3(bx / 2, by / 2, bz)), new THREE.Color('#9cc8d8'));
  vol.material.transparent = true; vol.material.opacity = 0.5;
  plateGroup.add(vol);
  const front = new THREE.Mesh(new THREE.PlaneGeometry(bx, 6), new THREE.MeshBasicMaterial({ color: '#18a7b5' }));
  front.position.set(0, -by / 2 - 3, -0.1);
  plateGroup.add(front);
  requestRender();
}

function homeView() {
  const b = Math.max(...settings.bed);
  camera.position.set(0, -b * 1.15, b * 0.85);
  controls.target.set(0, 0, 12);
  quietCam = true; controls.update(); quietCam = false;
  camMoved();
  requestRender();
}

function geometryFor(p) {
  const key = C.geoKey(p);
  let g = geoCache.get(key);
  if (!g) {
    g = C.toGeometry(C.localGeo(p));
    geoCache.set(key, g);
  }
  return { g, key };
}

const holeMat = () => new THREE.MeshStandardMaterial({ color: '#7e8fa0', transparent: true, opacity: 0.38, depthWrite: false, roughness: 0.6 });
function solidMat(color) { return new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.02 }); }

function syncScene() {
  const seen = new Set();
  for (const p of parts) {
    seen.add(p.id);
    let m = meshes.get(p.id);
    let built;
    try { built = geometryFor(p); } catch (e) { console.warn('shape failed', e); continue; }
    if (!m) {
      const mesh = new THREE.Mesh(built.g, p.hole ? holeMat() : solidMat(p.color));
      mesh.matrixAutoUpdate = false;
      mesh.userData.id = p.id;
      scene.add(mesh);
      m = { mesh, key: built.key, hole: p.hole };
      meshes.set(p.id, m);
    }
    if (m.key !== built.key) { m.mesh.geometry = built.g; m.key = built.key; }
    if (m.hole !== !!p.hole) { m.mesh.material.dispose(); m.mesh.material = p.hole ? holeMat() : solidMat(p.color); m.hole = !!p.hole; }
    if (!p.hole) m.mesh.material.color.set(p.color || COLORS[0]);
    m.mesh.renderOrder = p.hole ? 2 : 0;
    C.matrixOf(p, m.mesh.matrix);
    m.mesh.matrixWorldNeedsUpdate = true;
  }
  for (const [id, m] of meshes) if (!seen.has(id)) { scene.remove(m.mesh); m.mesh.material.dispose(); meshes.delete(id); }
  // drop cached geometry nobody uses any more
  if (geoCache.size > 60) {
    const used = new Set([...meshes.values()].map(m => m.key));
    for (const [k, g] of geoCache) if (!used.has(k)) { g.dispose(); geoCache.delete(k); }
  }
  showSelection();
}

function showSelection() {
  for (const [id, m] of meshes) {
    const on = sel.has(id);
    if (m.mesh.material.emissive) { m.mesh.material.emissive.set(on ? '#ffcc33' : '#000000'); m.mesh.material.emissiveIntensity = on ? 0.28 : 0; }
  }
  const box = new THREE.Box3();
  for (const id of sel) { const m = meshes.get(id); if (m) { m.mesh.updateMatrixWorld(true); box.expandByObject(m.mesh); } }
  selBox.visible = !box.isEmpty();
  if (selBox.visible) selBox.box.copy(box);
  requestRender();
}

// ---------- highlights for the print check
function clearHighlights() {
  for (const c of [...highlightGroup.children]) { highlightGroup.remove(c); c.geometry?.dispose(); c.material?.dispose(); }
  requestRender();
}
function showRegion(check) {
  clearHighlights();
  const col = check.level === 'red' ? '#e5484d' : '#f2b705';
  const r = check.region || {};
  for (const b of r.boxes || []) {
    const sx = Math.max(1, b.max[0] - b.min[0]), sy = Math.max(1, b.max[1] - b.min[1]), sz = Math.max(1, b.max[2] - b.min[2]);
    const m = new THREE.Mesh(new THREE.BoxGeometry(sx + 2, sy + 2, sz + 2), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.25, depthWrite: false }));
    m.position.set((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
    highlightGroup.add(m);
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry), new THREE.LineBasicMaterial({ color: col }));
    e.position.copy(m.position);
    highlightGroup.add(e);
  }
  if (r.tris && r.tris.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(r.tris, 3));
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthTest: false, polygonOffset: true, polygonOffsetFactor: -2 }));
    m.renderOrder = 5;
    highlightGroup.add(m);
  }
  if (r.point) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(3, 16, 12), new THREE.MeshBasicMaterial({ color: col, depthTest: false }));
    m.position.set(...r.point);
    m.renderOrder = 6;
    highlightGroup.add(m);
  }
  requestRender();
}

// ---------- touch and mouse on the 3D view
const raycaster = new THREE.Raycaster();
let drag = null;       // a part being moved
let tapInfo = null;    // to tell a tap from a spin
const activePtrs = new Set();
let lastDist = 0, lastDir = new THREE.Vector3();
let quietCam = false; // the app moving the camera is not the child spinning it

function hitsAt(e) {
  const r = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const list = [...meshes.values()].map(m => m.mesh);
  for (const m of list) m.updateMatrixWorld(true);
  const hits = raycaster.intersectObjects(list, false);
  const out = [];
  for (const hit of hits) if (!out.find(o => o.id === hit.object.userData.id)) out.push({ id: hit.object.userData.id, point: hit.point });
  return out;
}

function setupPointer() {
  const el = renderer.domElement;
  el.addEventListener('contextmenu', e => e.preventDefault());
  // registered before the orbit controls, so a press on a shape never spins the view
  el.addEventListener('pointerdown', e => {
    activePtrs.add(e.pointerId);
    if (drag) { e.stopImmediatePropagation(); e.preventDefault(); return; }
    if (activePtrs.size > 1) { if (tapInfo) tapInfo.moved = true; return; }
    tapInfo = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const hits = hitsAt(e);
    if (!hits.length) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch (err) {}
    const target = hits.find(x => sel.has(x.id)) || hits[0];
    drag = { pid: e.pointerId, hits, target: target.id, z: target.point.z, start: null, x: e.clientX, y: e.clientY, moving: false, orig: new Map(), delta: [0, 0] };
    noteActivity();
  });
  el.addEventListener('pointermove', e => {
    if (tapInfo && e.pointerId === tapInfo.id && Math.hypot(e.clientX - tapInfo.x, e.clientY - tapInfo.y) > 6) tapInfo.moved = true;
    if (!drag || e.pointerId !== drag.pid) return;
    e.preventDefault();
    if (!drag.moving) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 7) return;
      drag.moving = true;
      if (!sel.has(drag.target)) { if (!many) sel.clear(); sel.add(drag.target); refreshAfterSelect(); }
      for (const id of sel) { const p = partById(id); if (p) drag.orig.set(id, p.pos.slice()); }
      drag.start = planePoint(drag.x, drag.y, drag.z);
    }
    const now = planePoint(e.clientX, e.clientY, drag.z);
    if (!now || !drag.start) return;
    let dx = now.x - drag.start.x, dy = now.y - drag.start.y;
    const L = Math.hypot(dx, dy);
    if (L > 600) { dx *= 600 / L; dy *= 600 / L; }
    const snap = stepSize >= 1 ? 1 : 0.5;
    dx = Math.round(dx / snap) * snap; dy = Math.round(dy / snap) * snap;
    drag.delta = [dx, dy];
    for (const [id, o] of drag.orig) {
      const p = partById(id), m = meshes.get(id);
      if (!p || !m) continue;
      C.matrixOf({ ...p, pos: [o[0] + dx, o[1] + dy, o[2]] }, m.mesh.matrix);
      m.mesh.matrixWorldNeedsUpdate = true;
    }
    showSelection();
  });
  const end = (e, cancelled) => {
    activePtrs.delete(e.pointerId);
    if (drag && e.pointerId === drag.pid) {
      const d = drag;
      drag = null;
      try { el.releasePointerCapture(e.pointerId); } catch (err) {}
      if (d.moving) {
        if (cancelled || (d.delta[0] === 0 && d.delta[1] === 0)) { syncScene(); return; }
        const patches = {};
        for (const [id, o] of d.orig) patches[id] = { pos: [round(o[0] + d.delta[0], 2), round(o[1] + d.delta[1], 2), o[2]] };
        commit({ op: 'set', patches, label: 'Moved' });
        event('move');
      } else if (!cancelled) tapPart(d.hits);
      tapInfo = null;
      return;
    }
    if (tapInfo && e.pointerId === tapInfo.id) {
      if (!tapInfo.moved && !cancelled && activePtrs.size === 0) { if (sel.size) { sel.clear(); refreshAfterSelect(); } }
      tapInfo = null;
    }
  };
  el.addEventListener('pointerup', e => end(e, false));
  el.addEventListener('pointercancel', e => end(e, true));

  controls = new OrbitControls(camera, el);
  controls.enableDamping = false;
  controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
  controls.minDistance = 25;
  controls.maxDistance = 2000;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.zoomToCursor = true;
  controls.addEventListener('change', () => {
    requestRender();
    if (quietCam) return;
    const dist = camera.position.distanceTo(controls.target);
    const dir = camera.position.clone().sub(controls.target).normalize();
    if (lastDist && Math.abs(dist - lastDist) / lastDist > 0.03) { event('zoom'); lastDist = dist; }
    if (lastDir.lengthSq() && dir.angleTo(lastDir) > 0.05) { event('orbit'); lastDir.copy(dir); }
    if (!lastDist) lastDist = dist;
    if (!lastDir.lengthSq()) lastDir.copy(dir);
  });
  controls.addEventListener('start', noteActivity);
  homeView();
}
function camMoved() {
  lastDist = camera.position.distanceTo(controls.target);
  lastDir.copy(camera.position.clone().sub(controls.target).normalize());
}

function planePoint(cx, cy, z) {
  const r = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const pt = new THREE.Vector3();
  return raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -z), pt) ? pt : null;
}

function tapPart(hits) {
  const ids = hits.map(x => x.id);
  if (many) {
    const id = ids[0];
    if (sel.has(id)) sel.delete(id); else sel.add(id);
  } else if (sel.size === 1 && sel.has(ids[0]) && ids.length > 1) {
    // tapping the picked shape again picks what is behind it (like a hole inside)
    sel.clear(); sel.add(ids[1]);
  } else if (sel.size === 1 && ids.length > 1 && ids.includes([...sel][0])) {
    const i = ids.indexOf([...sel][0]);
    sel.clear(); sel.add(ids[(i + 1) % ids.length]);
  } else { sel.clear(); sel.add(ids[0]); }
  event('select');
  refreshAfterSelect();
}

function refreshAfterSelect() {
  clearHighlights();
  showSelection();
  if (sel.size && tab !== 'check') setTab('shape');
  else renderPanel();
}

// ---------- the design and its steps
const partById = id => parts.find(p => p.id === id);
const selected = () => parts.filter(p => sel.has(p.id));

function commit(step) {
  const last = doc.steps[doc.steps.length - 1];
  const t = Date.now();
  if (step.coalesce && last && last.coalesce === step.coalesce && t - (last.t || 0) < 2000 && last.op === 'set' && step.op === 'set') {
    for (const [id, p] of Object.entries(step.patches)) last.patches[id] = { ...(last.patches[id] || {}), ...p };
    last.t = t;
    C.applyStep(parts, step);
  } else {
    step.t = t;
    doc.steps.push(step);
    C.applyStep(parts, step);
  }
  doc.redo = [];
  afterChange();
}

function afterChange() {
  for (const id of [...sel]) if (!partById(id)) sel.delete(id);
  clearHighlights();
  syncScene();
  renderTimeline();
  renderPanel(true);
  scheduleCheck();
  scheduleSave();
  noteActivity();
  evalLesson();
}

function undo() {
  if (!doc.steps.length) return;
  doc.redo.push(doc.steps.pop());
  parts = C.replay(clone(doc.steps));
  toast('Undone');
  afterChange();
}
function redo() {
  if (!doc.redo.length) return;
  const st = doc.redo.pop();
  doc.steps.push(st);
  C.applyStep(parts, clone(st));
  afterChange();
}
function rewindTo(i) { // keep steps 0..i
  if (i >= doc.steps.length - 1) return;
  const removed = doc.steps.splice(i + 1);
  doc.redo.push(...removed.reverse());
  parts = C.replay(clone(doc.steps));
  afterChange();
}
function forwardTo(k) { // k = how many redo steps to bring back
  for (let j = 0; j < k && doc.redo.length; j++) doc.steps.push(doc.redo.pop());
  parts = C.replay(clone(doc.steps));
  afterChange();
}

function renderTimeline() {
  const box = $('steps');
  box.textContent = '';
  if (!doc.steps.length && !doc.redo.length) box.append(h('span', { class: 'muted' }, 'Each change you make shows up here. Tap one to go back to it.'));
  doc.steps.forEach((s, i) => box.append(h('button', { type: 'button', class: 'chip' + (i === doc.steps.length - 1 ? ' now' : ''), onclick: () => rewindTo(i) }, `${i + 1}. ${s.label || 'Change'}`)));
  const later = doc.redo.slice().reverse();
  later.forEach((s, j) => box.append(h('button', { type: 'button', class: 'chip later', onclick: () => forwardTo(j + 1) }, `${doc.steps.length + j + 1}. ${s.label || 'Change'}`)));
  box.scrollLeft = box.scrollWidth;
  $('btnUndo').disabled = !doc.steps.length;
  $('btnRedo').disabled = !doc.redo.length;
}

// ---------- adding shapes
function freeSpot(size) {
  const t = controls.target;
  const [bx, by] = settings.bed;
  const boxes = parts.map(p => C.worldBox(p));
  const fits = (x, y) => {
    const a = { min: [x - size[0] / 2 - 2, y - size[1] / 2 - 2, 0], max: [x + size[0] / 2 + 2, y + size[1] / 2 + 2, size[2]] };
    return !boxes.some(b => C.boxesTouch(a, b));
  };
  const cx = clamp(round(t.x, 0), -bx / 2 + size[0] / 2, bx / 2 - size[0] / 2), cy = clamp(round(t.y, 0), -by / 2 + size[1] / 2, by / 2 - size[1] / 2);
  if (fits(cx, cy)) return [cx, cy];
  const stepD = Math.max(8, Math.max(size[0], size[1]) / 2);
  for (let r = 1; r < 14; r++) for (let k = 0; k < 8 * r; k++) {
    const a = (k / (8 * r)) * Math.PI * 2;
    const x = round(cx + Math.cos(a) * r * stepD, 0), y = round(cy + Math.sin(a) * r * stepD, 0);
    if (Math.abs(x) + size[0] / 2 > bx / 2 || Math.abs(y) + size[1] / 2 > by / 2) continue;
    if (fits(x, y)) return [x, y];
  }
  return [cx, cy];
}

function addShape(kind) {
  const color = COLORS[parts.length % 7];
  const p = C.newPart(kind, nid(), { color });
  const [x, y] = freeSpot(p.size);
  p.pos = [x, y, p.size[2] / 2];
  commit({ op: 'add', part: p, label: shapeName(p) });
  sel.clear(); sel.add(p.id);
  event('add:' + kind);
  refreshAfterSelect();
}

function buildShapeDrawer() {
  const nav = $('shapes');
  const thumbs = renderShapeThumbs();
  for (const s of SHAPES) {
    nav.append(h('button', { type: 'button', class: 'shape', 'aria-label': 'Add ' + s.name, onclick: () => addShape(s.kind) },
      thumbs[s.kind] ? h('img', { src: thumbs[s.kind], alt: '' }) : h('span', { class: 'ph' }), s.name));
  }
}

function renderShapeThumbs() {
  const out = {};
  const W = 112;
  try {
    const rt = new THREE.WebGLRenderTarget(W, W);
    rt.texture.colorSpace = THREE.SRGBColorSpace;
    const sc = new THREE.Scene();
    sc.add(new THREE.HemisphereLight('#ffffff', '#a9cfdc', 2));
    const dl = new THREE.DirectionalLight('#ffffff', 1.6); dl.position.set(-1, -2, 3); sc.add(dl);
    const cam = new THREE.PerspectiveCamera(30, 1, 1, 1000); cam.up.set(0, 0, 1);
    const px = new Uint8Array(W * W * 4);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = W;
    const cx = cv.getContext('2d');
    const prev = renderer.getClearColor(new THREE.Color()); const prevA = renderer.getClearAlpha();
    renderer.setClearColor('#000000', 0);
    for (const s of SHAPES) {
      const p = C.newPart(s.kind, 'thumb', { text: 'AB' });
      if (s.kind === 'text') p.size = C.textSize('AB', 12, 3);
      const g = C.toGeometry(C.localGeo(p));
      const mesh = new THREE.Mesh(g, solidMat(s.kind === 'text' ? '#ff6b5b' : '#2f8fe0'));
      sc.add(mesh);
      const R = Math.max(...p.size) * 0.62;
      cam.position.set(R * 1.1, -R * 2.6, R * 1.9); cam.lookAt(0, 0, 0);
      renderer.setRenderTarget(rt); renderer.clear(); renderer.render(sc, cam); renderer.setRenderTarget(null);
      renderer.readRenderTargetPixels(rt, 0, 0, W, W, px);
      const img = cx.createImageData(W, W);
      for (let y = 0; y < W; y++) img.data.set(px.subarray((W - 1 - y) * W * 4, (W - y) * W * 4), y * W * 4);
      cx.clearRect(0, 0, W, W); cx.putImageData(img, 0, 0);
      out[s.kind] = cv.toDataURL('image/png');
      sc.remove(mesh); g.dispose(); mesh.material.dispose();
    }
    renderer.setClearColor(prev, prevA);
    rt.dispose();
  } catch (e) { console.warn('thumbs', e); }
  return out;
}

// ---------- changing shapes
function patchSel(fn, label, coalesce) {
  const patches = {};
  for (const p of selected()) { const x = fn(p); if (x) patches[p.id] = x; }
  if (!Object.keys(patches).length) return;
  commit({ op: 'set', patches, label, coalesce });
}

function resting(list) { return Math.min(...list.map(p => C.worldBox(p).min[2])) < 0.06; }

function setSize(p, axis, value) {
  value = clamp(Number(value) || p.size[axis], 0.4, 400);
  const keep = store.get('keepShape', false);
  let size = p.size.slice();
  if (keep) { const k = value / p.size[axis]; size = size.map(v => round(clamp(v * k, 0.4, 400), 2)); }
  else size[axis] = round(value, 2);
  const patch = { size, pos: C.keepBottom(p, size) };
  commit({ op: 'set', patches: { [p.id]: patch }, label: 'Changed size', coalesce: 'size:' + p.id });
  event('resize');
}

function camAxes() { // the plate directions that look like right and back from here
  const d = new THREE.Vector3(); camera.getWorldDirection(d);
  const back = Math.abs(d.x) > Math.abs(d.y) ? [Math.sign(d.x), 0] : [0, Math.sign(d.y)];
  const right = [back[1], -back[0]];
  return { right, back };
}

function nudge(dir) {
  const { right, back } = camAxes();
  const v = dir === 'left' ? [-right[0], -right[1]] : dir === 'right' ? right : dir === 'back' ? back : [-back[0], -back[1]];
  patchSel(p => ({ pos: [round(p.pos[0] + v[0] * stepSize, 2), round(p.pos[1] + v[1] * stepSize, 2), p.pos[2]] }), 'Moved', 'nudge');
  event('move');
}
function lift(dz) {
  const list = selected();
  if (!list.length) return;
  const maxz = Math.max(...list.map(p => C.worldBox(p).max[2]));
  if (dz < 0 && maxz + dz < 0.5) { toast("It can't go lower than the plate"); return; }
  patchSel(p => ({ pos: [p.pos[0], p.pos[1], round(p.pos[2] + dz, 2)] }), dz > 0 ? 'Lifted' : 'Lowered', 'lift');
  event('lift');
}
function dropToPlate() {
  const list = selected();
  if (!list.length) return;
  const minz = Math.min(...list.map(p => C.worldBox(p).min[2]));
  if (Math.abs(minz) < 0.01) { toast('Already on the plate'); return; }
  patchSel(p => ({ pos: [p.pos[0], p.pos[1], round(p.pos[2] - minz, 3)] }), 'Dropped to plate');
  event('drop');
}
function turn(axis, deg) {
  const list = selected();
  if (!list.length) return;
  const onPlate = resting(list);
  let ax;
  if (axis === 'spin') ax = new THREE.Vector3(0, 0, 1);
  else { const { right, back } = camAxes(); ax = axis === 'tipF' ? new THREE.Vector3(right[0], right[1], 0) : new THREE.Vector3(back[0], back[1], 0); }
  const q = new THREE.Quaternion().setFromAxisAngle(ax, (deg * Math.PI) / 180);
  const b = combinedBox(list);
  const c = new THREE.Vector3((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
  const next = list.map(p => {
    const pq = new THREE.Quaternion(...p.quat).premultiply(q).normalize();
    const pos = new THREE.Vector3(...p.pos).sub(c).applyQuaternion(q).add(c);
    return { ...p, quat: pq.toArray().map(v => round(v, 6)), pos: pos.toArray().map(v => round(v, 3)) };
  });
  let dz = 0;
  if (onPlate) dz = -Math.min(...next.map(p => C.worldBox(p).min[2]));
  const patches = {};
  for (const p of next) patches[p.id] = { quat: p.quat, pos: [p.pos[0], p.pos[1], round(p.pos[2] + dz, 3)] };
  commit({ op: 'set', patches, label: 'Turned' });
  event('turn');
}
function combinedBox(list) {
  const bs = list.map(p => C.worldBox(p));
  return { min: [0, 1, 2].map(i => Math.min(...bs.map(b => b.min[i]))), max: [0, 1, 2].map(i => Math.max(...bs.map(b => b.max[i]))) };
}
function lineUp(how) {
  const list = selected();
  if (list.length < 2) return;
  const all = combinedBox(list);
  const cx = (all.min[0] + all.max[0]) / 2, cy = (all.min[1] + all.max[1]) / 2;
  patchSel(p => {
    const b = C.worldBox(p);
    if (how === 'middle') return { pos: [round(p.pos[0] + cx - (b.min[0] + b.max[0]) / 2, 3), round(p.pos[1] + cy - (b.min[1] + b.max[1]) / 2, 3), p.pos[2]] };
    if (how === 'bottom') return { pos: [p.pos[0], p.pos[1], round(p.pos[2] + all.min[2] - b.min[2], 3)] };
    return null;
  }, how === 'middle' ? 'Lined up middles' : 'Lined up bottoms');
  event('align');
}
function setColor(c) { patchSel(p => (p.hole ? null : { color: c }), 'Colour', 'color'); event('color'); }
function setHole(on) {
  patchSel(p => ({ hole: on }), on ? 'Made a hole' : 'Made solid');
  event(on ? 'hole' : 'solid');
  if (on) toast('Holes cut when you group them with a shape');
}
function flip() { patchSel(p => ({ mirror: !p.mirror }), 'Flipped'); event('flip'); }
function reId(p) { const q = clone(p); q.id = nid(); if (q.children) q.children = q.children.map(reId); return q; }
function duplicate() {
  const list = selected();
  if (!list.length) return;
  const b = combinedBox(list);
  const w = b.max[0] - b.min[0] + 6;
  const copies = list.map(p => { const q = reId(p); q.pos = [round(p.pos[0] + w, 2), p.pos[1], p.pos[2]]; return q; });
  commit({ op: 'multi', steps: copies.map(part => ({ op: 'add', part })), label: 'Copied' });
  sel = new Set(copies.map(p => p.id));
  event('duplicate');
  refreshAfterSelect();
}
function removeSel() {
  const ids = [...sel];
  if (!ids.length) return;
  commit({ op: 'del', ids, label: 'Deleted' });
  sel.clear();
  event('delete');
  refreshAfterSelect();
}
function groupSel() {
  const list = parts.filter(p => sel.has(p.id));
  if (list.length < 2) { toast('Pick two or more shapes to group'); return; }
  const g = C.makeGroup(list, nid());
  commit({ op: 'group', ids: list.map(p => p.id), group: g, label: 'Grouped' });
  sel = new Set([g.id]);
  event('group');
  toast(list.some(p => p.hole) ? 'Grouped! The hole cuts now' : 'Grouped');
  refreshAfterSelect();
}
function ungroupSel() {
  const g = selected().find(p => p.kind === 'group');
  if (!g) return;
  const taken = new Set(parts.map(p => p.id));
  const kids = C.ungroupChildren(g).map(k => (taken.has(k.id) ? reId(k) : k));
  commit({ op: 'ungroup', id: g.id, children: kids, label: 'Ungrouped' });
  sel = new Set(kids.map(k => k.id));
  event('ungroup');
  refreshAfterSelect();
}
function setText(p, text) {
  const t = String(text).toUpperCase().slice(0, 24);
  const size = C.textSize(t || ' ', p.size[1], p.size[2]);
  commit({ op: 'set', patches: { [p.id]: { text: t, size, pos: C.keepBottom(p, size) } }, label: 'Changed words', coalesce: 'text:' + p.id });
  event('text');
}

// ---------- fixes from the print check
function applyFix(check) {
  const f = C.runFix(check.fix.id, parts, settings, check);
  if (!f) { toast("I couldn't fix that one by myself. Try moving or resizing it."); return; }
  if (f.kind === 'groupHoles') groupHoles();
  else if (f.kind === 'addBase') addBase();
  else commit({ ...f, label: f.label });
  event('fix:' + check.fix.id);
  toast(f.label || 'Fixed');
}
function groupHoles() {
  const holes = parts.filter(p => p.hole);
  const solids = parts.filter(p => !p.hole);
  const boxes = new Map(parts.map(p => [p.id, C.worldBox(p)]));
  const clusters = [];
  for (const hp of holes) {
    const touched = solids.filter(s => C.boxesTouch(boxes.get(s.id), boxes.get(hp.id)));
    if (!touched.length) continue;
    const ids = new Set([hp.id, ...touched.map(s => s.id)]);
    const join = clusters.filter(c => [...ids].some(i => c.has(i)));
    for (const c of join) { for (const i of c) ids.add(i); clusters.splice(clusters.indexOf(c), 1); }
    clusters.push(ids);
  }
  if (!clusters.length) { toast('Move the hole onto a shape first'); return; }
  const steps = clusters.map(ids => {
    const list = parts.filter(p => ids.has(p.id));
    return { op: 'group', ids: list.map(p => p.id), group: C.makeGroup(list, nid()) };
  });
  commit({ op: 'multi', steps, label: 'Grouped holes' });
  sel = new Set(steps.map(s => s.group.id));
  refreshAfterSelect();
}
function addBase() {
  const solids = parts.filter(p => !p.hole);
  const b = C.designBox(solids);
  if (!b) return;
  const lift = 2.5;
  const steps = [{ op: 'set', patches: Object.fromEntries(parts.map(p => [p.id, { pos: [p.pos[0], p.pos[1], round(p.pos[2] - b.min[2] + lift, 3)] }])) }];
  const base = C.newPart('box', nid(), {
    size: [round(b.max[0] - b.min[0] + 12, 1), round(b.max[1] - b.min[1] + 12, 1), 3],
    pos: [round((b.min[0] + b.max[0]) / 2, 2), round((b.min[1] + b.max[1]) / 2, 2), 1.5],
    color: solids[0]?.color || COLORS[0],
  });
  steps.push({ op: 'add', part: base });
  commit({ op: 'multi', steps, label: 'Added a base' });
}

// ---------- print check
let checkTimer = 0;
function scheduleCheck() {
  checking = true;
  renderBar();
  clearTimeout(checkTimer);
  checkTimer = setTimeout(runCheck, 280);
}
function runCheck() {
  try { lastCheck = C.printCheck(parts, settings); }
  catch (e) { console.error(e); lastCheck = { checks: [], empty: true, error: true }; }
  checking = false;
  renderBar();
  if (tab === 'check') renderPanel();
  evalLesson();
}
const LEVEL_TEXT = { ok: 'Good to print!', yellow: 'Prints, but needs care', red: 'Not ready to print' };
function renderBar() {
  const btn = $('barBtn');
  const r = lastCheck;
  btn.className = '';
  const meter = $('barMeter');
  meter.textContent = '';
  if (!r || r.empty) {
    $('barText').textContent = r && r.onlyHoles ? 'Only holes so far. Add a solid shape' : 'Add a shape to start';
    return;
  }
  btn.classList.add(r.level);
  $('barText').textContent = '';
  $('barText').append(LEVEL_TEXT[r.level] + ' ', h('span', { class: 'sub' }, `${r.passed} of ${r.total} checks pass${checking ? ' · checking…' : ''}`));
  for (const c of r.checks) meter.append(h('i', { class: c.level === 'ok' ? 'on' : '' }));
}

// ---------- panels
function setTab(t) {
  tab = t;
  for (const b of document.querySelectorAll('#tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === t));
  for (const n of ['shape', 'check', 'learn', 'mine']) $('pane-' + n).hidden = n !== t;
  if (t === 'check') event('openCheck');
  renderPanel();
}
let inspectorSig = '';
function renderPanel(soft) {
  if (tab === 'shape') renderInspector(soft);
  else if (tab === 'check') { if (!soft) renderCheck(); }
  else if (tab === 'learn') { if (!soft) renderLearn(); }
  else if (tab === 'mine') { if (!soft) renderMine(); }
}

function sizeRow(p, axis, label) {
  const inp = h('input', { type: 'number', inputmode: 'decimal', step: '0.5', min: '0.4', max: '400', value: round(p.size[axis], 1), 'aria-label': label + ' in mm' });
  inp.addEventListener('change', () => setSize(partById(p.id), axis, inp.value));
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') inp.blur(); });
  return h('div', { class: 'size' }, h('label', {}, label),
    holdBtn('−', () => { const q = partById(p.id); setSize(q, axis, q.size[axis] - stepSize); }),
    inp,
    holdBtn('+', () => { const q = partById(p.id); setSize(q, axis, q.size[axis] + stepSize); }));
}
// a button that repeats while held down
function holdBtn(label, fn, cls = 'btn') {
  const b = h('button', { type: 'button', class: cls }, label);
  let t1 = 0, t2 = 0, lastPtr = 0;
  const stop = () => { clearTimeout(t1); clearInterval(t2); };
  b.addEventListener('pointerdown', e => {
    lastPtr = Date.now(); fn();
    t1 = setTimeout(() => { t2 = setInterval(() => { if (!b.isConnected) stop(); else fn(); }, 110); }, 450);
    e.preventDefault();
  });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(ev, stop);
  b.addEventListener('click', () => { if (Date.now() - lastPtr > 600) fn(); });
  return b;
}

function renderInspector(soft) {
  const pane = $('pane-shape');
  const list = selected();
  const sig = list.map(p => p.id + p.kind + (p.hole ? 'h' : '') + (p.thick ? 't' : '')).join('|') + '|' + many + '|' + stepSize + '|' + store.get('keepShape', false);
  // small changes only refresh the numbers, so held buttons and typing keep working
  if (soft && sig === inspectorSig && pane.childElementCount) { fillInspector(); return; }
  inspectorSig = sig;
  pane.textContent = '';
  if (!list.length) {
    pane.append(h('h2', {}, 'Pick a shape'),
      h('p', { class: 'muted' }, 'Tap a shape in the view to change it. Tap a shape on the left to add a new one.'),
      h('p', { class: 'muted' }, 'Drag a shape to move it. Slide on empty space to spin around. Pinch to zoom.'));
    if (parts.length) pane.append(h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: selectAll }, 'Pick all shapes')));
    return;
  }
  const one = list.length === 1 ? list[0] : null;
  const allHole = list.every(p => p.hole), anyGroup = list.some(p => p.kind === 'group');
  pane.append(h('h2', {}, one ? shapeName(one) + (one.kind === 'group' ? ` of ${one.children.length}` : '') : `${list.length} shapes picked`));

  pane.append(h('div', { class: 'seg', role: 'group', 'aria-label': 'Solid or hole' },
    h('button', { type: 'button', 'aria-pressed': String(!allHole), onclick: () => setHole(false) }, '● Solid'),
    h('button', { type: 'button', 'aria-pressed': String(allHole), onclick: () => setHole(true) }, '◌ Hole')));
  if (allHole) pane.append(h('p', { class: 'muted' }, 'A hole cuts into the shapes it touches once you group them together.'));

  if (one) {
    pane.append(h('h3', {}, 'Size (mm)'));
    pane.append(sizeRow(one, 0, 'Wide'), sizeRow(one, 1, 'Deep'), sizeRow(one, 2, 'Tall'));
    const keep = store.get('keepShape', false);
    pane.append(h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn' + (keep ? ' on' : ''), 'aria-pressed': String(keep), onclick: () => { store.set('keepShape', !keep); renderInspector(); } }, keep ? '🔒 Keep shape: on' : '🔓 Keep shape: off')));
    if (one.kind === 'text') {
      const ti = h('input', { type: 'text', value: one.text || '', maxlength: '24', autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Words', style: 'width:100%;min-height:44px;border:2px solid var(--line);border-radius:10px;padding:0 10px' });
      let tt = 0;
      ti.addEventListener('input', () => { clearTimeout(tt); tt = setTimeout(() => setText(partById(one.id), ti.value), 350); });
      pane.append(h('h3', {}, 'Words'), ti,
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn' + (one.thick ? ' on' : ''), onclick: () => { commit({ op: 'set', patches: { [one.id]: { thick: !one.thick } }, label: one.thick ? 'Thin letters' : 'Thick letters' }); event('text'); } }, one.thick ? 'Thick letters: on' : 'Thick letters: off')),
        h('p', { class: 'muted' }, 'Letters A to Z, numbers and ! ? . , - + = # / < > * work.'));
    }
  }

  pane.append(h('h3', {}, 'Move'));
  pane.append(h('div', { class: 'row' },
    h('div', { class: 'pad' },
      h('span'), holdBtn('↑ Back', () => nudge('back')), h('span'),
      holdBtn('← Left', () => nudge('left')), h('button', { type: 'button', class: 'btn', onclick: () => { stepSize = stepSize === 1 ? 5 : stepSize === 5 ? 0.5 : 1; renderInspector(); } }, `${stepSize} mm`), holdBtn('Right →', () => nudge('right')),
      h('span'), holdBtn('↓ Front', () => nudge('front')), h('span')),
    h('div', { style: 'display:flex;flex-direction:column;gap:6px' },
      holdBtn('⤒ Lift', () => lift(stepSize)), holdBtn('⤓ Lower', () => lift(-stepSize)),
      h('button', { type: 'button', class: 'btn', onclick: dropToPlate }, 'Drop to plate'))));

  pane.append(h('h3', {}, 'Turn'));
  pane.append(h('div', { class: 'row' },
    h('button', { type: 'button', class: 'btn', onclick: () => turn('spin', 15) }, '↺ Spin'),
    h('button', { type: 'button', class: 'btn', onclick: () => turn('spin', -15) }, '↻ Spin'),
    h('button', { type: 'button', class: 'btn', onclick: () => turn('tipF', 90) }, 'Tip forward'),
    h('button', { type: 'button', class: 'btn', onclick: () => turn('tipS', 90) }, 'Tip sideways'),
    h('button', { type: 'button', class: 'btn', onclick: flip }, '⇋ Flip')));

  if (!allHole) {
    pane.append(h('h3', {}, 'Colour'));
    const cur = list[0].color;
    pane.append(h('div', { class: 'colors' }, COLORS.map(c => h('button', { type: 'button', class: 'dot', style: `background:${c}`, 'aria-label': 'Colour ' + c, 'data-c': c, 'aria-pressed': String(cur === c), onclick: () => setColor(c) }))));
  }

  pane.append(h('h3', {}, list.length > 1 ? 'Together' : 'More'));
  const row = h('div', { class: 'row' });
  if (list.length > 1) {
    row.append(h('button', { type: 'button', class: 'btn main', onclick: groupSel }, '⧉ Group'),
      h('button', { type: 'button', class: 'btn', onclick: () => lineUp('middle') }, 'Line up: Middles'),
      h('button', { type: 'button', class: 'btn', onclick: () => lineUp('bottom') }, 'Line up: Bottoms'));
  } else if (!many) {
    row.append(h('button', { type: 'button', class: 'btn', onclick: () => { setMany(true); toast('Now tap more shapes to pick them'); } }, '☝︎ Pick more'));
  }
  if (anyGroup) row.append(h('button', { type: 'button', class: 'btn', onclick: ungroupSel }, 'Ungroup'));
  row.append(h('button', { type: 'button', class: 'btn', onclick: duplicate }, '⎘ Copy'),
    h('button', { type: 'button', class: 'btn warn', onclick: removeSel }, '🗑 Delete'));
  pane.append(row);
}
function fillInspector() {
  const list = selected();
  const cur = list[0] && list[0].color;
  $('pane-shape').querySelectorAll('.dot').forEach(d => d.setAttribute('aria-pressed', String(d.dataset.c === cur)));
  const one = list.length === 1 ? list[0] : null;
  if (!one) return;
  const inputs = $('pane-shape').querySelectorAll('.size input');
  inputs.forEach((inp, i) => { if (document.activeElement !== inp) inp.value = round(one.size[i], 1); });
}

function renderCheck() {
  const pane = $('pane-check');
  pane.textContent = '';
  const r = lastCheck;
  if (!r || r.empty) {
    pane.append(h('div', { class: 'status empty' }, h('div', { class: 'big' }, r && r.onlyHoles ? 'Only holes so far' : 'Nothing to check yet')),
      h('p', { class: 'muted' }, 'Add a shape and the print check tells you if it will print well.'));
    pane.append(legend());
    return;
  }
  pane.append(h('div', { class: 'status ' + r.level },
    h('div', {}, h('div', { class: 'big' }, LEVEL_TEXT[r.level]), h('div', {}, `${r.passed} of ${r.total} checks pass`))));
  if (r.stats) pane.append(h('p', { class: 'muted' }, `Size ${r.stats.size.map(v => Math.round(v)).join(' × ')} mm · about ${r.stats.time} · ${Math.max(1, r.stats.grams)} g of plastic`));
  const order = { red: 0, yellow: 1, ok: 2 };
  for (const c of r.checks.slice().sort((a, b) => order[a.level] - order[b.level])) {
    const item = h('div', { class: 'chk' },
      h('div', { class: 'ic ' + c.level }, c.level === 'ok' ? '✓' : c.level === 'red' ? '✕' : '!'),
      h('div', { class: 't' }, c.title));
    if (c.level !== 'ok') {
      item.append(h('div', { class: 'why' }, c.why));
      const acts = h('div', { class: 'acts' });
      if (c.region) acts.append(h('button', { type: 'button', class: 'btn', onclick: () => { showRegion(c); event('showMe'); } }, '👁 Show me'));
      if (c.fix) acts.append(h('button', { type: 'button', class: 'btn main', onclick: () => applyFix(c) }, '🔧 ' + c.fix.label));
      if (acts.children.length) item.append(acts);
    } else item.append(h('div', { class: 'why' }, c.why));
    pane.append(item);
  }
  pane.append(h('h3', {}, 'Save for printer'));
  const blocked = r.level === 'red';
  if (blocked) pane.append(h('p', { class: 'muted' }, 'Fix the red problems first, then save. A grown-up can still save it as it is.'));
  pane.append(h('div', { class: 'row' },
    h('button', { type: 'button', class: 'btn' + (blocked ? '' : ' main'), onclick: () => saveFile('stl', blocked) }, blocked ? 'Save STL anyway' : '⤓ Save STL'),
    h('button', { type: 'button', class: 'btn', onclick: () => saveFile('3mf', blocked) }, blocked ? 'Save 3MF anyway' : '⤓ Save 3MF')));
  pane.append(h('p', { class: 'muted' }, 'Open the file in your printer\u2019s app (like Bambu Studio or PrusaSlicer) to print it.'));
  pane.append(legend());
}
function legend() {
  return h('div', { class: 'card' }, h('h4', {}, 'What the colours mean'),
    h('p', {}, '🟢 Green: good to print.'), h('p', {}, '🟡 Yellow: it will print, but read the tips.'), h('p', {}, '🔴 Red: fix it first, or the print will fail.'));
}

function renderLearn() {
  const pane = $('pane-learn');
  pane.textContent = '';
  const done = store.get('lessons', {});
  pane.append(h('h2', {}, 'Lessons'), h('p', { class: 'muted' }, 'Splash the dolphin shows you how, one step at a time.'));
  for (const L of LESSONS) {
    const isDone = !!done[L.id];
    pane.append(h('div', { class: 'card' + (isDone ? ' done' : '') },
      h('span', { class: 'tag' }, `Level ${L.level}`), ' ', isDone ? h('span', { class: 'tag' }, '✓ Done') : null,
      h('h4', {}, L.title), h('p', {}, L.blurb),
      h('button', { type: 'button', class: 'btn main', onclick: () => startLesson(L.id) }, isDone ? 'Play again' : 'Start')));
  }
  pane.append(h('h2', { style: 'margin-top:18px' }, 'Ideas to build'), h('p', { class: 'muted' }, 'Open one, then change it to make it yours.'));
  for (const I of IDEAS) pane.append(h('div', { class: 'card' }, h('h4', {}, I.title), h('p', {}, I.blurb),
    h('button', { type: 'button', class: 'btn', onclick: () => openIdea(I.id) }, 'Open')));
  const tips = LESSONS.filter(L => done[L.id]);
  if (tips.length) {
    pane.append(h('h2', { style: 'margin-top:18px' }, 'Real CAD tips'), h('p', { class: 'muted' }, 'How the same thing works in Fusion, a tool grown-up designers use.'));
    for (const L of tips) pane.append(h('div', { class: 'card tip' }, h('h4', {}, L.title), h('p', {}, L.cad)));
  }
}

function renderMine() {
  const pane = $('pane-mine');
  pane.textContent = '';
  const list = store.get('designs', []).slice().sort((a, b) => b.updated - a.updated);
  pane.append(h('h2', {}, 'My designs'), h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn main', onclick: () => newDoc() }, '＋ New design')));
  if (!list.length) { pane.append(h('p', { class: 'muted' }, 'Your designs save by themselves as you build. They show up here.')); return; }
  const grid = h('div', { class: 'thumbs' });
  for (const d of list) {
    let del;
    del = h('button', { type: 'button', class: 'btn warn', onclick: () => {
      if (del.dataset.sure) { deleteDesign(d.id); return; }
      del.dataset.sure = '1'; del.textContent = 'Sure?';
      setTimeout(() => { if (del.isConnected) { delete del.dataset.sure; del.textContent = 'Delete'; } }, 3000);
    } }, 'Delete');
    grid.append(h('div', { class: 'design' },
      d.thumb ? h('img', { src: d.thumb, alt: '' }) : h('div', { class: 'ph' }),
      h('div', { class: 'nm' }, (d.id === doc.id ? '● ' : '') + d.name),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: () => { const s = store.get('d.' + d.id, null); if (s) { saveNow(); openDoc(d.id, s); } } }, 'Open'),
        h('button', { type: 'button', class: 'btn', onclick: () => copyDesign(d.id) }, 'Copy')),
      h('div', { class: 'row' }, del)));
  }
  pane.append(grid);
}

// ---------- designs: new, open, save
function nextName(base) {
  const names = new Set(store.get('designs', []).map(d => d.name));
  for (let i = 1; i < 999; i++) { const n = `${base} ${i}`; if (!names.has(n)) return n; }
  return base;
}
function newDoc(name, startParts) {
  if (doc && doc.steps.length) saveNow();
  doc = { id: 'd' + Date.now().toString(36), name: name || nextName('My design'), steps: [], redo: [] };
  parts = [];
  sel.clear();
  if (startParts && startParts.length) {
    const st = { op: 'multi', steps: startParts.map(part => ({ op: 'add', part })), label: 'Start', t: Date.now() };
    doc.steps.push(st);
    C.applyStep(parts, clone(st));
  }
  store.set('current', doc.id);
  $('docName').textContent = doc.name;
  afterChange();
  if (!startParts) setTab(lesson ? tab : 'learn');
}
function openDoc(id, saved) {
  doc = { id, name: saved.name || 'My design', steps: saved.steps || [], redo: [] };
  parts = C.replay(clone(doc.steps));
  sel.clear();
  store.set('current', id);
  $('docName').textContent = doc.name;
  afterChange();
  if (tab === 'mine') renderMine();
}
function openIdea(id) {
  const I = IDEAS.find(x => x.id === id);
  if (!I) return;
  endLesson();
  newDoc(nextName(I.title), I.build(C, nid));
  frameAll();
  toast('Opened ' + I.title + '. Make it yours!');
}
let saveTimer = 0;
function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 900); }
function saveNow() {
  clearTimeout(saveTimer);
  if (!doc || !doc.steps.length) return;
  const steps = doc.steps.map(s => { const c = { ...s }; delete c.coalesce; return c; });
  if (!store.set('d.' + doc.id, { name: doc.name, steps })) { toast('Storage is full. Delete an old design to keep saving.'); return; }
  const list = store.get('designs', []);
  const i = list.findIndex(d => d.id === doc.id);
  const entry = { id: doc.id, name: doc.name, updated: Date.now(), thumb: thumbnail() || (i >= 0 ? list[i].thumb : null) };
  if (i >= 0) list[i] = entry; else list.push(entry);
  if (!store.set('designs', list)) { entry.thumb = null; store.set('designs', list); }
  store.set('current', doc.id);
}
function thumbnail() {
  const helpers = [selBox.visible, highlightGroup.visible];
  try {
    selBox.visible = false; highlightGroup.visible = false;
    renderer.render(scene, camera);
    const src = renderer.domElement;
    const cv = document.createElement('canvas'); cv.width = 200; cv.height = 150;
    const cx = cv.getContext('2d');
    const k = Math.max(200 / src.width, 150 / src.height);
    const w = src.width * k, ht = src.height * k;
    cx.drawImage(src, (200 - w) / 2, (150 - ht) / 2, w, ht);
    return cv.toDataURL('image/jpeg', 0.7);
  } catch (e) { return null; }
  finally { selBox.visible = helpers[0]; highlightGroup.visible = helpers[1]; requestRender(); }
}
function deleteDesign(id) {
  store.del('d.' + id);
  store.set('designs', store.get('designs', []).filter(d => d.id !== id));
  if (doc.id === id) { doc.steps = []; newDoc(); }
  renderMine();
}
function copyDesign(id) {
  const s = store.get('d.' + id, null);
  if (!s) return;
  saveNow();
  openDoc('d' + Date.now().toString(36), { name: (s.name || 'Design') + ' copy', steps: s.steps });
  saveNow();
  renderMine();
}
function frameAll() {
  const b = parts.length ? C.designBox(parts) : null;
  if (!b) { homeView(); return; }
  const c = new THREE.Vector3((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
  const R = Math.max(30, Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]));
  controls.target.copy(c);
  camera.position.set(c.x, c.y - R * 1.5, c.z + R * 1.1);
  quietCam = true; controls.update(); quietCam = false;
  camMoved();
  requestRender();
}

// ---------- saving files for the printer
function safeName(n) { return (String(n || 'design').replace(/[^a-z0-9 _-]+/gi, '').trim().replace(/\s+/g, '-') || 'design').slice(0, 60); }
let saveArmed = 0;
function saveFile(fmt, anyway) {
  const r = lastCheck;
  if (!r || r.empty) { toast('Add a solid shape first'); return; }
  if (r.level === 'red' && !anyway) {
    setTab('check');
    toast('Fix the red problems first');
    return;
  }
  if (anyway && Date.now() - saveArmed > 4000) { saveArmed = Date.now(); toast('It may not print well. Tap again to save it anyway.'); return; }
  const solid = C.designSolid(parts);
  if (!solid) { toast('Add a solid shape first'); return; }
  let data;
  try {
    const color = (parts.find(p => !p.hole) || {}).color;
    data = fmt === 'stl' ? C.stlBinary(solid) : C.threeMF(solid, doc.name, color);
  } finally { solid.delete(); }
  const filename = safeName(doc.name) + '.' + fmt;
  const done = () => { event('export'); toast('Saved ' + filename); };
  if (downloads) {
    downloads.save({ filename, data }).then(done).catch(err => {
      const code = err && err.code;
      if (code === 'declined') toast('Not saved');
      else if (code === 'rate_limited') toast('Wait a moment, then try again');
      else if (code === 'host_unavailable') toast('This app can\u2019t save files. Open it in a web browser to save.');
      else toast('Could not save the file here');
    });
    return;
  }
  try { // outside Claude: a plain download
    const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
    const a = h('a', { href: url, download: filename });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    done();
  } catch (e) { toast('Could not save the file here'); }
}

// ---------- lessons
function startLesson(id) {
  const L = LESSONS.find(x => x.id === id);
  if (!L) return;
  lesson = { id, step: 0, events: new Set(), lastAct: Date.now(), hintShown: false, done: false };
  const start = L.setup ? SETUPS[L.setup](C, nid) : null;
  newDoc(nextName(L.title), start);
  if (start) frameAll(); else homeView();
  setTab('shape');
  lesson.events.clear();
  showLesson();
  evalLesson();
}
function endLesson() { lesson = null; $('lesson').hidden = true; $('lesson').classList.remove('yay'); }
function curLesson() { return lesson && LESSONS.find(x => x.id === lesson.id); }
function showLesson() {
  const L = curLesson();
  const box = $('lesson');
  if (!L) { box.hidden = true; return; }
  box.hidden = false;
  box.classList.toggle('yay', lesson.done);
  $('btnNext').hidden = !lesson.done;
  $('btnHint').hidden = lesson.done;
  if (lesson.done) {
    $('lessonTitle').textContent = `${L.title} · finished!`;
    $('lessonText').textContent = '🎉 ' + L.done;
    $('lessonHint').hidden = false;
    $('lessonHint').textContent = 'Real CAD tip: ' + L.cad;
    const next = LESSONS[LESSONS.indexOf(L) + 1];
    $('btnNext').textContent = next ? 'Next lesson' : 'Ideas to build';
  } else {
    const st = L.steps[lesson.step];
    $('lessonTitle').textContent = `${L.title} · step ${lesson.step + 1} of ${L.steps.length}`;
    $('lessonText').textContent = st.say;
    $('lessonHint').hidden = !lesson.hintShown;
    $('lessonHint').textContent = 'Hint: ' + st.hint;
  }
  requestAnimationFrame(resize);
}
function lessonCtx() {
  const boxCache = new Map();
  return {
    parts, sel: selected(), check: lastCheck,
    ev: name => lesson.events.has(name),
    box: p => { const k = p.id + C.geoKey(p) + p.pos + p.quat; if (!boxCache.has(k)) boxCache.set(k, C.worldBox(p)); return boxCache.get(k); },
  };
}
let evalBusy = false;
function evalLesson() {
  const L = curLesson();
  if (!L || lesson.done || evalBusy || checking) return;
  evalBusy = true;
  try {
    let advanced = false;
    for (let guard = 0; guard < L.steps.length; guard++) {
      const st = L.steps[lesson.step];
      let ok = false;
      try { ok = !!st.check(lessonCtx()); } catch (e) { console.warn(e); }
      if (!ok) break;
      advanced = true;
      lesson.step++;
      lesson.events.clear();
      lesson.hintShown = false;
      if (lesson.step >= L.steps.length) {
        lesson.done = true;
        const done = store.get('lessons', {}); done[L.id] = true; store.set('lessons', done);
        break;
      }
    }
    if (advanced) { toast(lesson.done ? 'Lesson done! 🎉' : 'Nice! ✓'); showLesson(); if (tab === 'learn') renderLearn(); }
  } finally { evalBusy = false; }
}
function event(name) {
  if (lesson && !lesson.done) { lesson.events.add(name); evalLesson(); }
}
function noteActivity() { if (lesson) lesson.lastAct = Date.now(); }
function lessonTick() {
  if (!lesson || lesson.done || lesson.hintShown) return;
  if (Date.now() - lesson.lastAct > 30000) { lesson.hintShown = true; showLesson(); }
}
function speak(text) {
  if (tts) { tts.speak(text).catch(() => browserSpeak(text)); return; }
  browserSpeak(text);
}
function browserSpeak(text) {
  try { const u = new SpeechSynthesisUtterance(text); u.rate = 0.95; speechSynthesis.cancel(); speechSynthesis.speak(u); }
  catch (e) { toast("Reading aloud doesn't work here"); }
}

// ---------- settings and first run
function openSheet(build) {
  const box = $('sheetBox');
  box.textContent = '';
  build(box);
  $('sheet').hidden = false;
}
function closeSheet() { $('sheet').hidden = true; $('sheetBox').textContent = ''; }
function saveSettings() { store.set('settings', settings); buildPlate(); scheduleCheck(); }

function printerPicker(box, onPick) {
  const cur = settings.printer;
  for (const pr of PRINTERS) {
    box.append(h('button', { type: 'button', class: 'opt', 'aria-pressed': String(cur === pr.id), onclick: () => { settings.printer = pr.id; settings.bed = pr.bed.slice(); saveSettings(); onPick(); } },
      h('span', {}, pr.name), h('span', { class: 'muted', style: 'margin-left:auto' }, pr.id === 'unknown' ? 'uses a small safe size' : pr.bed.join(' × ') + ' mm')));
  }
  const custom = h('div', { class: 'field' }, h('span', {}, 'Another printer (mm):'));
  const ins = [0, 1, 2].map(i => h('input', { type: 'number', inputmode: 'numeric', min: '50', max: '600', value: settings.bed[i], 'aria-label': ['Width', 'Depth', 'Height'][i] }));
  custom.append(...ins, h('button', { type: 'button', class: 'btn', onclick: () => {
    const b = ins.map(x => clamp(Number(x.value) || 180, 50, 600));
    settings.printer = 'custom'; settings.bed = b; saveSettings(); onPick();
  } }, 'Use this size'));
  box.append(custom);
}
function showPrinterSetup(first) {
  openSheet(box => {
    box.append(h('h2', {}, first ? 'Welcome to Splash Studio! 🐬' : 'Your printer'));
    box.append(h('p', { class: 'muted' }, first ? 'Which 3D printer will you use? The print check uses its size. You can change this later in ⚙︎.' : 'The print check uses this size.'));
    printerPicker(box, () => { store.set('setupDone', true); closeSheet(); toast('Printer set'); if (first) setTab('learn'); });
    if (!first) box.append(h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: closeSheet }, 'Close')));
  });
}
function showSettings() {
  openSheet(box => {
    box.append(h('h2', {}, 'Settings'));
    const pr = PRINTERS.find(p => p.id === settings.printer);
    box.append(h('p', {}, `Printer: ${pr ? pr.name : 'Another printer'} (${settings.bed.join(' × ')} mm)`),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: () => showPrinterSetup(false) }, 'Change printer')));
    box.append(h('h3', {}, 'For grown-ups'));
    const a = 3 + Math.floor(Math.random() * 7), b = 6 + Math.floor(Math.random() * 7);
    const ans = h('input', { type: 'number', inputmode: 'numeric', 'aria-label': 'Answer', style: 'width:90px;min-height:44px;border:2px solid var(--line);border-radius:10px;padding:0 8px' });
    const gate = h('div', { class: 'field' }, h('span', {}, `What is ${a} × ${b}?`), ans,
      h('button', { type: 'button', class: 'btn', onclick: () => { if (Number(ans.value) === a * b) { gate.remove(); box.querySelector('#grownup').hidden = false; } else toast('Not quite'); } }, 'Open'));
    box.append(gate, grownUp());
    box.append(h('div', { class: 'row', style: 'margin-top:12px' }, h('button', { type: 'button', class: 'btn main', onclick: closeSheet }, 'Done')));
  });
}
function grownUp() {
  const wrap = h('div', { id: 'grownup', hidden: true });
  const num = (label, key, min, max, stp) => {
    const i = h('input', { type: 'number', inputmode: 'decimal', min, max, step: stp, value: settings[key] });
    i.addEventListener('change', () => { settings[key] = clamp(Number(i.value) || DEFAULT_SETTINGS[key], min, max); i.value = settings[key]; saveSettings(); });
    return h('div', { class: 'field' }, h('span', { style: 'min-width:220px' }, label), i);
  };
  const sup = h('button', { type: 'button', class: 'btn' + (settings.supports ? ' on' : ''), onclick: () => { settings.supports = !settings.supports; saveSettings(); sup.className = 'btn' + (settings.supports ? ' on' : ''); sup.textContent = settings.supports ? 'Supports allowed: yes' : 'Supports allowed: no'; } }, settings.supports ? 'Supports allowed: yes' : 'Supports allowed: no');
  wrap.append(h('p', { class: 'muted' }, 'Limits for one print. Over the first number the bar turns yellow; over the second it turns red.'),
    num('Long print after (hours)', 'softHours', 0.5, 48, 0.5), num('Too long after (hours)', 'hardHours', 1, 72, 0.5),
    num('Lots of plastic after (g)', 'softGrams', 10, 1000, 10), num('Too much plastic after (g)', 'hardGrams', 20, 2000, 10),
    num('Nozzle (mm)', 'nozzle', 0.2, 1, 0.1), num('Layer height (mm)', 'layer', 0.08, 0.4, 0.04),
    h('div', { class: 'row' }, sup),
    h('p', { class: 'muted' }, 'Designs and settings are kept in this browser on this device.'));
  return wrap;
}

// ---------- buttons that are always there
function setMany(on) { many = on; $('btnMany').setAttribute('aria-pressed', String(on)); if (tab === 'shape') renderInspector(); }
function selectAll() { sel = new Set(parts.map(p => p.id)); if (parts.length > 1) setMany(true); event('selectAll'); refreshAfterSelect(); }
function toast(msg) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 2200);
}

function wireStatic() {
  for (const b of document.querySelectorAll('#tabs button')) b.addEventListener('click', () => setTab(b.dataset.tab));
  $('btnUndo').addEventListener('click', undo);
  $('btnRedo').addEventListener('click', redo);
  $('btnMany').addEventListener('click', () => setMany(!many));
  $('btnAll').addEventListener('click', selectAll);
  $('btnHome').addEventListener('click', () => { if (parts.length) frameAll(); else homeView(); });
  $('btnNew').addEventListener('click', () => { endLesson(); newDoc(); toast('New design'); });
  $('btnSettings').addEventListener('click', showSettings);
  $('barBtn').addEventListener('click', () => setTab('check'));
  $('btnSave').addEventListener('click', () => saveFile('stl'));
  $('btnSpeak').addEventListener('click', () => speak($('lessonText').textContent + (lesson && lesson.hintShown && !lesson.done ? '. ' + $('lessonHint').textContent : '')));
  $('btnHint').addEventListener('click', () => { if (lesson) { lesson.hintShown = true; showLesson(); } });
  $('btnLeave').addEventListener('click', () => { endLesson(); requestAnimationFrame(resize); });
  $('btnNext').addEventListener('click', () => {
    const L = curLesson();
    const next = L && LESSONS[LESSONS.indexOf(L) + 1];
    if (next) startLesson(next.id); else { endLesson(); setTab('learn'); }
  });
  $('sheet').addEventListener('click', e => { if (e.target === $('sheet') && store.get('setupDone', false)) closeSheet(); });
  $('docName').addEventListener('click', () => {
    const btn = $('docName');
    const inp = h('input', { id: 'docNameInput', type: 'text', value: doc.name, maxlength: '40', 'aria-label': 'Design name' });
    btn.hidden = true;
    btn.after(inp);
    inp.focus(); inp.select();
    let done = false;
    const finish = () => {
      if (done) return; done = true;
      const v = inp.value.trim();
      if (v) { doc.name = v; btn.textContent = v; saveNow(); if (tab === 'mine') renderMine(); }
      inp.remove(); btn.hidden = false;
    };
    inp.addEventListener('blur', finish);
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') { inp.value = ''; inp.blur(); } });
  });
  document.addEventListener('keydown', e => {
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
    else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    else if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicate(); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { if (sel.size) { e.preventDefault(); removeSel(); } }
    else if (e.key === 'Escape') { sel.clear(); refreshAfterSelect(); }
  });
  document.addEventListener('gesturestart', e => e.preventDefault());
  window.addEventListener('pagehide', saveNow);
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });
}
