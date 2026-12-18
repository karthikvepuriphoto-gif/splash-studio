// Splash Studio core: the design model (a list of steps), shape geometry
// (Manifold), the print check and file export. No DOM here, so it can be
// tested in Node.
import { layoutText } from './font.js';

export const SHAPES = [
  { kind: 'box', name: 'Box', size: [20, 20, 20] },
  { kind: 'cylinder', name: 'Cylinder', size: [20, 20, 20] },
  { kind: 'sphere', name: 'Sphere', size: [20, 20, 20] },
  { kind: 'cone', name: 'Cone', size: [20, 20, 20] },
  { kind: 'pyramid', name: 'Pyramid', size: [20, 20, 20] },
  { kind: 'dome', name: 'Dome', size: [20, 20, 10] },
  { kind: 'tube', name: 'Tube', size: [20, 20, 20] },
  { kind: 'ring', name: 'Ring', size: [24, 24, 5] },
  { kind: 'wedge', name: 'Wedge', size: [20, 20, 20] },
  { kind: 'hexagon', name: 'Hexagon', size: [20, 20, 10] },
  { kind: 'star', name: 'Star', size: [30, 30, 5] },
  { kind: 'heart', name: 'Heart', size: [30, 28, 5] },
  { kind: 'dolphin', name: 'Dolphin', size: [60, 30, 5] },
  { kind: 'text', name: 'Text', size: [40, 12, 3] },
];
export const SHAPE_BY_KIND = Object.fromEntries(SHAPES.map(s => [s.kind, s]));
export const shapeName = p => p.kind === 'group' ? 'Group' : (SHAPE_BY_KIND[p.kind]?.name || p.kind);

export const COLORS = ['#2f8fe0', '#ff6b5b', '#ffc93c', '#3ccf8e', '#9b6bff', '#ff8ad8', '#ff9a3c', '#f4f4f4', '#4a4f5c'];

export const PRINTERS = [
  { id: 'a1mini', name: 'Bambu Lab A1 mini', bed: [180, 180, 180] },
  { id: 'a1', name: 'Bambu Lab A1', bed: [256, 256, 256] },
  { id: 'mk4', name: 'Prusa MK4', bed: [250, 210, 220] },
  { id: 'unknown', name: "I don't know", bed: [180, 180, 180] },
];

export const DEFAULT_SETTINGS = {
  printer: 'unknown', bed: [180, 180, 180],
  nozzle: 0.4, layer: 0.2, supports: true,
  softHours: 3, hardHours: 8, softGrams: 100, hardGrams: 250,
};

// The dolphin outline (side view), drawn by hand on a 100 x 50 grid.
const DOLPHIN = [[8,24],[2,36],[6,35],[14,27],[24,26],[36,29],[46,33],[50,44],[56,36],[66,36],[78,34],[88,30],[94,27],[100,25],[95,22],[86,22],[78,19],[68,15],[62,8],[60,15],[50,16],[38,18],[26,20],[14,21],[6,13],[2,12]];

const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const clone = o => JSON.parse(JSON.stringify(o));

export function createCore(THREE, M) {
  const { Manifold, CrossSection } = M;

  // ---------- memory: Manifold objects live in WebAssembly and must be freed
  function scope() {
    const list = [];
    const s = x => { if (x && x.delete) list.push(x); return x; };
    s.free = keep => { for (const x of list) if (x !== keep) { try { x.delete(); } catch (e) {} } list.length = 0; };
    return s;
  }

  const ccw = pts => {
    let a = 0;
    for (let i = 0; i < pts.length; i++) { const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length]; a += x1 * y2 - x2 * y1; }
    return a < 0 ? pts.slice().reverse() : pts;
  };

  function heartPts(n = 64) {
    const pts = [];
    for (let i = 0; i < n; i++) {
      const t = (i / n) * Math.PI * 2;
      pts.push([16 * Math.sin(t) ** 3, 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)]);
    }
    return ccw(pts);
  }
  function starPts(points = 5, inner = 0.48) {
    const pts = [];
    for (let i = 0; i < points * 2; i++) {
      const r = i % 2 ? inner : 1, a = Math.PI / 2 + (i * Math.PI) / points;
      pts.push([r * Math.cos(a), r * Math.sin(a)]);
    }
    return ccw(pts);
  }

  function textSection(text, thick) {
    const s = scope();
    const { strokes } = layoutText(text || ' ');
    const r = thick ? 0.8 : 0.6;
    const bits = [];
    for (const line of strokes) {
      if (line.length === 1) { bits.push(s(CrossSection.circle(r, 16).translate(line[0]))); continue; }
      for (let i = 0; i < line.length - 1; i++) {
        const a = s(CrossSection.circle(r, 16).translate(line[i]));
        const b = s(CrossSection.circle(r, 16).translate(line[i + 1]));
        bits.push(s(CrossSection.hull([a, b])));
      }
    }
    if (!bits.length) { s.free(); return null; }
    const cs = CrossSection.union(bits);
    s.free();
    return cs;
  }

  // Fit a solid exactly into size [w,d,h], centred on the origin.
  function fit(m, size) {
    const s = scope();
    s(m);
    const b = m.boundingBox();
    const ext = [0, 1, 2].map(i => b.max[i] - b.min[i]);
    const c = [0, 1, 2].map(i => (b.max[i] + b.min[i]) / 2);
    const t = s(m.translate(c.map(v => -v)));
    const out = t.scale(size.map((v, i) => (ext[i] > 1e-9 ? v / ext[i] : 1)));
    s.free();
    return out;
  }

  function buildLeaf(p) {
    const [w, d, h] = p.size;
    const s = scope();
    let m;
    const seg = Math.max(24, Math.min(96, Math.round(Math.max(w, d) * 1.6)));
    switch (p.kind) {
      case 'box': m = Manifold.cube([w, d, h], true); break;
      case 'cylinder': m = s(Manifold.cylinder(h, 1, 1, seg, true)).scale([w / 2, d / 2, 1]); break;
      case 'hexagon': m = fit(s(Manifold.cylinder(h, 1, 1, 6, true)), [w, d, h]); break;
      case 'sphere': m = s(Manifold.sphere(1, seg)).scale([w / 2, d / 2, h / 2]); break;
      case 'cone': m = fit(s(Manifold.cylinder(h, 1, 0, seg, true)), [w, d, h]); break;
      case 'pyramid': m = fit(s(s(Manifold.cylinder(1, 1, 0, 4, true)).rotate([0, 0, 45])), [w, d, h]); break;
      case 'dome': {
        const sp = s(Manifold.sphere(1, seg));
        const half = s(sp.trimByPlane([0, 0, 1], 0));
        m = fit(half, [w, d, h]); break;
      }
      case 'tube': {
        const wall = Math.min(p.wall || 2, Math.min(w, d) / 2 - 0.2);
        const outer = s(Manifold.cylinder(h, 1, 1, seg, true)).scale([w / 2, d / 2, 1]);
        const inner = s(Manifold.cylinder(h + 2, 1, 1, seg, true)).scale([w / 2 - wall, d / 2 - wall, 1]);
        m = s(outer).subtract(inner); break;
      }
      case 'ring': {
        const t = Math.min(h, w / 2 - 0.5) / 2;
        const R = w / 2 - t;
        const tor = s(s(CrossSection.circle(t, 24).translate([R, 0])).revolve(seg));
        m = fit(tor, [w, d, h]); break;
      }
      case 'wedge': {
        const tri = s(CrossSection([[ -w / 2, -h / 2], [w / 2, -h / 2], [-w / 2, h / 2]]));
        m = s(tri.extrude(d, 0, 0, [1, 1], true)).rotate([90, 0, 0]);
        m = fit(s(m), [w, d, h]); break;
      }
      case 'star': m = fit(s(s(CrossSection(starPts())).extrude(1)), [w, d, h]); break;
      case 'heart': m = fit(s(s(CrossSection(heartPts())).extrude(1)), [w, d, h]); break;
      case 'dolphin': m = fit(s(s(CrossSection(ccw(DOLPHIN))).extrude(1)), [w, d, h]); break;
      case 'text': {
        const cs = textSection(p.text, p.thick);
        if (!cs) { m = Manifold.cube([w, d, h], true); break; }
        s(cs);
        m = fit(s(cs.extrude(1)), [w, d, h]); break;
      }
      default: m = Manifold.cube([w, d, h], true);
    }
    s.free(m);
    return m;
  }

  // ---------- part transforms
  const tmpM = new THREE.Matrix4();
  function matrixOf(p, out = new THREE.Matrix4()) {
    return out.compose(new THREE.Vector3(...p.pos), new THREE.Quaternion(...p.quat), new THREE.Vector3(p.mirror ? -1 : 1, 1, 1));
  }

  // Local geometry cache (shape at its size, centred, before turning/moving).
  const cache = new Map();
  const CACHE_MAX = 160;
  function geoKey(p) {
    if (p.kind !== 'group') return JSON.stringify([p.kind, p.size.map(v => round(v, 3)), p.text || '', !!p.thick, p.wall || 0]);
    return 'g' + JSON.stringify([p.size.map(v => round(v, 3)), p.base, p.children.map(c => [geoKey(c), c.pos, c.quat, !!c.mirror, !!c.hole])]);
  }
  function localGeo(p) {
    const k = geoKey(p);
    let m = cache.get(k);
    if (m) { cache.delete(k); cache.set(k, m); return m; }
    m = p.kind === 'group' ? buildGroup(p) : buildLeaf(p);
    cache.set(k, m);
    while (cache.size > CACHE_MAX) {
      const first = cache.keys().next().value;
      try { cache.get(first).delete(); } catch (e) {}
      cache.delete(first);
    }
    return m;
  }
  function placed(p) { // new Manifold in the parent's frame; caller frees
    return localGeo(p).transform(Array.from(matrixOf(p, tmpM).elements));
  }
  function booleanOf(children) {
    const s = scope();
    const solids = children.filter(c => !c.hole).map(c => s(placed(c)));
    const holes = children.filter(c => c.hole).map(c => s(placed(c)));
    let out;
    if (!solids.length) out = Manifold.cube([0.001, 0.001, 0.001], true).translate([0, 0, -1000]).trimByPlane([0, 0, 1], 0);
    else {
      const u = solids.length === 1 ? solids[0] : s(Manifold.union(solids));
      out = holes.length ? u.subtract(holes.length === 1 ? holes[0] : s(Manifold.union(holes))) : (u === solids[0] ? u.translate([0, 0, 0]) : u);
    }
    s.free(out);
    return out;
  }
  function buildGroup(g) {
    const s = scope();
    const raw = s(booleanOf(g.children));
    const k = g.base.map((b, i) => (b > 1e-6 ? g.size[i] / b : 1));
    const out = raw.scale(k);
    s.free(out);
    return out;
  }

  function worldBox(p) {
    const m = placed(p);
    const b = m.boundingBox();
    m.delete();
    return b;
  }

  // ---------- the design: a list of steps, replayed into parts
  function findIdx(parts, id) { return parts.findIndex(p => p.id === id); }
  function applyStep(parts, st) {
    switch (st.op) {
      case 'add': parts.push(clone(st.part)); break;
      case 'set':
        for (const [id, patch] of Object.entries(st.patches)) {
          const i = findIdx(parts, id);
          if (i >= 0) parts[i] = { ...parts[i], ...clone(patch) };
        }
        break;
      case 'del': for (const id of st.ids) { const i = findIdx(parts, id); if (i >= 0) parts.splice(i, 1); } break;
      case 'group': {
        const at = Math.min(...st.ids.map(id => findIdx(parts, id)).filter(i => i >= 0));
        for (const id of st.ids) { const i = findIdx(parts, id); if (i >= 0) parts.splice(i, 1); }
        parts.splice(Math.max(0, Math.min(at, parts.length)), 0, clone(st.group));
        break;
      }
      case 'multi': for (const x of st.steps) applyStep(parts, x); break;
      case 'ungroup': {
        const i = findIdx(parts, st.id);
        if (i >= 0) parts.splice(i, 1, ...clone(st.children));
        break;
      }
    }
    return parts;
  }
  const replay = (steps) => steps.reduce(applyStep, []);

  function newPart(kind, id, extra = {}) {
    const sh = SHAPE_BY_KIND[kind];
    const p = { id, kind, size: sh.size.slice(), pos: [0, 0, sh.size[2] / 2], quat: [0, 0, 0, 1], mirror: false, hole: false, color: COLORS[0], ...extra };
    if (kind === 'text') {
      p.text = extra.text || 'HI';
      p.thick = !!extra.thick;
      p.size = extra.size || textSize(p.text, 12, 3);
      p.pos = extra.pos || [0, 0, p.size[2] / 2];
    }
    return p;
  }
  function textSize(text, letterH, h) { // keep letters letterH tall
    const { width } = layoutText(text || ' ');
    const r = 0.6;
    const gw = Math.max(1, width + 2 * r), gh = 6 + 2 * r;
    return [round(letterH * gw / gh, 1), letterH, h];
  }

  function makeGroup(parts, id) {
    const kids = clone(parts);
    const raw = booleanOf(kids);
    const b = raw.boundingBox();
    raw.delete();
    const c = [0, 1, 2].map(i => (b.min[i] + b.max[i]) / 2);
    const base = [0, 1, 2].map(i => Math.max(0.01, b.max[i] - b.min[i]));
    for (const k of kids) k.pos = k.pos.map((v, i) => v - c[i]);
    const firstSolid = kids.find(k => !k.hole) || kids[0];
    return { id, kind: 'group', children: kids, base, size: base.slice(), pos: c, quat: [0, 0, 0, 1], mirror: false, hole: kids.every(k => k.hole), color: firstSolid.color };
  }

  function ungroupChildren(g) {
    const G = matrixOf(g);
    const S = new THREE.Matrix4().makeScale(...g.base.map((b, i) => (b > 1e-6 ? g.size[i] / b : 1)));
    return g.children.map(c => {
      const W = new THREE.Matrix4().multiplyMatrices(G, S).multiply(matrixOf(c));
      const pos = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
      W.decompose(pos, q, sc);
      const neg = sc.x * sc.y * sc.z < 0;
      const out = clone(c);
      out.pos = pos.toArray().map(v => round(v, 3));
      out.quat = q.toArray();
      const k = [Math.abs(sc.x), Math.abs(sc.y), Math.abs(sc.z)];
      out.size = out.size.map((v, i) => round(v * k[i], 3));
      if (out.kind === 'group') out.base = out.base.slice();
      out.mirror = neg;
      if (g.hole) out.hole = true;
      return out;
    });
  }

  // ---------- the whole printable model
  // Solids and groups are joined. Holes that are not grouped don't cut.
  // Anything below the plate is cut off flat, as a slicer would.
  function designSolid(parts) {
    const s = scope();
    const solids = parts.filter(p => !p.hole).map(p => s(placed(p)));
    if (!solids.length) { s.free(); return null; }
    const u = solids.length === 1 ? solids[0] : s(Manifold.union(solids));
    const out = u.trimByPlane([0, 0, 1], 0);
    s.free(out);
    if (out.isEmpty()) { out.delete(); return null; }
    return out;
  }

  // Manifold -> plain arrays (positions, indices)
  function meshArrays(m) {
    const mesh = m.getMesh();
    const np = mesh.numProp;
    const pos = new Float32Array(mesh.numVert * 3);
    for (let i = 0; i < mesh.numVert; i++) { pos[3 * i] = mesh.vertProperties[np * i]; pos[3 * i + 1] = mesh.vertProperties[np * i + 1]; pos[3 * i + 2] = mesh.vertProperties[np * i + 2]; }
    return { pos, idx: mesh.triVerts };
  }
  function toGeometry(m) {
    const { pos, idx } = meshArrays(m);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1));
    const ng = g.toNonIndexed();
    ng.computeVertexNormals();
    g.dispose();
    return ng;
  }

  // ---------- print check
  const box3 = (min, max) => ({ min: min.slice(), max: max.slice() });
  function boxesTouch(a, b, pad = 0) {
    for (let i = 0; i < 3; i++) if (a.max[i] < b.min[i] - pad || b.max[i] < a.min[i] - pad) return false;
    return true;
  }
  function pointInPoly(x, y, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function distToPoly(x, y, poly) {
    let best = Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [x1, y1] = poly[j], [x2, y2] = poly[i];
      const dx = x2 - x1, dy = y2 - y1, L = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / L));
      best = Math.min(best, Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy)));
    }
    return best;
  }
  function centreOfMass(pos, idx) {
    let V = 0, cx = 0, cy = 0, cz = 0;
    for (let t = 0; t < idx.length; t += 3) {
      const a = 3 * idx[t], b = 3 * idx[t + 1], c = 3 * idx[t + 2];
      const ax = pos[a], ay = pos[a + 1], az = pos[a + 2], bx = pos[b], by = pos[b + 1], bz = pos[b + 2], qx = pos[c], qy = pos[c + 1], qz = pos[c + 2];
      const v = (ax * (by * qz - bz * qy) - ay * (bx * qz - bz * qx) + az * (bx * qy - by * qx)) / 6;
      V += v; cx += v * (ax + bx + qx) / 4; cy += v * (ay + by + qy) / 4; cz += v * (az + bz + qz) / 4;
    }
    return V ? [cx / V, cy / V, cz / V] : [0, 0, 0];
  }
  function leaves(parts, out = []) {
    for (const p of parts) out.push(p);
    return out;
  }

  const fmtTime = h => (h < 1 ? Math.max(5, Math.round(h * 60 / 5) * 5) + ' min' : Math.floor(h) + ' h ' + Math.round((h % 1) * 60) + ' min');

  // The checks. Each returns { id, name, level: 'ok'|'yellow'|'red', title, why, fix?, region? }
  function printCheck(parts, settings) {
    const st = { ...DEFAULT_SETTINGS, ...settings };
    const res = { checks: [], solid: null, stats: null };
    const add = (id, name, level, title, why, extra = {}) => res.checks.push({ id, name, level, title, why, ...extra });
    if (!parts.length) { res.empty = true; return res; }
    const s = scope();
    const solid = designSolid(parts);
    const looseHoles = parts.filter(p => p.hole);
    if (!solid) {
      res.empty = true;
      res.onlyHoles = looseHoles.length > 0;
      s.free();
      return res;
    }
    s(solid);
    const nozzle = st.nozzle, layer = st.layer;
    const bb = solid.boundingBox();
    const ext = [0, 1, 2].map(i => bb.max[i] - bb.min[i]);
    const { pos, idx } = meshArrays(solid);

    // 1 closed solid
    const ok = solid.status() === 'NoError' && solid.volume() > 0.001;
    add('closed', 'Closed solid', ok ? 'ok' : 'red', ok ? 'The skin is closed all round' : 'There is a gap in the skin',
      ok ? 'The printer can tell inside from outside.' : "The printer can't tell inside from outside, so it can't fill it.");

    // 2 holes that are not grouped
    if (looseHoles.length) {
      const hb = looseHoles.map(worldBox);
      add('holes', 'Holes cut', 'yellow', looseHoles.length === 1 ? 'A hole is not cutting yet' : looseHoles.length + ' holes are not cutting yet',
        'A hole only cuts when you group it with the shape it goes into. Right now it is ignored when printing.',
        { fix: { id: 'groupHoles', label: 'Group them' }, region: { boxes: hb } });
    } else add('holes', 'Holes cut', 'ok', 'Every hole is cutting', 'Grouped holes cut through the shapes they touch.');

    // 3 fits the printer
    const bed = st.bed, margin = 5;
    const over = [0, 1, 2].map(i => ext[i] - bed[i]);
    const dims = ['wide', 'deep', 'tall'];
    if (over.some(v => v > 0.01)) {
      const i = over.indexOf(Math.max(...over));
      add('fits', 'Fits the printer', 'red', "It's too big for the printer",
        `It is ${Math.round(ext[i])} mm ${dims[i]}, but the printer is only ${bed[i]} mm ${dims[i]}.`,
        { fix: { id: 'shrinkFit', label: 'Shrink to fit' }, region: { boxes: [box3(bb.min, bb.max)] } });
    } else if ([0, 1].some(i => ext[i] > bed[i] - 2 * margin) || ext[2] > bed[2] - margin) {
      add('fits', 'Fits the printer', 'yellow', 'It only just fits', 'It is very close to the edge of the printer. Making it a little smaller gives room to spare.',
        { fix: { id: 'shrinkFit', label: 'Make a bit smaller' }, region: { boxes: [box3(bb.min, bb.max)] } });
    } else add('fits', 'Fits the printer', 'ok', 'It fits the printer', `It is ${Math.round(ext[0])} × ${Math.round(ext[1])} × ${Math.round(ext[2])} mm.`);

    // 4 floating parts
    const pieces = solid.decompose().map(x => s(x));
    // pieces that only touch face to face (a shape set right on top of another) still hold each other up
    const pbs = pieces.map(pc => pc.boundingBox());
    const touching = (i, j) => {
      const A = pbs[i], B = pbs[j], g = 0.06;
      for (let d = 0; d < 3; d++) if (A.min[d] > B.max[d] + g || B.min[d] > A.max[d] + g) return false;
      const zlo = Math.max(A.min[2], B.min[2]), zhi = Math.min(A.max[2], B.max[2]);
      let a, b;
      if (zhi - zlo > 0.1) { const z = (zlo + zhi) / 2; a = s(s(pieces[i].slice(z)).offset(g, 'Miter', 10)); b = s(pieces[j].slice(z)); }
      else {
        const [lo, hi] = A.max[2] < B.max[2] ? [i, j] : [j, i];
        a = s(pieces[lo].slice(pbs[lo].max[2] - 0.03)); b = s(pieces[hi].slice(pbs[hi].min[2] + 0.03));
      }
      return s(a.intersect(b)).area() > 1e-3;
    };
    const held = pbs.map(b => b.min[2] <= layer + 0.05);
    for (let changed = true; changed;) {
      changed = false;
      for (let i = 0; i < pieces.length; i++) if (!held[i]) for (let j = 0; j < pieces.length; j++)
        if (held[j] && touching(i, j)) { held[i] = true; changed = true; break; }
    }
    const floating = pbs.filter((b, i) => !held[i]);
    const lowest = bb.min[2];
    if (lowest > layer + 0.05) {
      add('floating', 'Nothing floating', 'red', "It's floating above the plate", 'Nothing touches the plate. Printers start on the plate and build up, so it has nothing to stand on.',
        { fix: { id: 'dropAll', label: 'Drop to plate' }, region: { boxes: [box3(bb.min, bb.max)] } });
    } else if (floating.length) {
      add('floating', 'Nothing floating', 'red', floating.length === 1 ? 'A piece starts in mid-air' : floating.length + ' pieces start in mid-air',
        "That piece doesn't touch the rest or the plate. Printers can't print on air.",
        { fix: { id: 'dropFloating', label: 'Drop it down' }, region: { boxes: floating.map(b => box3(b.min, b.max)) } });
    } else add('floating', 'Nothing floating', 'ok', 'Every piece starts on the plate', 'Each part has something under it.');

    // 5 sits on the plate
    const bottom = s(solid.slice(Math.min(0.1, ext[2] / 2)));
    const contact = bottom.area();
    const footprint = s(solid.project()).area();
    const ratio = footprint > 0 ? contact / footprint : 0;
    if (lowest <= layer + 0.05) {
      if (contact < 1) add('plate', 'Sits on the plate', 'red', 'It barely touches the plate', 'Only a dot touches the plate, so it will come loose while printing.', { fix: { id: 'flatten', label: 'Flatten the bottom' }, region: { boxes: [box3([bb.min[0], bb.min[1], 0], [bb.max[0], bb.max[1], 1])] } });
      else if (ratio < 0.1 && contact < 80) add('plate', 'Sits on the plate', 'yellow', 'Only a little touches the plate',
        `Only ${Math.round(contact)} mm² touches the plate, so it may come loose while printing.`, { fix: { id: 'flatten', label: 'Flatten the bottom' }, region: { boxes: [box3([bb.min[0], bb.min[1], 0], [bb.max[0], bb.max[1], 1])] } });
      else add('plate', 'Sits on the plate', 'ok', 'It sits flat on the plate', `${Math.round(contact)} mm² touches the plate, so it will stay stuck.`);
    } else add('plate', 'Sits on the plate', 'red', "It doesn't touch the plate", 'Drop it down first.', { fix: { id: 'dropAll', label: 'Drop to plate' } });

    // 6 stands up (centre of weight over the base)
    const com = centreOfMass(pos, idx);
    let standLevel = 'ok', standWhy = 'Its weight is over its base.';
    if (contact >= 1) {
      const hull = s(bottom.hull());
      const polys = hull.toPolygons();
      const poly = polys[0] || [];
      const inside = poly.length > 2 && pointInPoly(com[0], com[1], poly);
      const edge = poly.length > 2 ? distToPoly(com[0], com[1], poly) : 0;
      const size = Math.sqrt(Math.max(1, hull.area()));
      const tall = ext[2] > 0.6 * Math.max(ext[0], ext[1]);
      if (!inside) { standLevel = 'red'; standWhy = 'Its weight is outside its base, so it will tip over.'; }
      else if (tall && edge < 0.12 * size) { standLevel = 'yellow'; standWhy = 'Its weight is close to the edge of its base, so it may wobble.'; }
    } else { standLevel = 'red'; standWhy = 'It has no base to stand on.'; }
    add('stands', 'Stands up', standLevel, standLevel === 'ok' ? 'It stands up by itself' : standLevel === 'red' ? 'It will tip over' : 'It may wobble', standWhy,
      standLevel === 'ok' ? {} : { fix: { id: 'addBase', label: 'Add a base' }, region: { point: com } });

    // 7 & 8 thin walls and tiny details, by slicing every few layers
    const H = ext[2];
    const nSlices = Math.min(60, Math.max(2, Math.ceil(H / Math.max(layer * 2, 0.6))));
    let thinRed = [], thinYellow = [], tiny = [];
    const r1 = nozzle / 2, r2 = 0.6, close = 0.5;
    // a thin spot only counts if it is still thin a little above or below it, so the very tip of a cone or dome is fine
    const lostAt = (z, r, min) => {
      if (z <= 0.02 || z >= H) return null;
      const cs = s(solid.slice(z));
      if (cs.area() <= 0) return null;
      const lost = s(cs.subtract(s(s(cs.offset(-r, 'Miter', 10)).offset(r, 'Miter', 10))));
      const la = lost.area();
      return la > Math.min(min, 0.5 * cs.area()) && la > 1e-4 ? lost.bounds() : null;
    };
    const overlapXY = (a, b) => a && b && a.min[0] <= b.max[0] + 0.5 && b.min[0] <= a.max[0] + 0.5 && a.min[1] <= b.max[1] + 0.5 && b.min[1] <= a.max[1] + 0.5;
    const persists = (z, r, min, b) => overlapXY(b, lostAt(z - 1.2, r, min)) || overlapXY(b, lostAt(z + 1.2, r, min));
    for (let k = 0; k < nSlices; k++) {
      const z = Math.min(H - 0.05, layer / 2 + (k + 0.5) * (H / nSlices));
      if (z <= 0) continue;
      const cs = s(solid.slice(z));
      const a = cs.area();
      if (a <= 0) continue;
      const b1 = lostAt(z, r1, 0.15);
      if (b1 && persists(z, r1, 0.15, b1)) { thinRed.push(box3([b1.min[0], b1.min[1], z - 0.5], [b1.max[0], b1.max[1], z + 0.5])); continue; }
      const b2 = lostAt(z, r2, 0.3);
      if (b2 && persists(z, r2, 0.3, b2)) thinYellow.push(box3([b2.min[0], b2.min[1], z - 0.5], [b2.max[0], b2.max[1], z + 0.5]));
      // gaps under 1 mm close up. Sharp inside corners fill a little too, so shave the filled bits
      // and only count a spot that is still there and big enough on its own
      const filled = s(s(s(s(cs.offset(close, 'Square')).offset(-close, 'Square')).subtract(cs)).offset(-0.15, 'Square'));
      const spots = filled.area() > 0.15 ? filled.decompose().map(x => s(x)).filter(x => x.area() > 0.15) : [];
      if (spots.length) { const b = spots.reduce((acc, x) => { const q = x.bounds(); return { min: [Math.min(acc.min[0], q.min[0]), Math.min(acc.min[1], q.min[1])], max: [Math.max(acc.max[0], q.max[0]), Math.max(acc.max[1], q.max[1])] }; }, { min: [Infinity, Infinity], max: [-Infinity, -Infinity] }); tiny.push(box3([b.min[0], b.min[1], z - 0.5], [b.max[0], b.max[1], z + 0.5])); }
    }
    const merge = list => {
      if (!list.length) return [];
      const out = [];
      for (const b of list) {
        const hit = out.find(o => boxesTouch(o, b, 1));
        if (hit) for (let i = 0; i < 3; i++) { hit.min[i] = Math.min(hit.min[i], b.min[i]); hit.max[i] = Math.max(hit.max[i], b.max[i]); }
        else out.push(box3(b.min, b.max));
      }
      return out;
    };
    if (thinRed.length) add('thin', 'Thick enough', 'red', 'Some parts are too thin',
      `Some walls are thinner than the nozzle (${nozzle} mm), so the printer will skip them.`, { fix: { id: 'thicken', label: 'Make them thicker' }, region: { boxes: merge(thinRed) } });
    else if (thinYellow.length) add('thin', 'Thick enough', 'yellow', 'Some parts are very thin',
      'Some walls are thinner than 1.2 mm. They will print, but they may snap.', { fix: { id: 'thicken', label: 'Make them thicker' }, region: { boxes: merge(thinYellow) } });
    else add('thin', 'Thick enough', 'ok', 'Walls are thick enough', `Every wall is at least ${round(2 * r2, 1)} mm thick.`);

    // tiny details: gaps that close up, very flat parts, skinny letters
    const flat = parts.filter(p => !p.hole && p.kind !== 'group' && isUpright(p) && p.size[2] < 2 * layer - 0.001);
    const skinny = parts.filter(p => p.kind === 'text' && !p.hole && textStroke(p) < 2 * nozzle);
    if (tiny.length || flat.length || skinny.length) {
      const why = skinny.length ? 'These letters are too skinny to show up. Try thick letters or bigger text.'
        : flat.length ? `Some parts are flatter than two layers (${round(2 * layer, 1)} mm), so they won't show up.`
          : 'Some gaps or holes are smaller than 1 mm. They will close up when printed.';
      add('tiny', 'Details show up', 'yellow', 'Some details are too small', why,
        { fix: skinny.length ? { id: 'biggerText', label: 'Make letters bigger' } : flat.length ? { id: 'thicken', label: 'Make them thicker' } : null,
          region: { boxes: merge([...tiny, ...flat.map(worldBox), ...skinny.map(worldBox)]) } });
    } else add('tiny', 'Details show up', 'ok', 'Details are big enough', 'Gaps, holes and letters are big enough to show up.');

    // 9 overhangs, from the faces that point down
    const lim = Math.cos(Math.PI / 4);
    let ohArea = 0;
    const ohTris = [];
    for (let t = 0; t < idx.length; t += 3) {
      const a = 3 * idx[t], b = 3 * idx[t + 1], c = 3 * idx[t + 2];
      const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
      const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const L = Math.hypot(nx, ny, nz);
      if (!L || nz / L > -lim) continue;
      if (Math.max(pos[a + 2], pos[b + 2], pos[c + 2]) < 0.3) continue;
      ohArea += L / 2;
      ohTris.push(pos[a], pos[a + 1], pos[a + 2], pos[b], pos[b + 1], pos[b + 2], pos[c], pos[c + 1], pos[c + 2]);
    }
    const ohLimit = Math.max(20, 0.01 * solid.surfaceArea());
    if (ohArea > ohLimit) {
      add('overhang', 'No big overhangs', st.supports ? 'yellow' : 'red', st.supports ? 'Some parts stick out over air' : 'Some parts stick out over air, and supports are off',
        st.supports ? 'Parts leaning out more than 45° need supports. The printer adds them, and you snap them off later.'
          : "Parts leaning out more than 45° can't print without supports, and supports are switched off.",
        { region: { tris: new Float32Array(ohTris) } });
    } else add('overhang', 'No big overhangs', 'ok', 'No big overhangs', 'Every part leans less than 45°, so no supports are needed.');

    // 10 size and time
    const V = solid.volume(), A = solid.surfaceArea();
    const shell = Math.min(V, A * nozzle * 2);
    const printed = shell + 0.15 * (V - shell);
    const grams = printed / 1000 * 1.24;
    const hours = printed / 22000 + 0.08;
    res.stats = { grams: round(grams, 0), hours: round(hours, 2), time: fmtTime(hours), size: ext.map(v => round(v, 1)) };
    const big = hours > st.hardHours || grams > st.hardGrams ? 'red' : hours > st.softHours || grams > st.softGrams ? 'yellow' : 'ok';
    add('time', 'Print time', big, big === 'ok' ? `About ${fmtTime(hours)}, ${Math.max(1, Math.round(grams))} g` : `About ${fmtTime(hours)} and ${Math.round(grams)} g`,
      big === 'ok' ? 'That is a rough guess from its size.' : big === 'red' ? 'That is more than your grown-up allows for one print.' : 'That is a long print. Making it smaller is quicker and uses less plastic.',
      big === 'ok' ? {} : { fix: { id: 'shrink80', label: 'Make it smaller' } });

    s.free();
    const order = { red: 2, yellow: 1, ok: 0 };
    res.level = res.checks.reduce((m, c) => (order[c.level] > order[m] ? c.level : m), 'ok');
    res.passed = res.checks.filter(c => c.level === 'ok').length;
    res.total = res.checks.length;
    return res;
  }
  function isUpright(p) { const q = p.quat; return Math.abs(q[0]) < 1e-6 && Math.abs(q[1]) < 1e-6; }
  function textStroke(p) { return p.size[1] / (6 + 1.2) * (p.thick ? 1.6 : 1.2); }

  // ---------- fixes: each returns a step (or null)
  function scalePatches(parts, k, about) {
    const patches = {};
    for (const p of parts) {
      patches[p.id] = {
        size: p.size.map(v => round(v * k, 2)),
        pos: [about[0] + (p.pos[0] - about[0]) * k, about[1] + (p.pos[1] - about[1]) * k, p.pos[2] * k].map(v => round(v, 2)),
      };
    }
    return patches;
  }
  function designBox(parts) {
    const s = scope();
    const all = parts.map(p => s(placed(p)));
    if (!all.length) { s.free(); return null; }
    const u = all.length === 1 ? all[0] : s(Manifold.union(all));
    const b = u.boundingBox();
    s.free();
    return b;
  }
  function runFix(id, parts, settings, check) {
    const st = { ...DEFAULT_SETTINGS, ...settings };
    const solids = parts.filter(p => !p.hole);
    switch (id) {
      case 'groupHoles': return { kind: 'groupHoles' };
      case 'shrinkFit': case 'shrink80': {
        const b = designBox(solids);
        if (!b) return null;
        const ext = [0, 1, 2].map(i => b.max[i] - b.min[i]);
        const k = id === 'shrink80' ? 0.8 : Math.min(1, ...[0, 1].map(i => (st.bed[i] - 12) / ext[i]), (st.bed[2] - 6) / ext[2]) * 0.98;
        const about = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2];
        return { op: 'set', label: id === 'shrink80' ? 'Made smaller' : 'Shrank to fit', patches: scalePatches(parts, k, about) };
      }
      case 'dropAll': {
        const b = designBox(solids);
        if (!b) return null;
        const patches = {};
        for (const p of parts) patches[p.id] = { pos: [p.pos[0], p.pos[1], round(p.pos[2] - b.min[2], 3)] };
        return { op: 'set', label: 'Dropped to plate', patches };
      }
      case 'dropFloating': {
        const patches = {};
        for (const b of check.region.boxes) {
          // move the parts that make up this floating piece down onto whatever is below
          const ids = solids.filter(p => boxesTouch(worldBox(p), b, 0.01)).map(p => p.id);
          const piece = solids.filter(p => ids.includes(p.id));
          const others = solids.filter(p => !ids.includes(p.id));
          let floor = 0;
          for (const o of others) {
            const ob = worldBox(o);
            if (ob.max[2] <= b.min[2] + 0.01 && ob.max[0] > b.min[0] && ob.min[0] < b.max[0] && ob.max[1] > b.min[1] && ob.min[1] < b.max[1]) floor = Math.max(floor, ob.max[2] - 0.5);
          }
          const dz = b.min[2] - Math.max(0, floor);
          for (const p of piece) patches[p.id] = { pos: [p.pos[0], p.pos[1], round(p.pos[2] - dz, 3)] };
        }
        return { op: 'set', label: 'Dropped a floating piece', patches };
      }
      case 'flatten': {
        const b = designBox(solids);
        if (!b) return null;
        const h = b.max[2] - b.min[2];
        const sink = round(Math.min(4, Math.max(1, h * 0.12)), 1);
        const patches = {};
        for (const p of parts) patches[p.id] = { pos: [p.pos[0], p.pos[1], round(p.pos[2] - b.min[2] - sink, 3)] };
        return { op: 'set', label: 'Flattened the bottom', patches };
      }
      case 'addBase': return { kind: 'addBase' };
      case 'thicken': {
        const patches = {};
        const boxes = check.region?.boxes || [];
        for (const p of solids) {
          if (p.kind === 'group') continue;
          if (boxes.length && !boxes.some(b => boxesTouch(worldBox(p), b, 0.5))) continue;
          const sz = p.size.slice();
          let changed = false;
          for (let i = 0; i < 3; i++) if (sz[i] < 1.6) { sz[i] = 1.6; changed = true; }
          if (p.kind === 'text' && textStroke(p) < 1.2) { const k = 1.2 / textStroke(p); sz[0] *= k; sz[1] *= k; changed = true; }
          if (changed) patches[p.id] = { size: sz.map(v => round(v, 2)), pos: keepBottom(p, sz) };
        }
        return Object.keys(patches).length ? { op: 'set', label: 'Made thin parts thicker', patches } : null;
      }
      case 'biggerText': {
        const patches = {};
        for (const p of solids) if (p.kind === 'text' && textStroke(p) < 1.0) {
          const k = 1.0 / textStroke(p);
          const sz = [p.size[0] * k, p.size[1] * k, p.size[2]].map(v => round(v, 2));
          patches[p.id] = { size: sz };
        }
        return Object.keys(patches).length ? { op: 'set', label: 'Made letters bigger', patches } : null;
      }
    }
    return null;
  }
  // when a part changes size, keep its bottom where it was
  function keepBottom(p, newSize) {
    const before = worldBox(p);
    const after = worldBox({ ...p, size: newSize });
    return [p.pos[0], p.pos[1], round(p.pos[2] + (before.min[2] - after.min[2]), 3)];
  }

  // ---------- export
  function stlBinary(m) {
    const { pos, idx } = meshArrays(m);
    const n = idx.length / 3;
    const buf = new ArrayBuffer(84 + n * 50);
    const dv = new DataView(buf);
    const head = 'Splash Studio STL, units mm';
    for (let i = 0; i < head.length; i++) dv.setUint8(i, head.charCodeAt(i));
    dv.setUint32(80, n, true);
    let o = 84;
    for (let t = 0; t < n; t++) {
      const a = 3 * idx[3 * t], b = 3 * idx[3 * t + 1], c = 3 * idx[3 * t + 2];
      const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
      const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const L = Math.hypot(nx, ny, nz) || 1;
      for (const v of [nx / L, ny / L, nz / L]) { dv.setFloat32(o, v, true); o += 4; }
      for (const k of [a, b, c]) for (let j = 0; j < 3; j++) { dv.setFloat32(o, pos[k + j], true); o += 4; }
      dv.setUint16(o, 0, true); o += 2;
    }
    return new Uint8Array(buf);
  }
  function crc32(bytes) {
    let c, crc = 0xffffffff;
    for (let n = 0; n < bytes.length; n++) {
      c = (crc ^ bytes[n]) & 0xff;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crc = (crc >>> 8) ^ c;
    }
    return (crc ^ 0xffffffff) >>> 0;
  }
  function zipStore(files) { // [{name, data:Uint8Array}] -> Uint8Array, no compression
    const enc = new TextEncoder();
    const chunks = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(8, 0, true);
      h.setUint32(14, crc, true); h.setUint32(18, size, true); h.setUint32(22, size, true); h.setUint16(26, name.length, true);
      chunks.push(new Uint8Array(h.buffer), name, f.data);
      const cdir = new DataView(new ArrayBuffer(46));
      cdir.setUint32(0, 0x02014b50, true); cdir.setUint16(4, 20, true); cdir.setUint16(6, 20, true);
      cdir.setUint32(16, crc, true); cdir.setUint32(20, size, true); cdir.setUint32(24, size, true);
      cdir.setUint16(28, name.length, true); cdir.setUint32(42, offset, true);
      central.push(new Uint8Array(cdir.buffer), name);
      offset += 30 + name.length + size;
    }
    const cSize = central.reduce((a, b) => a + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cSize, true); end.setUint32(16, offset, true);
    const all = [...chunks, ...central, new Uint8Array(end.buffer)];
    const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
    let o = 0;
    for (const a of all) { out.set(a, o); o += a.length; }
    return out;
  }
  function threeMF(m, name, color) {
    const { pos, idx } = meshArrays(m);
    const v = [], t = [];
    for (let i = 0; i < pos.length; i += 3) v.push(`<vertex x="${round(pos[i], 4)}" y="${round(pos[i + 1], 4)}" z="${round(pos[i + 2], 4)}"/>`);
    for (let i = 0; i < idx.length; i += 3) t.push(`<triangle v1="${idx[i]}" v2="${idx[i + 1]}" v3="${idx[i + 2]}"/>`);
    const safe = String(name || 'design').replace(/[<>&"']/g, '');
    const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<metadata name="Title">${safe}</metadata><metadata name="Application">Splash Studio</metadata>
<resources><basematerials id="1"><base name="colour" displaycolor="${(color || '#2f8fe0').toUpperCase()}FF"/></basematerials>
<object id="2" type="model" pid="1" pindex="0" name="${safe}"><mesh><vertices>${v.join('')}</vertices><triangles>${t.join('')}</triangles></mesh></object></resources>
<build><item objectid="2"/></build></model>`;
    const enc = new TextEncoder();
    return zipStore([
      { name: '[Content_Types].xml', data: enc.encode('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>') },
      { name: '_rels/.rels', data: enc.encode('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>') },
      { name: '3D/3dmodel.model', data: enc.encode(model) },
    ]);
  }

  return {
    Manifold, CrossSection, scope, replay, applyStep, newPart, textSize, makeGroup, ungroupChildren,
    localGeo, placed, worldBox, designSolid, designBox, toGeometry, meshArrays, matrixOf, printCheck, runFix, keepBottom,
    stlBinary, threeMF, boxesTouch, textStroke, geoKey, clone, round,
  };
}
