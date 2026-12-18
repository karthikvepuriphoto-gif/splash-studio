// Splash Studio content: lessons, starter ideas and "real CAD" cards.
// Each lesson step has a check(ctx) that the app runs after every change.
// ctx = { parts, sel, ev(name), check (print check result), box(part) }

const Q_TIP_X = [Math.SQRT1_2, 0, 0, Math.SQRT1_2]; // turned 90° so it points at the viewer
const qz = deg => { const a = (deg * Math.PI) / 360; return [0, 0, Math.sin(a), Math.cos(a)]; };
const ORANGE = '#ff9a3c';

// ---------- helpers for checks
const kind = (ctx, k) => ctx.parts.filter(p => p.kind === k);
const holes = ctx => ctx.parts.filter(p => p.hole);
const solidsOf = ctx => ctx.parts.filter(p => !p.hole);
const allLeaves = parts => parts.flatMap(p => (p.kind === 'group' ? [p, ...allLeaves(p.children)] : [p]));
const groupWith = (ctx, test) => ctx.parts.find(p => p.kind === 'group' && test(allLeaves(p.children)));
const centre = b => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
const notRed = ctx => ctx.check && !ctx.check.empty && ctx.check.level !== 'red';
const green = ctx => ctx.check && !ctx.check.empty && ctx.check.level === 'ok';
const insideXY = (a, b, pad = 0) => a.min[0] >= b.min[0] - pad && a.max[0] <= b.max[0] + pad && a.min[1] >= b.min[1] - pad && a.max[1] <= b.max[1] + pad;

function stacked(ctx) {
  const sp = kind(ctx, 'sphere').map(p => ({ p, b: ctx.box(p) }));
  for (const lo of sp) for (const hi of sp) {
    if (lo === hi) continue;
    const cl = centre(lo.b), ch = centre(hi.b);
    const r = (lo.b.max[0] - lo.b.min[0]) / 2;
    if (ch[2] > cl[2] && hi.b.min[2] > lo.b.min[2] + r && hi.b.min[2] < lo.b.max[2] + 1 && Math.hypot(ch[0] - cl[0], ch[1] - cl[1]) < r * 0.6) return true;
  }
  return false;
}

export const LESSONS = [
  {
    id: 'look', level: 1, title: 'Look around', blurb: 'Spin the view, add a box, move it and make it bigger.',
    steps: [
      { say: "Hi, I'm Splash! Put one finger on an empty spot and slide it to spin around.", hint: 'Touch the empty water around the plate, then slide.', check: ctx => ctx.ev('orbit') },
      { say: 'Now pinch with two fingers to zoom in and out.', hint: 'On a computer, roll the mouse wheel.', check: ctx => ctx.ev('zoom') },
      { say: 'Tap Box in the shapes on the left to add one.', hint: 'The shapes are in the list on the left.', check: ctx => kind(ctx, 'box').length > 0 },
      { say: 'Drag the box with your finger to move it somewhere new.', hint: 'Press on the box itself, then slide.', check: ctx => ctx.ev('move') },
      { say: 'Make it taller. Tap the + next to Tall a few times.', hint: 'Tap the box first, then look on the right.', check: ctx => kind(ctx, 'box').some(p => p.size[2] >= 30) },
      { say: 'Pick a colour for it from the colour dots.', hint: 'The colour dots are under the size buttons.', check: ctx => ctx.ev('color') },
    ],
    done: 'You can look around, add shapes, move them and size them. That is the start of every design!',
    cad: 'In Fusion you spin the view with the cube in the top corner, or by holding Shift and the middle mouse button. New shapes come from Create, then Box, Cylinder or Sphere. Sizes are in millimetres, just like here.',
  },
  {
    id: 'snowman', level: 1, title: 'Stack a snowman', blurb: 'Stack shapes on top of each other and read the print bar.',
    steps: [
      { say: "Let's build a snowman. Add a Sphere for the body.", hint: 'Sphere is the round ball in the shape list.', check: ctx => kind(ctx, 'sphere').length > 0 },
      { say: 'Add another Sphere and make it smaller for the head. Use the − buttons.', hint: 'Turn on Keep shape so it stays round while you shrink it.', check: ctx => { const s = kind(ctx, 'sphere').map(p => p.size[0]); return s.length >= 2 && Math.min(...s) < Math.max(...s) - 3; } },
      { say: 'Put the small sphere on top of the big one. Drag it over, then tap Lift.', hint: 'Lift moves it up. Make it sink a little into the body so they join.', check: stacked },
      { say: 'Add a Cone for a carrot nose and make it orange.', hint: 'Use the turn buttons to point it forward.', check: ctx => kind(ctx, 'cone').some(p => p.color === ORANGE) },
      { say: 'Look at the print bar at the bottom. Get it to yellow or green.', hint: 'Tap the bar to see what each colour means. Yellow is OK for a snowman.', check: notRed },
    ],
    done: 'Yellow means it will print, but the printer adds supports under the round parts. You snap them off after.',
    cad: 'In Fusion you move a shape with Modify, then Move. You can type exact numbers there, just like the size boxes here.',
  },
  {
    id: 'rocket', level: 1, title: 'Fix the wobbly rocket', blurb: 'A rocket that won\u2019t print. Use the print check to fix it.',
    setup: 'rocketBroken',
    steps: [
      { say: "This rocket won't print. The bar is red! Tap the print bar to see why.", hint: 'The print bar is the coloured strip near the bottom.', check: ctx => ctx.ev('openCheck') },
      { say: "It's too tall for the printer. Tap Fix next to that problem.", hint: 'Look for "too big" in the list, then tap its Fix button.', check: ctx => ctx.check?.checks?.find(c => c.id === 'fits')?.level !== 'red' },
      { say: 'The antenna is too thin to print. Fix that too.', hint: 'Tap Show me to see where the thin part is.', check: ctx => ctx.check?.checks?.find(c => c.id === 'thin')?.level !== 'red' },
      { say: 'Keep fixing until the bar turns green!', hint: 'Each problem says why it matters. Some have a Fix button, some you fix by moving shapes.', check: green },
    ],
    done: 'Green means ready to print. Every real designer checks a design like this before printing.',
    cad: 'Fusion sends designs to a slicer program, which shows supports and thin walls before printing. It is the same idea as this print check.',
  },
  {
    id: 'keychain', level: 2, title: 'Dolphin keychain', blurb: 'Cut a hole with a hole shape, then group.',
    steps: [
      { say: 'Add a Dolphin from the shape list.', hint: 'It is near the bottom of the shapes.', check: ctx => kind(ctx, 'dolphin').length > 0 || !!groupWith(ctx, l => l.some(p => p.kind === 'dolphin')) },
      { say: 'Add a Cylinder, then tap Hole to turn it into a hole.', hint: 'Hole is at the top of the shape settings on the right.', check: ctx => holes(ctx).length > 0 || !!groupWith(ctx, l => l.some(p => p.hole)) },
      { say: 'Make the hole small, about 4 mm, and move it onto the dolphin\u2019s body near the tail.', hint: 'Keep shape helps. Leave plastic all the way round the hole.', check: ctx => {
        const d = kind(ctx, 'dolphin')[0]; const h = holes(ctx).find(p => p.size[0] <= 8);
        if (!d || !h) return !!groupWith(ctx, l => l.some(p => p.kind === 'dolphin') && l.some(p => p.hole));
        return insideXY(ctx.box(h), ctx.box(d)); } },
      { say: 'Tap Pick many, pick the dolphin and the hole, then tap Group. Now the hole cuts!', hint: 'Pick many is in the bar at the top.', check: ctx => !!groupWith(ctx, l => l.some(p => p.kind === 'dolphin') && l.some(p => p.hole)) },
      { say: 'Get the print bar to green.', hint: 'If the hole is too near the edge, the wall gets thin. Move it in or make it smaller.', check: green },
      { say: 'Tap Save for printer to get your file.', hint: 'The button is at the right end of the print bar.', check: ctx => ctx.ev('export') },
    ],
    done: 'You made a real keychain! A hole shape plus Group is how you cut anything.',
    cad: 'In Fusion this is Modify, then Combine, with the Cut option. The Target Body is the dolphin and the Tool Body is the cylinder.',
  },
  {
    id: 'cup', level: 2, title: 'Pencil cup', blurb: 'Use a big hole and Line up to hollow out a cup.',
    steps: [
      { say: 'Add a Cylinder and make it 70 wide, 70 deep and 90 tall.', hint: 'Tap a size number to type it.', check: ctx => solidsOf(ctx).some(p => (p.kind === 'cylinder' || p.kind === 'box' || p.kind === 'hexagon') && p.size[0] >= 55 && p.size[1] >= 55 && p.size[2] >= 60) || !!groupWith(ctx, l => l.some(p => p.hole)) },
      { say: 'Add another Cylinder, make it a Hole, and make it 62 wide, 62 deep and 90 tall.', hint: 'The hole must be a bit smaller than the cup so walls are left.', check: ctx => holes(ctx).some(p => p.size[0] >= 40 && p.size[0] <= 66) || !!groupWith(ctx, l => l.some(p => p.hole)) },
      { say: 'Lift the hole 3 mm so the cup has a floor.', hint: 'Tap Lift three times.', check: ctx => { const h = holes(ctx).find(p => p.size[0] >= 40); if (!h) return !!groupWith(ctx, l => l.some(p => p.hole)); const z = ctx.box(h).min[2]; return z >= 1.5 && z <= 10; } },
      { say: 'Tap Pick many, pick both, then tap Middles under Line up.', hint: 'This puts the hole right in the centre.', check: ctx => {
        const h = holes(ctx).find(p => p.size[0] >= 40); const c = solidsOf(ctx).find(p => p.size[0] >= 55);
        if (!h || !c) return !!groupWith(ctx, l => l.some(p => p.hole));
        const a = centre(ctx.box(h)), b = centre(ctx.box(c)); return Math.hypot(a[0] - b[0], a[1] - b[1]) < 1.2; } },
      { say: 'Now Group them to cut the hole.', hint: 'Group is next to Line up.', check: ctx => !!groupWith(ctx, l => l.some(p => p.hole)) },
      { say: 'Get the print bar to green.', hint: 'Walls thinner than 1.2 mm can snap. Make the hole a bit smaller if needed.', check: green },
    ],
    done: 'A cup is a solid with a big hole inside it. That trick makes boxes, pots and holders too.',
    cad: 'Fusion has a quicker way: Modify, then Shell, hollows out a solid and leaves walls as thick as you choose.',
  },
  {
    id: 'nameplate', level: 2, title: 'Name plate', blurb: 'Put raised letters on a plate.',
    steps: [
      { say: 'Add a Box and make it 100 wide, 30 deep and 4 tall.', hint: 'Tap a size number to type it.', check: ctx => solidsOf(ctx).some(p => p.kind === 'box' && p.size[0] >= 70 && p.size[2] <= 8) || !!groupWith(ctx, l => l.some(p => p.kind === 'text')) },
      { say: 'Add Text and type your name in the box on the right.', hint: 'Turn on Thick letters so they print well.', check: ctx => allLeaves(ctx.parts).some(p => p.kind === 'text' && p.text && p.text.trim().toUpperCase() !== 'HI') },
      { say: 'Lift the text 4 mm so it sits on top of the plate.', hint: 'Tap Lift four times.', check: ctx => { const t = kind(ctx, 'text')[0]; if (!t) return !!groupWith(ctx, l => l.some(p => p.kind === 'text')); return ctx.box(t).min[2] >= 3; } },
      { say: 'Pick both and tap Middles under Line up.', hint: 'Pick many is in the bar at the top.', check: ctx => {
        const t = kind(ctx, 'text')[0]; const b = kind(ctx, 'box').find(p => p.size[0] >= 70);
        if (!t || !b) return !!groupWith(ctx, l => l.some(p => p.kind === 'text'));
        const a = centre(ctx.box(t)), c = centre(ctx.box(b)); return Math.hypot(a[0] - c[0], a[1] - c[1]) < 2; } },
      { say: 'Group them, then get the print bar to green.', hint: 'Thin letters can be too skinny. Bigger text or Thick letters help.', check: ctx => !!groupWith(ctx, l => l.some(p => p.kind === 'text')) && green(ctx) },
    ],
    done: 'Raised letters on a plate: you can make door signs, labels and badges now.',
    cad: 'In Fusion you start a sketch with Create, then Create Sketch, add words with Text, then Extrude them to make them 3D.',
  },
];

// ---------- starter designs (built with the core)
function P(C, nid, k, o = {}) { return C.newPart(k, nid(), o); }

export const IDEAS = [
  { id: 'keychain', title: 'Dolphin keychain', blurb: 'A dolphin with a hole for a key ring.',
    build: (C, nid) => [C.makeGroup([P(C, nid, 'dolphin', { pos: [0, 0, 2.5], color: '#2f8fe0' }), P(C, nid, 'cylinder', { size: [4, 4, 7], pos: [-9.2, -1.4, 2.5], hole: true })], nid())] },
  { id: 'snowman', title: 'Snowman', blurb: 'Three balls, a carrot nose and a flat bottom.',
    build: (C, nid) => [
      P(C, nid, 'sphere', { size: [40, 40, 40], pos: [0, 0, 16], color: '#f4f4f4' }),
      P(C, nid, 'sphere', { size: [30, 30, 30], pos: [0, 0, 46], color: '#f4f4f4' }),
      P(C, nid, 'sphere', { size: [20, 20, 20], pos: [0, 0, 67], color: '#f4f4f4' }),
      P(C, nid, 'cone', { size: [5, 5, 10], pos: [0, -13, 67], quat: Q_TIP_X, color: ORANGE }),
    ] },
  { id: 'cup', title: 'Pencil cup', blurb: 'A cup with a 3 mm floor and 4 mm walls.',
    build: (C, nid) => [C.makeGroup([P(C, nid, 'cylinder', { size: [70, 70, 90], pos: [0, 0, 45], color: '#3ccf8e' }), P(C, nid, 'cylinder', { size: [62, 62, 90], pos: [0, 0, 48], hole: true })], nid())] },
  { id: 'nameplate', title: 'Name plate', blurb: 'Raised letters on a flat plate. Change the word!',
    build: (C, nid) => {
      const sz = C.textSize('SPLASH', 16, 3);
      return [C.makeGroup([P(C, nid, 'box', { size: [100, 30, 4], pos: [0, 0, 2], color: '#ffc93c' }), P(C, nid, 'text', { text: 'SPLASH', thick: true, size: sz, pos: [0, 0, 5.5], color: '#ffc93c' })], nid())];
    } },
  { id: 'rocket', title: 'Rocket', blurb: 'A rocket that stands on four fins.',
    build: (C, nid) => {
      const fins = [0, 90, 180, 270].map(a => {
        const r = (a * Math.PI) / 180;
        return P(C, nid, 'wedge', { size: [14, 3, 30], pos: [18 * Math.cos(r), 18 * Math.sin(r), 15], quat: qz(a), color: '#ff6b5b' });
      });
      return [P(C, nid, 'cylinder', { size: [24, 24, 80], pos: [0, 0, 40], color: '#f4f4f4' }), P(C, nid, 'cone', { size: [24, 24, 24], pos: [0, 0, 92], color: '#ff6b5b' }), ...fins];
    } },
  { id: 'robot', title: 'Robot buddy', blurb: 'Boxes and cylinders make a little robot.',
    build: (C, nid) => [
      P(C, nid, 'box', { size: [30, 20, 35], pos: [0, 0, 17.5], color: '#9b6bff' }),
      P(C, nid, 'box', { size: [24, 18, 20], pos: [0, 0, 44], color: '#9b6bff' }),
      P(C, nid, 'cylinder', { size: [6, 6, 3], pos: [-5, -9.5, 46], quat: Q_TIP_X, color: '#ffc93c' }),
      P(C, nid, 'cylinder', { size: [6, 6, 3], pos: [5, -9.5, 46], quat: Q_TIP_X, color: '#ffc93c' }),
      P(C, nid, 'box', { size: [6, 8, 30], pos: [-17.5, 0, 15], color: '#9b6bff' }),
      P(C, nid, 'box', { size: [6, 8, 30], pos: [17.5, 0, 15], color: '#9b6bff' }),
      P(C, nid, 'cylinder', { size: [2, 2, 10], pos: [0, 0, 58], color: '#4a4f5c' }),
    ] },
  { id: 'star', title: 'Star badge', blurb: 'A star with a hole to hang it up.',
    build: (C, nid) => [C.makeGroup([P(C, nid, 'star', { size: [40, 40, 4], pos: [0, 0, 2], color: '#ffc93c' }), P(C, nid, 'cylinder', { size: [3, 3, 6], pos: [0, 11, 2], hole: true })], nid())] },
];

// The broken rocket for lesson 3: too tall, thin antenna.
export const SETUPS = {
  rocketBroken: (C, nid) => {
    const fins = [0, 90, 180, 270].map(a => {
      const r = (a * Math.PI) / 180;
      return P(C, nid, 'wedge', { size: [20, 3, 40], pos: [21 * Math.cos(r), 21 * Math.sin(r), 20], quat: qz(a), color: '#ff6b5b' });
    });
    return [
      P(C, nid, 'cylinder', { size: [26, 26, 170], pos: [0, 0, 85], color: '#f4f4f4' }),
      P(C, nid, 'cone', { size: [26, 26, 30], pos: [0, 0, 185], color: '#ff6b5b' }),
      P(C, nid, 'cylinder', { size: [0.4, 0.4, 14], pos: [0, 0, 205], color: '#4a4f5c' }),
      ...fins,
    ];
  },
};
