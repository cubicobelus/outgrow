// Outgrow smoke test: catches a broken change before a push. Node built-ins only, no deps.
//   node test/smoke.js [repo folder]      (default: the folder above this script)
// Checks: 1 scripts in index.html exist and every js file compiles; 2 bots-only game runs 120 s
// sane (all spawned, land grows, no NaN/negative); 3 one full game reaches a winner; 4 same seed
// twice gives identical tile counts; 5 every real-world map loads and runs 30 s; 6 human can spawn,
// attack neutral land and gain tiles. Prints PASS/FAIL per check; exit code 1 if any failed.
const fs = require('fs'), path = require('path'), vm = require('vm');
const repo = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const js = f => path.join(repo, 'js', f + '.js');
const results = [];
function check(name, fn) {
  let detail = '';
  try { detail = fn() || ''; results.push(true); console.log('PASS', name, detail); }
  catch (e) { results.push(false); console.log('FAIL', name, (e && e.message) || e); }
}
function assert(c, msg) { if (!c) throw new Error(msg); }

// Script tags of index.html, in page order.
const SCRIPTS = [...fs.readFileSync(path.join(repo, 'index.html'), 'utf8').matchAll(/<script[^>]*\ssrc=["']([^"']+)["']/g)].map(m => m[1]);
// Fresh sandbox with the game scripts in index.html order (render.js and main.js need a browser).
function load() {
  const ctx = vm.createContext({ console, Math, btoa, atob });
  for (const s of SCRIPTS) {
    if (/(^|\/)(render|main)\.js$/.test(s)) continue;
    vm.runInContext(fs.readFileSync(path.join(repo, s), 'utf8'), ctx, { filename: path.basename(s) });
  }
  return ctx;
}
// Runs code in the sandbox; its top-level const/class names are visible to later calls.
const run = (ctx, code) => vm.runInContext(code, ctx);
// Helpers defined inside the sandbox: a bots-only game, stepping, and a sanity scan.
const HELPERS = `
  function botGame(map, seed) { const g = new Game(map, seed, BOT_LINEUP); g.human.alive = false; return g; }
  function steps(g, secs) { for (let n = Math.round(secs / TICK); n-- > 0;) g.step(); }
  function owned(g) { return g.players.reduce((s, p) => s + p.tiles, 0); }
  function sane(g) { for (const p of g.players) if (!Number.isFinite(p.troops) || p.troops < 0 || !Number.isFinite(p.tiles) || p.tiles < 0) return p.name + ' troops=' + p.troops + ' tiles=' + p.tiles; return ''; }
  function tiles(g) { return g.players.map(p => p.tiles).join(','); }
  function playStart(g) { while (g.phase === 'start') g.step(); }  // 8 s starting window, bots spawn
`;

check('scripts exist and compile', () => {
  const html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
  const srcs = [...html.matchAll(/<script[^>]*\ssrc=["']([^"']+)["']/g)].map(m => m[1]);
  assert(srcs.length >= 5, 'only ' + srcs.length + ' script tags found');
  for (const s of srcs) assert(fs.existsSync(path.join(repo, s)), 'missing ' + s);
  const files = fs.readdirSync(path.join(repo, 'js')).filter(f => f.endsWith('.js'));
  for (const f of files) new vm.Script(fs.readFileSync(path.join(repo, 'js', f), 'utf8'), { filename: f });
  return srcs.length + ' scripts, ' + files.length + ' files';
});

const ctx = (() => { try { const c = load(); run(c, HELPERS); return c; } catch (e) { console.log('FAIL load game scripts', e.message); return null; } })();
if (!ctx) { console.log('0/' + (results.length + 5) + ' passed'); process.exit(1); }

check('bots-only game runs 120 s sanely', () => {
  ctx.g = run(ctx, 'botGame(generateMap(220, 140, 7919), 7919)');
  run(ctx, 'playStart(g)');
  const bots = ctx.g.players.filter(p => p.isBot);
  assert(bots.every(p => p.spawned && p.tiles > 0), 'a bot did not spawn or own land');
  const before = run(ctx, 'owned(g)');
  run(ctx, 'steps(g, 120)');
  const after = run(ctx, 'owned(g)'), bad = run(ctx, 'sane(g)');
  assert(!bad, 'bad value: ' + bad);
  assert(after > before, 'land did not grow: ' + before + ' -> ' + after);
  // Bots can be wiped out early in a normal game (about 0.8 per game by 120 s), so only most must be left.
  assert(bots.filter(p => p.tiles > 0).length >= bots.length / 2, 'over half the bots own no land');
  return 'land ' + before + ' -> ' + after;
});

check('full game reaches a winner', () => {
  ctx.g = run(ctx, 'botGame(generateMap(220, 140, 7919), 7919)');
  const cap = 12000;  // match clock is 900 s = 9000 steps after the 8 s start window
  let n = 0, w = null;
  while (!(w = ctx.g.winner()) && n++ < cap) ctx.g.step();
  assert(w, 'no winner after ' + cap + ' steps');
  return w.name + ' at ' + ctx.g.time.toFixed(0) + ' s, ' + w.tiles + ' tiles';
});

check('same seed twice is identical (60 s)', () => {
  const t = () => { ctx.g = run(ctx, 'botGame(generateMap(220, 140, 4242), 4242)'); run(ctx, 'playStart(g); steps(g, 60)'); return run(ctx, 'tiles(g)'); };
  const a = t(), b = t();
  assert(a === b, a + ' vs ' + b);
  return a;
});

check('real-world maps load and run 30 s', () => {
  const keys = Object.keys(run(ctx, 'WORLD_MAPS'));
  assert(keys.length > 0, 'no world maps');
  const readme = fs.readFileSync(path.join(repo, 'README.md'), 'utf8').match(/\*\*(\d+) real-world maps\*\*/);
  assert(readme && +readme[1] === keys.length, 'README says ' + (readme && readme[1]) + ' real-world maps, WORLD_MAPS has ' + keys.length);
  for (const k of keys) {
    ctx.k = k; ctx.g = run(ctx, 'botGame(loadWorldMap(k), 99)');
    run(ctx, 'playStart(g); steps(g, 30)');
    assert(run(ctx, 'owned(g)') > 0, k + ': no land claimed');
    const bad = run(ctx, 'sane(g)'); assert(!bad, k + ': ' + bad);
  }
  return keys.join(',');
});

check('map sizes give sane player counts', () => {
  const keys = ['generated', ...Object.keys(run(ctx, 'WORLD_MAPS'))], out = [];
  for (const k of keys) {
    ctx.k = k;
    const n = run(ctx, 'playersForLand(mapLand(k))'), c = run(ctx, 'sizeClass(mapLand(k))');
    assert(n >= 2 && n <= 20, k + ': ' + n + ' players');
    assert(['Small', 'Medium', 'Large', 'Huge'].includes(c), k + ': size class ' + c);
    out.push(k + ' ' + n + ' ' + c);
  }
  const pl = k => { ctx.k = k; return run(ctx, 'playersForLand(mapLand(k))'); };
  assert(pl('europe') > pl('world'), 'europe should have more players than world');
  const cols = run(ctx, 'PLAYER_COLORS.map(c => c.join())');
  assert(cols.length >= run(ctx, 'MAX_PLAYERS'), 'only ' + cols.length + ' colours');
  assert(new Set(cols).size === cols.length, 'duplicate player colour');
  return out.join('; ');
});

check('europe full lineup of 19 bots spawns and runs 30 s', () => {
  ctx.g = run(ctx, `(function () {
    const lineup = [...Array(8).fill('easy'), ...Array(6).fill('medium'), ...Array(3).fill('hard'), ...Array(2).fill('expert')];
    const g = new Game(loadWorldMap('europe'), 5, lineup); g.human.alive = false; return g;
  })()`);
  run(ctx, 'playStart(g); steps(g, 30)');
  const bots = ctx.g.players.filter(p => p.isBot);
  assert(bots.length === 19, bots.length + ' bots');
  // A bot may already be wiped out by 30 s (an Expert can take a weak neighbour that fast); every bot must have spawned.
  assert(bots.every(p => p.spawned && (p.tiles > 0 || !p.alive)), 'a bot did not spawn or own land');
  assert(bots.filter(p => p.alive).length >= 15, 'too many bots gone by 30 s');
  const bad = run(ctx, 'sane(g)'); assert(!bad, bad);
  return '19 bots, land ' + run(ctx, 'owned(g)');
});

check('human spawns, attacks neutral land, gains tiles', () => {
  ctx.g = run(ctx, 'new Game(generateMap(220, 140, 31676), 31676, [])');
  const r = run(ctx, `(function () {
    const h = g.human; let spot = g.findStart(h);
    if (!spot || !g.spawn(h, spot[0], spot[1], 0)) return 'human could not spawn';
    g.phase = 'play'; h.troops = 5000;
    const t0 = h.tiles;
    if (!g.launchAttack(h, NEUTRAL, 3000)) return 'launchAttack refused';
    steps(g, 20);
    return h.tiles > t0 ? 'ok ' + t0 + ' -> ' + h.tiles : 'tiles did not grow: ' + t0 + ' -> ' + h.tiles;
  })()`);
  assert(r.startsWith('ok'), r);
  return r;
});

check('history is sampled every 2 s and peak tracks every player', () => {
  ctx.g = run(ctx, `(function () {
    const g = new Game(loadWorldMap('europe'), 9, [...Array(6).fill('medium')]); g.human.alive = false; return g;
  })()`);
  run(ctx, 'playStart(g); steps(g, 60)');
  const h = ctx.g.history, n = h.t.length;
  assert(n >= 25 && n <= 35, 'history has ' + n + ' samples');
  assert(h.tiles.length === n && h.troops.length === n, 'tiles/troops length differs from t');
  assert(h.tiles.every(r => r.length === ctx.g.players.length), 'a sample row is the wrong width');
  assert(ctx.g.players.every(p => p.peak >= p.tiles), 'peak below current tiles');
  return n + ' samples';
});

check('tutorial rival is passive: its land never changes in 30 s', () => {
  ctx.g = run(ctx, 'makeTutorialGame()');
  const r = run(ctx, `(function () {
    const h = g.human, b = g.players[1];
    if (!b.spawned || !b.tiles) return 'rival has no start';
    let spot = null;
    for (let y = 0; y < g.h && !spot; y++) for (let x = 0; x < g.w; x++) if (g.canSpawn(h, x, y)) { spot = [x, y]; break; }
    if (!spot || !g.spawn(h, spot[0], spot[1])) return 'human could not spawn';
    g.phase = 'play';
    b.troops = 600; const t0 = b.tiles; steps(g, 30); // plenty of troops: a thinking bot would expand
    return b.tiles === t0 && b.alive ? 'ok ' + t0 + ' tiles, human ' + h.tiles : 'rival changed: ' + t0 + ' -> ' + b.tiles;
  })()`);
  assert(r.startsWith('ok'), r);
  return r;
});

// ---- Gold and buildings. A crafted game: human (id 0) and passive bots 1 and 2 on a flat block of land.
const BH = `
  function mkb(over, seed) {
    seed = seed || 31676;
    const g = new Game(generateMap(220, 140, seed), seed, ['easy', 'easy'], over || {});
    g.players[1].passive = true; g.players[2].passive = true;
    for (const p of g.players) { p.spawned = true; }
    g.phase = 'play'; g.time = 100;
    return g;
  }
  function disc(g, p, cx, cy, r) {
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
      if (x < 0 || y < 0 || x >= g.w || y >= g.h || (x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
      const i = y * g.w + x; if (g.isLand(i) && g.owner[i] !== p.id) g.setOwner(i, p.id);
    }
  }
  // Centre of a 25 x 13 block of land, so two discs can face each other.
  function block(g) {
    for (let cy = 8; cy < g.h - 8; cy++) for (let cx = 14; cx < g.w - 14; cx++) {
      let ok = true;
      for (let y = cy - 6; y <= cy + 6 && ok; y++) for (let x = cx - 12; x <= cx + 12; x++) if (!g.isLand(y * g.w + x)) { ok = false; break; }
      if (ok) return [cx, cy];
    }
    return null;
  }
  // human holds a disc left of (cx,cy), bot 1 a disc right of it, 2 tiles of gap between their land.
  function duel(over) {
    const g = mkb(over), [cx, cy] = block(g);
    disc(g, g.players[0], cx - 6, cy, 5); disc(g, g.players[1], cx + 6, cy, 5);
    g.time += 30; g.players[0].gold = 100000; g.players[1].gold = 100000; g.players[0].troops = 5000; g.players[1].troops = 5000;
    g.cx = cx; g.cy = cy;
    return g;
  }
  function calm(g) { g.players[0].troops = 5000; g.players[1].troops = 5000; g.players[2].troops = 5000; }
  function T(g, x, y) { return y * g.w + x; }
  // A coastal start on the biggest landmass: [game, tile on the coast owned by the human].
  function coast(over) {
    const g = mkb(over), id = g.map.landId, sizes = {};
    for (const v of id) if (v >= 0) sizes[v] = (sizes[v] || 0) + 1;
    const main = Object.keys(sizes).map(Number).sort((a, b) => sizes[b] - sizes[a])[0];
    let t = -1;
    for (let i = 0; i < id.length; i++) if (id[i] === main && g.portHome(i) >= 0) { t = i; break; }
    disc(g, g.players[0], t % g.w, Math.floor(t / g.w), 3);
    g.time += 30; g.players[0].gold = 100000; g.players[0].troops = 5000;
    return [g, t];
  }
  // A boat sitting 'len' sea tiles from the port (boatSpeed 0 so it stays there).
  function stuckBoat(g, port, troops, len) {
    const h = g.portHome(port), prev = new Map([[h, -1]]), q = [h];
    for (let k = 0; k < q.length; k++) for (const j of g.seaSteps(q[k])) if (!prev.has(j)) { prev.set(j, q[k]); q.push(j); }
    let far = q.find(t => Math.hypot(t % g.w - h % g.w, Math.floor(t / g.w) - Math.floor(h / g.w)) >= len);
    const path = []; for (let t = far; t !== -1; t = prev.get(t)) path.push(t);
    g.rules.boatSpeed = 0;
    const b = { owner: 1, target: 0, troops, path: path.reverse(), pos: 0, land: port };
    g.boats.push(b); return b;
  }
`;
const bctx = (() => { try { const c = load(); run(c, HELPERS + BH); return c; } catch (e) { console.log('FAIL load building helpers', e.message); return null; } })();
const rb = code => run(bctx, code);

check('buildings: gold accrues and the rate grows with land', () => {
  const r = rb(`(function () {
    const g = mkb(), h = g.players[0], [cx, cy] = block(g);
    disc(g, h, cx, cy, 3); const r1 = g.goldRateOf(h), t1 = h.tiles;
    steps(g, 10);
    const got = h.gold; disc(g, h, cx, cy, 8);
    return { r1, r2: g.goldRateOf(h), got, want: r1 * 10, t1, t2: h.tiles };
  })()`);
  assert(Math.abs(r.got - r.want) < 0.5, 'gold ' + r.got + ' want ' + r.want);
  assert(r.t2 > r.t1 && r.r2 > r.r1, 'rate did not grow with land: ' + r.r1 + ' -> ' + r.r2);
  return 'rate ' + r.r1.toFixed(2) + ' -> ' + r.r2.toFixed(2) + '/s';
});

check('buildings: prices rise x1.5 per copy, Siege x1.25 per camp bought', () => {
  const r = rb(`(function () {
    const g = duel({ gapCity: 1 }), h = g.players[0], cx = g.cx, cy = g.cy, out = [g.price(h, 'city')];
    g.build(h, 'city', T(g, cx - 6, cy)); out.push(g.price(h, 'city'));
    g.build(h, 'city', T(g, cx - 6, cy + 4)); out.push(g.price(h, 'city'));
    out.push(g.price(h, 'siege'));
    g.build(h, 'siege', T(g, cx - 1, cy)); out.push(g.price(h, 'siege'), g.price(h, 'fort'));
    return out.concat(g.rules.priceSiege);
  })()`);
  const S = r.pop();
  assert(r.join() === [500, 750, 1125, S, S * 1.25, 400].join(), 'prices ' + r.join());
  return r.join(' ');
});

check('buildings: canBuild gives every reason', () => {
  const r = rb(`(function () {
    const g = duel(), h = g.players[0], cx = g.cx, cy = g.cy, o = {};
    const own = T(g, cx - 6, cy), far = T(g, cx - 10, cy);
    o.none = g.canBuild(h, 'city', own);
    o.notyours = g.canBuild(h, 'city', T(g, cx + 6, cy));
    g.setOwner(far, 0); o.fresh = g.canBuild(h, 'city', far);
    g.build(h, 'city', own); o.built = g.canBuild(h, 'fort', own);
    o.close = g.canBuild(h, 'city', T(g, cx - 6, cy + 3));
    o.mine = g.canBuild(h, 'mine', T(g, cx - 6, cy - 3));
    o.port = g.canBuild(h, 'port', T(g, cx - 6, cy - 3));
    o.siege = g.canBuild(h, 'siege', T(g, cx - 9, cy + 3));
    h.gold = 10; o.gold = g.canBuild(h, 'fort', T(g, cx - 6, cy - 4));
    return o;
  })()`);
  const want = { none: null, notyours: 'Not your land', fresh: null, built: 'Something is already built here',
    close: 'Too close to another city', mine: 'Mines go on ore', port: 'Ports go on the coast',
    siege: 'Siege camps go near an enemy border', gold: 'Not enough gold' };
  for (const k in want) assert(r[k] === want[k], k + ': got ' + r[k] + ', want ' + want[k]);
  return Object.keys(want).length + ' reasons';
});

check('buildings: a finished City raises the cap 6%, a building one does not', () => {
  const r = rb(`(function () {
    const g = duel(), h = g.players[0], base = g.capOf(h);
    g.build(h, 'city', T(g, g.cx - 6, g.cy)); const during = g.capOf(h);
    steps(g, 5.5); return [base, during, g.capOf(h), maxTroops(h.tiles)];
  })()`);
  assert(r[1] === r[0], 'cap changed while building');
  assert(Math.abs(r[2] / r[3] - 1.06) < 1e-9, 'cap ' + r[2] + ' vs ' + r[3]);
  return r[3].toFixed(0) + ' -> ' + r[2].toFixed(0);
});

check('buildings: Barracks adds troops each second on top of growth, never past the cap', () => {
  const r = rb(`(function () {
    const a = duel(), b = duel(), h = a.players[0], o = {};
    o.ok = a.build(h, 'barracks', T(a, a.cx - 6, a.cy)); o.price2 = a.price(h, 'barracks');
    steps(a, 5.5); steps(b, 5.5);
    const ca = a.capOf(h), cb = b.capOf(b.players[0]);
    h.troops = 0.5 * ca; b.players[0].troops = 0.5 * cb;
    steps(a, 10); steps(b, 10);
    o.extra = h.troops - b.players[0].troops; o.expect = a.rules.barracksRate * ca * 10; o.rate = a.rules.barracksRate;
    h.troops = ca - 0.01; steps(a, 5); o.atCap = h.troops / ca;
    h.troops = 1.5 * ca; steps(a, 2); o.over = h.troops / ca;
    return o;
  })()`);
  assert(r.ok && r.price2 === 750, 'build/price ' + JSON.stringify(r));
  assert(r.extra > 0 && r.extra > 0.5 * r.expect && r.extra < 1.1 * r.expect, 'extra ' + r.extra + ' vs ' + r.expect);
  assert(r.atCap <= 1 + 1e-9, 'went past the cap: ' + r.atCap);
  assert(r.over >= 1.5 - 1e-9, 'lowered troops above the cap: ' + r.over);
  return '+' + r.extra.toFixed(0) + ' troops in 10s over no Barracks';
});
check('buildings: a Fort raises attack cost near it, not past the radius, and dies when taken', () => {
  const r = rb(`(function () {
    const g = duel(), h = g.players[0], b = g.players[1], cx = g.cx, cy = g.cy;
    const fort = T(g, cx + 6, cy), near = T(g, cx + 3, cy), edge = T(g, cx + 6 + 5, cy), out = T(g, cx + 6 - 7 + 0, cy + 5);
    calm(g); const c0 = [g.tileCost(near, 1, 0), g.tileCost(edge, 1, 0), g.tileCost(out, 1, 0)];
    g.build(b, 'fort', fort); const building = g.tileCost(near, 1, 0);
    steps(g, 5.5); calm(g);
    const c1 = [g.tileCost(near, 1, 0), g.tileCost(edge, 1, 0), g.tileCost(out, 1, 0)];
    const want = 1 + g.rules.fortBoost;
    g.setOwner(fort, 0);
    return { c0, c1, building, want, gone: g.buildingAt(fort) === null, n: g.buildings.length, d6: Math.hypot(out % g.w - fort % g.w, Math.floor(out / g.w) - Math.floor(fort / g.w)) };
  })()`);
  assert(r.building === r.c0[0], 'boost while still building');
  assert(Math.abs(r.c1[0] / r.c0[0] - r.want) < 1e-9, 'near ratio ' + r.c1[0] / r.c0[0] + ' want ' + r.want);
  assert(r.c1[1] > r.c0[1] && r.c1[2] === r.c0[2], 'edge/out: ' + r.c1 + ' vs ' + r.c0 + ' (out is ' + r.d6.toFixed(1) + ' tiles away)');
  assert(r.gone && r.n === 0, 'fort not destroyed on capture');
  return 'x' + (r.c1[0] / r.c0[0]).toFixed(2) + ' at 3 tiles';
});

check('buildings: an attack falls behind at a Fort and a Siege camp opens it again', () => {
  const r = rb(`(function () {
    // The same attack on the same land, with nothing, a Fort, and a Fort under a Siege camp: seconds until the Fort's tile falls.
    const go = (fort, siege) => {
      const g = duel(), h = g.players[0], b = g.players[1], at = T(g, g.cx + 6, g.cy);
      disc(g, b, g.cx + 6, g.cy, 7); g.time += 30; b.passive = true;
      if (fort) g.build(b, 'fort', at);
      if (siege) g.build(h, 'siege', T(g, g.cx - 2, g.cy));
      steps(g, 5.5); h.troops = 40000; b.troops = 1000;
      const t0 = g.time; g.launchAttack(h, 1, 30000);
      while (g.owner[at] !== 0 && g.time - t0 < 30) g.step();
      return +(g.time - t0).toFixed(1);
    };
    return { open: go(false, false), fort: go(true, false), siege: go(true, true) };
  })()`);
  assert(r.fort > 2 * r.open, 'the Fort did not slow the attack: ' + JSON.stringify(r));
  assert(r.siege < r.fort, 'the Siege camp did not help: ' + JSON.stringify(r));
  return JSON.stringify(r);
});

check('buildings: a Siege camp makes enemy tiles fresh for its owner only, mutes forts in range, expires when its time is up', () => {
  const r = rb(`(function () {
    const g = duel(), h = g.players[0], b = g.players[1], cx = g.cx, cy = g.cy;
    const fort = T(g, cx + 6, cy), tile = T(g, cx + 3, cy), siege = T(g, cx - 1, cy);
    g.build(b, 'fort', fort); steps(g, 5.5); calm(g);
    const o = { fortAll: g.tileCost(tile, 1, 0), plain: g.freshness(tile, 0), baseNoFort: g.tileCost(T(g, cx + 2, cy + 4), 1, 0) };
    g.build(h, 'siege', siege); steps(g, 5.5); calm(g);
    o.fresh0 = g.freshness(tile, 0); o.fresh2 = g.freshness(tile, 2); o.freshNone = g.freshness(tile);
    o.cost0 = g.tileCost(tile, 1, 0); o.cost2 = g.tileCost(tile, 1, 2);
    o.mine = g.freshness(T(g, cx - 5, cy), 1);
    steps(g, g.rules.siegeTime); calm(g);
    o.after = g.tileCost(tile, 1, 0); o.left = g.buildings.filter(x => x.kind === 'siege').length;
    return o;
  })()`);
  assert(r.plain === 1 && r.freshNone === 1 && r.fresh2 === 1, 'freshness changed without a siege');
  assert(Math.abs(r.fresh0 - 0.3) < 1e-9, 'siege owner freshness ' + r.fresh0);
  assert(r.cost0 < r.cost2 * 0.5, 'siege owner cost ' + r.cost0 + ' vs other ' + r.cost2);
  assert(r.cost2 > r.fortAll * 0.99, 'fort lost its boost against someone else');
  assert(r.after === r.fortAll && r.left === 0, 'siege did not expire: ' + r.after + ' vs ' + r.fortAll + ', ' + r.left + ' left');
  return 'cost ' + r.fortAll.toFixed(0) + ' -> ' + r.cost0.toFixed(0) + ' (others ' + r.cost2.toFixed(0) + ')';
});

check('buildings: a Port ship sinks a small boat and only weakens a big one', () => {
  const r = rb(`(function () {
    const [g, t] = coast(), h = g.players[0];
    if (!g.build(h, 'port', t)) return { err: g.canBuild(h, 'port', t) };
    steps(g, 5.2);
    const small = stuckBoat(g, t, 100, 10); for (let k = 0; k < 40 && g.boats.indexOf(small) >= 0; k++) g.step();
    const sunk = g.boats.indexOf(small) < 0, splash = g.splashes.length;
    const big = stuckBoat(g, t, 1e7, 10); steps(g, 3);
    return { sunk, splash, still: g.boats.indexOf(big) >= 0, hurt: 1e7 - big.troops, ship: g.buildings[0].ship };
  })()`);
  assert(!r.err, 'could not build a port: ' + r.err);
  assert(r.sunk && r.splash >= 1, 'small boat survived or no splash');
  assert(r.still && r.hurt > 0 && r.hurt < 1e6, 'big boat: still=' + r.still + ' hurt=' + r.hurt);
  return 'big boat lost ' + r.hurt.toFixed(0) + ' troops in 3 s';
});

// P53: Port warships guard the coast and fight each other. Ports are placed directly (done, ship afloat) so the
// setups are exact; shipSpeed 0 keeps ships where the test puts them.
rb(`
  function fakePort(g, owner, tile) {
    const h = g.portHome(tile), b = { id: g.nextBuildingId++, kind: 'port', owner, by: owner, tile, x: tile % g.w, y: Math.floor(tile / g.w),
      done: true, doneAt: g.time, until: null, ship: { tile: h, x: h % g.w, y: Math.floor(h / g.w), target: null, hp: g.rules.shipHp, downUntil: null } };
    g.buildings.push(b); return b;
  }
  // A coast land tile with a port home, other than 'not', within 'lo'..'hi' tiles of tile 'from' (any distance when hi is 0).
  function coastNear(g, from, lo, hi, not) {
    const fx = from % g.w, fy = Math.floor(from / g.w);
    for (let i = 0; i < g.w * g.h; i++) {
      if (i === not || !g.isLand(i) || g.portHome(i) < 0) continue;
      const d = Math.hypot(i % g.w - fx, Math.floor(i / g.w) - fy);
      if (d >= lo && (!hi || d <= hi)) return i;
    }
    return -1;
  }
  // A human boat (target 1) that lands at once on a beach of the sea tile where player 1's port ship sits. Returns [boat, land].
  function landing(g, b1) {
    const w = b1.ship.tile; let land = -1;
    for (const j of g.neighbors(w)) if (g.isLand(j) && j !== b1.tile) { land = j; break; }
    g.setOwner(land, 1);
    g.players[0].troops = 1e5;
    const boat = { owner: 0, target: 1, troops: 1e5, path: [w], pos: 0, land };
    g.boats.push(boat); return [boat, land];
  }
`);

check('ports: an afloat hostile warship near the landing sinks the boat, a downed ship or portGuard false does not', () => {
  const r = rb(`(function () {
    const out = {};
    for (const mode of ['guard', 'down', 'off']) {
      const [g, t] = coast(mode === 'off' ? { portGuard: false } : {});
      const t1 = coastNear(g, t, 4, 12, t), b1 = fakePort(g, 1, t1);
      if (mode === 'down') { b1.ship.downUntil = g.time + 50; b1.ship.hp = 0; }
      const [boat, land] = landing(g, b1), before = g.splashes.length;
      g.step();
      out[mode] = { owner: g.owner[land], gone: g.boats.indexOf(boat) < 0, splash: g.splashes.length - before, g: !!g.guarded(0, land, b1.ship.tile) };
    }
    return out;
  })()`);
  assert(r.guard.owner === 1 && r.guard.gone && r.guard.splash === 1 && r.guard.g, 'guarded landing was not sunk: ' + JSON.stringify(r.guard));
  assert(r.down.owner === 0 && r.down.gone && !r.down.g, 'landed boat should win when the ship is down: ' + JSON.stringify(r.down));
  assert(r.off.owner === 0 && !r.off.g, 'landed boat should win with portGuard false: ' + JSON.stringify(r.off));
  return 'sunk when guarded; lands when ship down or guard off';
});

check('ports: a warship leads a moving boat, steering for where it will be rather than where it is', () => {
  const r = rb(`(function () {
    const [g, t] = coast(), a = fakePort(g, 0, t), s = a.ship, H = s.tile, W = g.w;
    const dist = (i, j) => Math.hypot(i % W - j % W, Math.floor(i / W) - Math.floor(j / W));
    // A boat on a sea route that starts 10+ tiles from the ship and runs on past it.
    const prev = new Map([[H, -1]]), q = [H];
    for (let k = 0; k < q.length; k++) for (const j of g.seaSteps(q[k])) if (!prev.has(j)) { prev.set(j, q[k]); q.push(j); }
    const far = q.find(x => dist(x, H) >= 10), path = [];
    for (let x = far; x !== -1; x = prev.get(x)) path.push(x);
    const boat = { owner: 1, target: 0, troops: 1e7, path, pos: 0, land: t };
    g.boats.push(boat);
    // Record the goal the ship steers for instead of moving it.
    let goal = null; g.moveShip = (sh, gl) => { goal = gl; };
    g.stepShips();
    const want = path[Math.min(path.length - 1, Math.floor(dist(far, H) / g.rules.shipSpeed * g.rules.boatSpeed))];
    return { goal, want, boatAt: far, d: dist(far, H), target: s.target === boat };
  })()`);
  assert(r.target && r.want !== r.boatAt, 'bad setup ' + JSON.stringify(r));
  assert(r.goal === r.want, 'ship steered for ' + r.goal + ', not the lead tile ' + r.want + ' (boat at ' + r.boatAt + ')');
  return 'boat ' + r.d.toFixed(1) + ' tiles off: ship steers for where it will be, not where it is';
});

check('ports: two hostile ships hurt each other, the defender wins and the loser is back after shipRespawn', () => {
  const r = rb(`(function () {
    const [g, t] = coast(); g.rules.shipSpeed = 0;
    const a = fakePort(g, 0, t), s = a.ship;
    const tb = coastNear(g, s.tile, g.rules.portRange + 8, 0, -1), b = fakePort(g, 1, tb), q = b.ship;
    // The enemy ship sits two tiles from ours (inside our range, outside its own).
    const near = [...g.seaSteps(s.tile)].find(j => j !== s.tile);
    q.tile = near; q.x = near % g.w; q.y = Math.floor(near / g.w);
    const o = { dist: Math.hypot(q.x - s.x, q.y - s.y), far: Math.hypot(q.x - b.x, q.y - b.y), range: g.rules.portRange };
    g.step(); o.lostA = g.rules.shipHp - s.hp; o.lostB = g.rules.shipHp - q.hp;
    let n = 0; while (q.downUntil === null && n++ < 400) g.step();
    o.aHp = s.hp; o.bDown = q.downUntil !== null; o.aDown = s.downUntil !== null; o.splash = g.splashes.length;
    const until = q.downUntil; steps(g, g.rules.shipRespawn + 1);
    o.back = q.downUntil === null && q.hp === g.rules.shipHp && q.tile === g.portHome(b.tile); o.until = until - g.time;
    return o;
  })()`);
  assert(r.dist <= 3 && r.far > r.range, 'bad setup ' + JSON.stringify(r));
  assert(r.lostA > 0 && r.lostB > 0, 'both ships should lose health: ' + r.lostA + ', ' + r.lostB);
  assert(Math.abs(r.lostB / r.lostA - 1.5) < 1e-6, 'home advantage: B lost ' + r.lostB + ' vs A ' + r.lostA);
  assert(r.bDown && !r.aDown && r.aHp > 0 && r.splash >= 1, 'defender should win: ' + JSON.stringify(r));
  assert(r.back, 'sunk ship should be back at its port with full health');
  return 'loser sunk, defender left with ' + r.aHp.toFixed(0) + ' hp, loser back after respawn';
});

check('ports: Friendly standing under Diplomacy stops ship fights and landing sinkings', () => {
  const r = rb(`(function () {
    const [g, t] = coast({ relations: true }); g.rules.shipSpeed = 0;
    g.addStanding(0, 1, 90);
    const a = fakePort(g, 0, t), s = a.ship, tb = coastNear(g, s.tile, 30, 0, -1), b = fakePort(g, 1, tb), q = b.ship;
    const t1 = coastNear(g, t, 4, 12, t), c = fakePort(g, 1, t1);
    const near = [...g.seaSteps(s.tile)].find(j => j !== s.tile);
    q.tile = near; q.x = near % g.w; q.y = Math.floor(near / g.w);
    steps(g, 3);
    const hurt = (s.hp < g.rules.shipHp) || (q.hp < g.rules.shipHp);
    const friend = g.standing(0, 1), hostile = g.hostile(0, 1), [boat, land] = landing(g, c);
    g.step();
    return { hurt, friend, owner: g.owner[land], hostile };
  })()`);
  assert(r.friend >= 50 && !r.hostile, 'setup: standing ' + r.friend + '');
  assert(!r.hurt, 'friendly ships fought');
  assert(r.owner === 0, 'a friend\'s warship sank our boat');
  return 'no fight and no sinking at standing ' + Math.round(r.friend);
});

check('ports: sendBoat starts at your finished Port and records fromPort', () => {
  const r = rb(`(function () {
    const [g, t] = coast(); g.players[0].troops = 1e5;
    const coastHome = (() => { g.sendBoat(g.players[0], NEUTRAL, null, 1000); const b = g.boats.pop(); g.players[0].troops = 1e5; return b; })();
    if (!g.build(g.players[0], 'port', t)) return { err: g.canBuild(g.players[0], 'port', t) };
    steps(g, 5.2); g.boats.length = 0; g.players[0].troops = 1e5;
    const ok = g.sendBoat(g.players[0], NEUTRAL, null, 1000), b = g.boats[g.boats.length - 1];
    return { err: null, ok, before: coastHome.fromPort, from: b && b.fromPort, id: g.buildings.find(x => x.kind === 'port').id, start: b && b.path[0], home: g.portHome(t), launched: b && b.launched };
  })()`);
  assert(!r.err, 'could not build a port: ' + r.err);
  assert(r.ok && r.before === undefined, 'no-port boat should not have fromPort');
  assert(r.from === r.id && r.start === r.home && r.launched > 0, 'route did not start at the Port: ' + JSON.stringify(r));
  return 'boat left from port ' + r.id;
});

check('ports: avoidGuarded picks an unguarded shore or returns false and sets guardedAt', () => {
  const r = rb(`(function () {
    const [g, t] = coast(); g.players[0].troops = 1e5;
    const t1 = coastNear(g, t, 4, 8, t), b1 = fakePort(g, 1, t1), R = g.rules, p = g.players[0];
    const shoreOf = bt => bt.path[bt.path.length - 1];
    const o = {};
    g.sendBoat(p, NEUTRAL, null, 1000); const plain = g.boats.pop(); p.troops = 1e5;
    o.plainGuarded = !!g.guarded(0, plain.land, shoreOf(plain), true);
    o.ok = g.sendBoat(p, NEUTRAL, null, 1000, -1, { avoidGuarded: true }); const av = o.ok && g.boats.pop(); p.troops = 1e5;
    o.avGuarded = av ? !!g.guarded(0, av.land, shoreOf(av), true) : null; o.stamp = p.guardedAt;
    R.portRange = 1e4; p.guardedAt = undefined;
    o.allBlocked = g.sendBoat(p, NEUTRAL, null, 1000, -1, { avoidGuarded: true }); o.stamp2 = p.guardedAt;
    o.plainOk = g.sendBoat(p, NEUTRAL, null, 1000);
    return o;
  })()`);
  assert(r.plainGuarded, 'setup: the nearest shore should be guarded');
  assert(r.ok && r.avGuarded === false && r.stamp !== undefined, 'avoid should pick an unguarded shore: ' + JSON.stringify(r));
  assert(r.allBlocked === false && r.stamp2 !== undefined, 'every shore guarded should fail and set guardedAt: ' + JSON.stringify(r));
  assert(r.plainOk, 'without the option the boat still sails');
  return 'unguarded shore chosen; all-guarded refused';
});

check('buildings: a Mine adds 10 gold/s and only goes on ore', () => {
  const r = rb(`(function () {
    const g = mkb(), h = g.players[0], ore = g.ores[0], x = ore % g.w, y = Math.floor(ore / g.w);
    disc(g, h, x, y, 2); g.time += 30; h.gold = 10000;
    const r0 = g.goldRateOf(h), ok = g.build(h, 'mine', ore), bad = g.canBuild(h, 'mine', ore);
    const during = g.goldRateOf(h); steps(g, 5.5);
    return { r0, ok, during, after: g.goldRateOf(h), rate: h.goldRate };
  })()`);
  assert(r.ok && r.during === r.r0, 'mine built or paid early');
  assert(Math.abs(r.after - r.r0 - 10) < 1e-9, 'rate ' + r.r0 + ' -> ' + r.after);
  return r.r0.toFixed(2) + ' -> ' + r.after.toFixed(2) + '/s';
});

check('buildings: a building on fresh land is allowed but takes freshBuild times longer', () => {
  const r = rb(`(function () {
    const g = duel(), h = g.players[0], cx = g.cx, cy = g.cy, far = T(g, cx - 10, cy), own = T(g, cx - 4, cy - 4);
    h.gold = 1e5; g.setOwner(far, 0);
    const okFresh = g.build(h, 'fort', far), okOld = g.build(h, 'city', own);
    const t = k => g.buildings.find(b => b.tile === k).doneAt - g.time;
    return { okFresh, okOld, fresh: t(far), old: t(own), want: g.rules.buildTime * g.rules.freshBuild, base: g.rules.buildTime };
  })()`);
  assert(r.okFresh && r.okOld, 'builds refused ' + JSON.stringify(r));
  assert(r.fresh > r.old && Math.abs(r.fresh - r.want) < 1e-9 && Math.abs(r.old - r.base) < 1e-9, 'build times ' + JSON.stringify(r));
  return 'fresh ' + r.fresh + ' s, settled ' + r.old + ' s';
});

check('buildings: any two buildings keep gapAny tiles apart, whatever their kind', () => {
  const r = rb(`(function () {
    const g = mkb(), h = g.players[0], ore = g.ores[0], x = ore % g.w, y = Math.floor(ore / g.w);
    disc(g, h, x, y, 6); g.time += 30; h.gold = 1e6;
    const at = (dx, dy) => (y + dy) * g.w + x + dx, ga = g.rules.gapAny;
    return { ga, city: g.build(h, 'city', at(0, 0)), next: g.canBuild(h, 'barracks', at(1, 0)), diag: g.canBuild(h, 'fort', at(2, 2)),
      far: g.canBuild(h, 'barracks', at(ga, 0)) };
  })()`);
  assert(r.ga >= 2 && r.city, 'setup ' + JSON.stringify(r));
  assert(r.next === 'Too close to another building' && r.diag === 'Too close to another building', 'close allowed ' + JSON.stringify(r));
  assert(r.far === null, 'at gapAny refused: ' + r.far);
  return 'gap ' + r.ga + ' tiles';
});

check('buildings: a Port adds 4 gold/s plus 1 per other port on its sea', () => {
  const r = rb(`(function () {
    const [g, t] = coast(), h = g.players[0];
    const r0 = g.goldRateOf(h);
    if (!g.build(h, 'port', t)) return { err: g.canBuild(h, 'port', t) };
    steps(g, 5.2);
    const one = g.goldRateOf(h);
    // A second port of another player on the same sea: a trade partner for ours.
    const sea = g.seaOf(g.portHome(t));
    let u = -1;
    for (let i = 0; i < g.owner.length; i++) if (g.owner[i] === NEUTRAL && g.isLand(i) && g.portHome(i) >= 0 && g.seaOf(g.portHome(i)) === sea && Math.hypot(i % g.w - t % g.w, Math.floor(i / g.w) - Math.floor(t / g.w)) > 12) { u = i; break; }
    if (u < 0) return { err: 'no second coast tile' };
    const b = g.players[1]; disc(g, b, u % g.w, Math.floor(u / g.w), 2); g.time += 30; b.gold = 100000;
    if (!g.build(b, 'port', u)) return { err: 'second port: ' + g.canBuild(b, 'port', u) };
    steps(g, 5.2);
    return { r0, one, two: g.goldRateOf(h) };
  })()`);
  assert(!r.err, r.err);
  assert(Math.abs(r.one - r.r0 - 4) < 0.05, 'one port: ' + r.r0 + ' -> ' + r.one);
  assert(Math.abs(r.two - r.one - 1) < 0.05, 'trade: ' + r.one + ' -> ' + r.two);
  return r.r0.toFixed(1) + ' -> ' + r.one.toFixed(1) + ' -> ' + r.two.toFixed(1) + '/s';
});

check('buildings: City, Mine and Port change owner on capture; a building in progress is lost', () => {
  const r = rb(`(function () {
    const [g, t] = coast({ gapCity: 1, gapAny: 0 }), h = g.players[0], ore = g.ores[0];
    disc(g, h, ore % g.w, Math.floor(ore / g.w), 2); g.time += 30;
    const city = T(g, t % g.w, Math.floor(t / g.w) + 0);
    const near = g.ores.length ? ore : -1;
    g.build(h, 'port', t); g.build(h, 'mine', ore);
    let c = null; for (const j of g.neighbors(t)) if (g.owner[j] === 0 && !g.buildingMap.has(j) && g.canBuild(h, 'city', j) === null) { c = j; break; }
    g.build(h, 'city', c);
    steps(g, 5.5);
    const o = {};
    g.setOwner(t, 1); g.setOwner(ore, 1); g.setOwner(c, 1);
    o.owners = [g.buildingAt(t).owner, g.buildingAt(ore).owner, g.buildingAt(c).owner];
    o.ship = !!g.buildingAt(t).ship;
    const c2 = [...g.neighbors(c), ...g.neighbors(t)].find(j => g.owner[j] === 0 && !g.buildingMap.has(j) && g.canBuild(h, 'city', j) === null);
    g.build(h, 'city', c2); const before = g.buildings.length; g.setOwner(c2, 1);
    o.lost = g.buildingAt(c2) === null && g.buildings.length === before - 1;
    return o;
  })()`);
  assert(r.owners.join() === '1,1,1', 'owners ' + r.owners);
  assert(r.ship, 'port lost its ship');
  assert(r.lost, 'building in progress survived capture');
  return 'ok';
});

check('buildings: ores are the same for a seed, only on hills and mountains, and never touch game.rand', () => {
  const r = rb(`(function () {
    const a = mkb({}, 5), b = mkb({}, 5), c = mkb({}, 6), off = mkb({ buildings: false }, 5);
    const bad = a.ores.filter(i => a.map.terrain[i] !== HILLS && a.map.terrain[i] !== MOUNTAINS).length;
    let gap = Infinity;
    for (const i of a.ores) for (const j of a.ores) if (i < j) gap = Math.min(gap, Math.hypot(i % a.w - j % a.w, Math.floor(i / a.w) - Math.floor(j / a.w)));
    return { same: a.ores.join() === b.ores.join(), diff: a.ores.join() !== c.ores.join(), n: a.ores.length, bad, gap, rand: a.rand() === off.rand() };
  })()`);
  assert(r.n >= 1 && r.same, 'ores differ for the same seed (' + r.n + ')');
  assert(r.bad === 0, r.bad + ' ores off hills/mountains');
  assert(r.gap >= 12, 'ores only ' + r.gap + ' apart');
  assert(r.diff, 'other seed gave the same ores');
  assert(r.rand, 'ores moved game.rand');
  return r.n + ' ores';
});

check('buildings: buildings false has no ores, no gold and no building', () => {
  const r = rb(`(function () {
    const g = mkb({ buildings: false }), h = g.players[0], [cx, cy] = block(g);
    disc(g, h, cx, cy, 3); g.time += 30; steps(g, 10); h.gold = 9999;
    return [g.ores.length, h.gold === 9999 || h.goldRate, g.build(h, 'city', T(g, cx, cy)), g.buildings.length, h.goldRate, g.capOf(h) === maxTroops(h.tiles)];
  })()`);
  assert(r[0] === 0 && r[2] === false && r[3] === 0 && r[4] === 0 && r[5], 'got ' + r.join());
  const g0 = rb(`(function () { const g = mkb({ buildings: false }); disc(g, g.players[0], 60, 60, 3); steps(g, 10); return g.players[0].gold; })()`);
  assert(g0 === 0, 'gold accrued with buildings off: ' + g0);
  return 'ok';
});

// Bots and buildings: a seeded Europe game, 300 s.
let botStats = null;
check('bot buildings: Medium, Hard and Expert each build a City on average in 300 s', () => {
  const r = run(ctx, `(function () {
    const lineup = [...Array(6).fill('easy'), ...Array(5).fill('medium'), ...Array(4).fill('hard'), ...Array(4).fill('expert')];
    const g = new Game(loadWorldMap('europe'), 11, lineup); g.human.alive = false;
    playStart(g); steps(g, 300);
    const s = {};
    for (const p of g.players) if (p.isBot) {
      const c = s[p.botType] = s[p.botType] || { n: 0, cities: 0, built: 0 };
      c.n++; c.built += Object.values(p.built).reduce((a, b) => a + b, 0);
      c.cities += p.built.city || 0; // built, since a bot may be conquered before 300 s
    }
    return { s, bad: sane(g) };
  })()`);
  assert(!r.bad, r.bad);
  botStats = r.s;
  for (const t of ['medium', 'hard', 'expert']) assert(r.s[t].cities / r.s[t].n >= 1, t + ' cities per bot ' + (r.s[t].cities / r.s[t].n).toFixed(2));
  return ['easy', 'medium', 'hard', 'expert'].map(t => t + ' ' + (r.s[t].cities / r.s[t].n).toFixed(1) + ' cities').join(', ');
});
check('bot buildings: an Expert builds a Mine within 30 s of owning an ore and affording it', () => {
  const r = run(ctx, `(function () {
    const g = new Game(loadWorldMap('europe'), 13, ['expert']); g.human.alive = false;
    playStart(g); steps(g, 10);
    const p = g.players.find(q => q.isBot), ore = g.ores.find(o => g.owner[o] !== p.id && g.owner[o] === NEUTRAL && !g.isWater(o));
    g.setOwner(ore, p.id); g.takenAt[ore] = -1e9; p.gold = 5000;
    steps(g, 30);
    const b = g.buildingAt(ore);
    return { mine: !!b && b.kind === 'mine' && b.owner === p.id };
  })()`);
  assert(r.mine, 'no Mine on the owned ore after 30 s');
  return 'ok';
});
check('bot buildings: Easy builds fewer buildings than Expert over the same game', () => {
  assert(botStats, 'first bot building check did not run');
  const e = botStats.easy.built / botStats.easy.n, x = botStats.expert.built / botStats.expert.n;
  assert(e < x, 'easy ' + e.toFixed(1) + ' vs expert ' + x.toFixed(1));
  return 'easy ' + e.toFixed(1) + ' < expert ' + x.toFixed(1);
});

// ---- Relations. A crafted game on a flat block: human (0) and passive bot 1 with touching discs, bot 2 optional on the other side.
const RH = `
  function rduel(over, third) {
    const g = mkb(Object.assign({ relations: true }, over)), [cx, cy] = block(g);
    disc(g, g.players[0], cx - 5, cy, 5); disc(g, g.players[1], cx + 6, cy, 5);
    if (third) { g.setOwner(T(g, cx - 5, cy), 0); }
    g.players[0].troops = 5000; g.players[1].troops = 5000;
    return g;
  }
  function rtrio(over) {
    const g = mkb(Object.assign({ relations: true }, over)), [cx, cy] = block(g);
    disc(g, g.players[0], cx, cy, 3); disc(g, g.players[1], cx - 8, cy, 4); disc(g, g.players[2], cx + 8, cy, 4);
    return g;
  }
`;
run(bctx, RH);
check('relations: a quiet shared border gains about relPeace per second', () => {
  const [r, want] = run(bctx, `(function () { const g = rduel(); steps(g, 60); return [g.standing(0, 1) - g.rules.relBase, 60 * g.rules.relPeace]; })()`);
  assert(Math.abs(r - want) < 0.1 * want + 1, 'standing after 60 s was ' + r.toFixed(2) + ', expected about ' + want);
  assert(run(bctx, `(function () { const g = rduel(); steps(g, 10); return g.standing(1, 0) === g.standing(0, 1) && g.standing(0, 0) === 0; })()`), 'standing not symmetric');
  return r.toFixed(1) + ' after 60 s';
});
check('relations: an attack costs relHit and the pair gains nothing for relQuiet seconds', () => {
  const r = run(bctx, `(function () {
    const g = rduel(); g.launchAttack(g.players[0], 1, 300);
    const B = g.rules.relBase, s0 = g.standing(0, 1) - B, hit = g.lastHit(1, 0), t0 = g.time, Q = g.rules.relQuiet;
    g.attacks = []; steps(g, Q - 5); const s1 = g.standing(0, 1) - B;
    steps(g, 20); const s2 = g.standing(0, 1) - B;
    return { s0, s1, s2, hit, t0, H: g.rules.relHit };
  })()`);
  assert(Math.abs(r.s0 + r.H) < 1e-6, 'standing right after the attack ' + r.s0);
  assert(r.hit === r.t0, 'lastHit not recorded');
  assert(Math.abs(r.s1 + r.H) < 1e-6, 'standing moved during the quiet time: ' + r.s1);
  assert(r.s2 > r.s1, 'no gain after the quiet time');
  return 'hit ' + r.s0 + ', after 25 s ' + r.s1.toFixed(2) + ', after 45 s ' + r.s2.toFixed(2);
});
check('relations: below 0 standing climbs at half speed', () => {
  const r = run(bctx, `(function () {
    const a = rduel(), b = rduel(); a.addStanding(0, 1, -50); b.addStanding(0, 1, 0);
    steps(a, 20); steps(b, 20); return [a.standing(0, 1) + 40, b.standing(0, 1) - 10, 20 * a.rules.relPeace];
  })()`);
  assert(r[2] > 2 && Math.abs(r[0] - r[2] / 2) < 0.1 * r[2] && Math.abs(r[1] - r[2]) < 0.1 * r[2], 'gains ' + r.map(v => v.toFixed(2)) + ', expected about half and full');
  return 'gains ' + r.map(v => v.toFixed(1)).join(' and ') + ' over 20 s';
});
check('relations: standing stays within -100 and 100', () => {
  const r = run(bctx, `(function () {
    const g = rduel(); g.addStanding(0, 1, 95); steps(g, 30); const hi = g.standing(0, 1);
    g.addStanding(0, 1, -500); const lo = g.standing(0, 1);
    for (let i = 0; i < 5; i++) { g.attacks = []; g.launchAttack(g.players[0], 1, 100); g.launchAttack(g.players[1], 0, 100); steps(g, 5); }
    return [hi, lo, g.standing(0, 1)];
  })()`);
  assert(r[0] === 100 && r[1] === -100 && r[2] >= -100, 'values ' + r);
  return r.join(' ');
});
check('relations: a Friendly neighbour pays relTrade gold per second, capped at relTradeMax', () => {
  const r = run(bctx, `(function () {
    const rate = (over, f1, f2) => { const g = rtrio(over); g.addStanding(0, 1, f1); g.addStanding(0, 2, f2); g.relNext = 0; steps(g, 2); return g.players[0].goldRate; };
    return { none: rate({}, 0, 0), one: rate({}, 50, 0), two: rate({}, 50, 80), capped: rate({ relTradeMax: 1 }, 50, 80), off: rate({ relations: false }, 50, 80), weak: rate({}, 20, 20) };
  })()`);
  assert(Math.abs(r.one - r.none - 1) < 0.05, 'one friend adds ' + (r.one - r.none));
  assert(Math.abs(r.two - r.none - 2) < 0.05, 'two friends add ' + (r.two - r.none));
  assert(Math.abs(r.capped - r.none - 1) < 0.05, 'cap of 1 adds ' + (r.capped - r.none));
  assert(Math.abs(r.off - r.none) < 0.05, 'relations off still trades');
  assert(Math.abs(r.weak - r.none) < 0.05, 'standing below relFriend trades');
  return 'none ' + r.none.toFixed(2) + ', one +1, two +2, cap 1 +1';
});
check('relations: with relations false standing never moves', () => {
  const r = run(bctx, `(function () {
    const g = rduel({ relations: false }); g.launchAttack(g.players[0], 1, 300); steps(g, 60);
    return [g.standing(0, 1), g.players[0].tradeGold || 0, g.lastHit(0, 1) > 0];
  })()`);
  assert(r[0] === 0 && r[1] === 0, 'standing ' + r[0] + ' trade ' + r[1]);
  return 'standing 0, last hit still tracked: ' + r[2];
});
check('relations: a bot spares a player at or above its CALM standing, never a neutral or a nearly dead one', () => {
  const r = run(bctx, `(function () {
    const g = rtrio({}), p = g.players[1], q = g.players[2], count = () => { let n = 0; for (let i = 0; i < 2000; i++) if (spares(g, p, q)) n++; return n; };
    p.botType = 'medium'; const zero = count();
    g.addStanding(1, 2, CALM.medium - 1 - g.standing(1, 2)); const below = count();
    g.addStanding(1, 2, 1); const friend = count();
    q.tiles = 10; const dying = count();
    return { zero, below, friend, dying };
  })()`);
  assert(r.zero === 0 && r.below === 0, 'spared below CALM: ' + r.zero + ', ' + r.below);
  assert(r.friend === 2000, 'friend at CALM spared ' + r.friend + ' of 2000');
  assert(r.dying === 0, 'a nearly dead player was spared');
  return 'of 2000: neutral ' + r.zero + ', below ' + r.below + ', friend ' + r.friend + ', nearly dead ' + r.dying;
});
check('relations: bots open fewer attacks on a friend over whole games', () => {
  const r = run(bctx, `(function () {
    function hits(friend) {
      let n = 0;
      for (let seed = 1; seed <= 5; seed++) {
        const g = new Game(generateMap(160, 100, 500 + seed), 500 + seed, BOT_LINEUP, { relations: true }); g.human.alive = false;
        const orig = g.launchAttack.bind(g);
        g.launchAttack = (p, t, tr, aim) => { if (t !== NEUTRAL && !g.sendingAt(p.id, t)) n++; return orig(p, t, tr, aim); };
        playStart(g);
        const keep = () => { if (friend) for (let a = 1; a < g.players.length; a++) for (let b = a + 1; b < g.players.length; b++) if (g.standing(a, b) < 100) g.addStanding(a, b, 100); };
        for (let t = 0; t < 40; t++) { keep(); steps(g, 1); }
      }
      return n;
    }
    return { plain: hits(false), friends: hits(true) };
  })()`);
  assert(r.friends < r.plain * 0.8, 'attacks with friends ' + r.friends + ' vs ' + r.plain);
  return 'fresh player attacks: ' + r.plain + ' without friendship, ' + r.friends + ' with';
});

check('relations: off by default, and a default game never changes standing or trade', () => {
  const r = run(bctx, `(function () {
    const g = mkb(); g.launchAttack(g.players[0], 1, 300); steps(g, 60);
    const duel = mkb(); const [cx, cy] = block(duel); disc(duel, duel.players[0], cx - 5, cy, 5); disc(duel, duel.players[1], cx + 6, cy, 5);
    duel.launchAttack(duel.players[0], 1, 300); steps(duel, 60);
    let all = true; for (const h of [g, duel]) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) if (h.standing(a, b) !== 0) all = false;
    return { all, trade: duel.players[0].tradeGold || 0, rel: ECON.relations, rules: duel.rules.relations };
  })()`);
  assert(r.rel === false && r.rules === false && r.all && r.trade === 0, JSON.stringify(r));
  return 'all standings 0 after a fight and 60 s';
});
check('relations: a trading friend adds relTradeCap to the troop cap (and gold); a non-friend and relations off add nothing', () => {
  const r = run(bctx, `(function () {
    const out = {};
    for (const [k, over, s] of [['friend', {}, 60], ['plain', {}, 0], ['off', { relations: false }, 60]]) {
      const g = rduel(over), p = g.players[0];
      g.addStanding(0, 1, s); g.addStanding(1, 0, s); g.relNext = 0; steps(g, 0.1);
      if (k === 'off') p.tradeFriends = 2; // a leftover count must not count without the rule
      const c1 = g.capOf(p), n = p.tradeFriends || 0; p.tradeFriends = 0;
      out[k] = { ratio: c1 / g.capOf(p), n, gold: p.tradeGold || 0 }; p.tradeFriends = n;
    }
    out.R = rduel().rules;
    return out;
  })()`);
  const R = r.R;
  assert(r.friend.n === 1 && Math.abs(r.friend.ratio - (1 + R.relTradeCap)) < 1e-9 && r.friend.gold === R.relTrade, 'friend ' + JSON.stringify(r.friend));
  assert(r.plain.n === 0 && r.plain.ratio === 1, 'not friends ' + JSON.stringify(r.plain));
  assert(r.off.ratio === 1 && r.off.gold === 0, 'relations off ' + JSON.stringify(r.off));
  return 'friend x' + r.friend.ratio.toFixed(2) + ' cap, +' + r.friend.gold + ' gold/s';
});
check('relations: every pair starts at relBase', () => {
  const r = run(bctx, `(function () {
    const g = rduel(); const v = []; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) if (a !== b) v.push(g.standing(a, b));
    return { v, base: g.rules.relBase };
  })()`);
  assert(r.base === 10 && r.v.every(x => x === r.base), 'standings ' + r.v);
  return 'all ' + r.base;
});
check('relations: a non-bordering pair drifts toward relBase by relDrift per second and stops there', () => {
  const r = run(bctx, `(function () {
    const out = {};
    for (const [k, start] of [['up', -30], ['down', 70], ['near', 10.1]]) {
      const g = rtrio(); g.addStanding(1, 2, start - g.rules.relBase); g.relNext = 0;
      const s0 = g.standing(1, 2); steps(g, 10); const s10 = g.standing(1, 2); steps(g, 400); out[k] = [s0, s10, g.standing(1, 2)];
    }
    out.D = rtrio().rules.relDrift; out.B = rtrio().rules.relBase;
    return out;
  })()`);
  const D = r.D, B = r.B;
  assert(Math.abs(r.up[1] - (r.up[0] + 10 * D)) < 0.3 && r.up[2] === B, 'from below ' + r.up);
  assert(Math.abs(r.down[1] - (r.down[0] - 10 * D)) < 0.3 && r.down[2] === B, 'from above ' + r.down);
  assert(r.near[2] === B, 'did not stop at base without overshoot: ' + r.near);
  return 'from -30: ' + r.up[1].toFixed(1) + ' after 10 s; from 70: ' + r.down[1].toFixed(1) + '; both end at ' + B;
});
check('relations: a bordering pair does not drift to relBase', () => {
  const r = run(bctx, `(function () { const g = rduel(); g.addStanding(0, 1, 50); steps(g, 10); return [g.standing(0, 1), g.rules.relBase + 50]; })()`);
  assert(r[0] > r[1], 'bordering pair standing ' + r);
  return 'ok';
});
check('relations: a hit ripples to third parties by relRipple x relHit (friends of the victim, enemies of the victim, not neutrals)', () => {
  const r = run(bctx, `(function () {
    const g = rtrio({}); g.addPlayer('C', [1, 2, 3], 'easy'); g.addPlayer('D', [3, 2, 1], 'easy');
    for (const p of g.players) p.spawned = true;
    // attacker 0 opens on victim 1; 2 is friendly with 1, 3 is hostile with 1, 4 neutral with 1
    g.addStanding(2, 1, 60 - g.standing(2, 1)); g.addStanding(3, 1, -20 - g.standing(3, 1));
    const before = [2, 3, 4].map(c => g.standing(c, 0)), s01 = g.standing(0, 1);
    g.noteSend(0, 1, true);
    const after = [2, 3, 4].map(c => g.standing(c, 0));
    return { before, after, s01, s01a: g.standing(0, 1), H: g.rules.relHit, K: g.rules.relRipple, c41: g.standing(4, 1) };
  })()`);
  const d = r.after.map((v, i) => v - r.before[i]), want = r.K * r.H;
  assert(Math.abs(d[0] + want) < 1e-4, 'friend of victim moved ' + d[0] + ', expected ' + -want);
  assert(Math.abs(d[1] - want) < 1e-4, 'enemy of victim moved ' + d[1] + ', expected ' + want);
  assert(d[2] === 0, 'neutral moved ' + d[2]);
  assert(Math.abs(r.s01a - (r.s01 - r.H)) < 1e-4, 'direct hit not applied');
  return 'friend ' + d[0].toFixed(2) + ', enemy +' + d[1].toFixed(2) + ', neutral ' + d[2];
});

check('buildings: capturing a City does not raise your next City price; building one does', () => {
  const r = rb(`(function () {
    const g = duel({ gapCity: 1 }), h = g.players[0], b = g.players[1], theirs = T(g, g.cx + 6, g.cy);
    const p0 = g.price(h, 'city');
    g.build(b, 'city', theirs); steps(g, 5.5); calm(g);
    g.setOwner(theirs, 0);
    const held = g.buildingAt(theirs), p1 = g.price(h, 'city');
    g.build(h, 'city', T(g, g.cx - 6, g.cy)); const p2 = g.price(h, 'city');
    return { p0, p1, p2, kept: !!held && held.owner === 0 };
  })()`);
  assert(r.kept, 'the City was not captured');
  assert(r.p1 === r.p0, 'captured City raised the price: ' + r.p0 + ' -> ' + r.p1);
  assert(r.p2 > r.p1, 'building a City did not raise the price: ' + r.p1 + ' -> ' + r.p2);
  return r.p0 + ' -> ' + r.p1 + ' (captured) -> ' + r.p2 + ' (built)';
});

// ---- Capital (rules.capital): one free building per player when the start window ends.
check('capital: every spawned player gets one on the start tile when the start ends; none before', () => {
  const r = rb(`(function () {
    const g = new Game(generateMap(220, 140, 4242), 4242, BOT_LINEUP); g.human.alive = true;
    const before = g.buildings.length; playStart(g);
    const out = g.players.filter(p => p.spawned && p.alive).map(p => { const c = g.buildings.filter(b => b.kind === 'capital' && b.owner === p.id); return { n: c.length, done: c[0] && c[0].done, ok: c[0] && c[0].tile === g.nearestOwned(p, p.spawnY * g.w + p.spawnX), own: c[0] && g.owner[c[0].tile] === p.id }; });
    return { before, out, total: g.buildings.length, spawned: g.players.filter(p => p.spawned && p.alive).length };
  })()`);
  assert(r.before === 0, 'capital before the start ended');
  assert(r.out.length > 5 && r.out.every(o => o.n === 1 && o.done && o.ok && o.own), 'capital per player: ' + JSON.stringify(r.out));
  assert(r.total === r.spawned, 'buildings ' + r.total + ' for ' + r.spawned + ' players');
  return r.spawned + ' capitals';
});
check('capital: capOf adds capitalCap and goldRateOf capitalGold; canBuild refuses it; spacing counts it', () => {
  const r = rb(`(function () {
    const g = duel(), h = g.players[0], at = T(g, g.cx - 6, g.cy);
    const c0 = g.capOf(h), r0 = g.goldRateOf(h), why = g.canBuild(h, 'capital', T(g, g.cx - 8, g.cy));
    g.foundCapital(h, at); steps(g, 0.1);
    const near = g.canBuild(h, 'fort', T(g, g.cx - 6, g.cy + 2)), far = g.canBuild(h, 'fort', T(g, g.cx - 6, g.cy + 4));
    return { c0, c1: g.capOf(h), r0, r1: g.goldRateOf(h), why, near, far, again: g.foundCapital(h, T(g, g.cx - 9, g.cy)), R: g.rules };
  })()`);
  assert(Math.abs(r.c1 / r.c0 - (1 + r.R.capitalCap)) < 1e-9, 'cap ratio ' + r.c1 / r.c0);
  assert(Math.abs(r.r1 - r.r0 - r.R.capitalGold) < 1e-9, 'gold ' + (r.r1 - r.r0));
  assert(r.why, 'canBuild allowed a capital');
  assert(r.near === 'Too close to another building' && r.far === null, 'spacing ' + r.near + ' / ' + r.far);
  assert(r.again === false, 'second capital for one player');
  return 'x' + (r.c1 / r.c0).toFixed(2) + ' cap, +' + (r.r1 - r.r0) + ' gold/s';
});
check('capital: land within capitalGuard costs attackers more, not beyond; a Siege camp cancels it', () => {
  const r = rb(`(function () {
    const g = duel(), h = g.players[0], b = g.players[1], cx = g.cx, cy = g.cy;
    const near = T(g, cx + 6, cy), edge = T(g, cx + 5, cy + 0), far = T(g, cx + 1, cy);
    calm(g); const c0 = [near, far].map(t => g.tileCost(t, 1, 0));
    g.foundCapital(b, T(g, cx + 5, cy)); calm(g);
    const c1 = [near, far].map(t => g.tileCost(t, 1, 0));
    g.build(h, 'siege', T(g, cx - 1, cy)); steps(g, 5.5); calm(g);
    const c2 = g.tileCost(near, 1, 0);
    return { c0, c1, c2, boost: g.rules.capitalBoost };
  })()`);
  assert(Math.abs(r.c1[0] / r.c0[0] - (1 + r.boost)) < 1e-9, 'near ratio ' + r.c1[0] / r.c0[0]);
  assert(r.c1[1] === r.c0[1], 'far tile changed ' + r.c1[1] + ' vs ' + r.c0[1]);
  assert(r.c2 < r.c1[0] * 0.99, 'siege did not cancel the guard: ' + r.c2 + ' vs ' + r.c1[0]);
  return 'x' + (r.c1[0] / r.c0[0]).toFixed(2) + ' near, x1 far';
});
check('capital: taken => owner -25% troops, taker steals half the gold, building gone; Diplomacy doubles the standing hit', () => {
  const r = rb(`(function () {
    const g = duel({ relations: true }), h = g.players[0], b = g.players[1], at = T(g, g.cx + 6, g.cy);
    g.foundCapital(b, at); b.troops = 4000; b.gold = 1000; h.gold = 10;
    const s0 = g.standing(0, 1);
    g.setOwner(at, 0);
    return { troops: b.troops, bg: b.gold, hg: h.gold, gone: g.buildingAt(at) === null, n: g.buildings.length, lost: b.capitalLostAt, s: g.standing(0, 1) - s0, H: g.rules.relHit, taken: g.capitalsTaken };
  })()`);
  assert(Math.abs(r.troops - 3000) < 1e-6, 'troops ' + r.troops);
  assert(Math.abs(r.bg - 500) < 1e-6 && Math.abs(r.hg - 510) < 1e-6, 'gold ' + r.bg + ' / ' + r.hg);
  assert(r.gone && r.n === 0 && r.lost !== undefined, 'capital not removed / not recorded');
  assert(Math.abs(r.s + 2 * r.H) < 1e-6, 'standing moved ' + r.s + ', expected ' + -2 * r.H);
  return 'troops 4000 -> 3000, gold 500 moved, standing ' + r.s;
});
check('capital: refounded after capitalRefound s on a finished City (converted), else on own land', () => {
  const r = rb(`(function () {
    const out = {};
    for (const withCity of [true, false]) {
      const g = duel({ gapCity: 1 }), h = g.players[0], b = g.players[1], at = T(g, g.cx + 6, g.cy), city = T(g, g.cx + 9, g.cy + 3);
      if (withCity) { g.build(b, 'city', city); steps(g, 5.5); }
      g.foundCapital(b, at); g.setOwner(at, 0); calm(g);
      steps(g, 58); const early = g.capitalOf(b) !== null;
      steps(g, 3);
      const c = g.capitalOf(b);
      out[withCity ? 'city' : 'plain'] = { early, c: !!c, onCity: c && c.tile === city, cityLeft: g.buildings.some(x => x.kind === 'city' && x.owner === 1), own: c && g.owner[c.tile] === 1, done: c && c.done, atOld: c && c.tile === at };
    }
    return out;
  })()`);
  assert(!r.city.early && !r.plain.early, 'refounded too early');
  assert(r.city.c && r.city.onCity && !r.city.cityLeft, 'city not converted: ' + JSON.stringify(r.city));
  assert(r.plain.c && r.plain.own && r.plain.done && !r.plain.atOld, 'no-city refound: ' + JSON.stringify(r.plain));
  return 'ok';
});
check('capital: ECON.capital false => no capitals, no effects, no refound', () => {
  const r = rb(`(function () {
    const g = new Game(generateMap(220, 140, 4242), 4242, BOT_LINEUP, { capital: false }); playStart(g);
    const none = g.buildings.length;
    const h = g.players[0], base = g.goldRateOf(h);
    const d = duel({ capital: false }), b = d.players[1], at = T(d, d.cx + 6, d.cy);
    d.foundCapital(b, at); const wasOn = d.capitalOn();
    return { none, wasOn, why: d.canBuild(d.players[0], 'capital', T(d, d.cx - 6, d.cy)) };
  })()`);
  assert(r.none === 0, 'capitals placed with capital:false: ' + r.none);
  assert(r.wasOn === false, 'capitalOn true');
  const q = rb(`(function () {
    const g = duel({ capital: false }), b = g.players[1], at = T(g, g.cx + 6, g.cy);
    b.capitalLostAt = g.time - 100; steps(g, 1);
    return g.capitalOf(b) === null;
  })()`);
  assert(q, 'refounded with capital:false');
  return 'ok';
});

// ---- Teams (P30). tgame: a crafted game with `teams` (a team number per player id, id 0 = human), passive bots,
// everyone spawned, phase play. carve gives the land out in row order by share; chain puts discs touching in a row.
rb(`
  function tgame(teams, over, seed) {
    seed = seed || 31676;
    const g = new Game(generateMap(220, 140, seed), seed, teams.slice(1).map(() => 'easy'), Object.assign({ teams }, over || {}));
    for (const p of g.players) { if (p.isBot) p.passive = true; p.spawned = true; }
    g.phase = 'play'; g.time = 100;
    return g;
  }
  function carve(g, ids, fracs) {
    const land = [];
    for (let i = 0; i < g.w * g.h; i++) if (g.isLand(i)) land.push(i);
    let pos = 0;
    ids.forEach((id, n) => { const cnt = Math.floor(land.length * fracs[n]); for (let c = 0; c < cnt; c++) g.setOwner(land[pos++], id); });
  }
  // Discs of radius 3, 6 tiles apart, so each touches the next one: ids[0] at cx-6, ids[1] at cx, ids[2] at cx+6.
  function chain(g, ids, gapLast) {
    const [cx, cy] = block(g);
    ids.forEach((id, k) => disc(g, g.players[id], cx + (k - 1) * 6 + (gapLast && k === 2 ? 3 : 0), cy, 3));
    return [cx, cy];
  }
  // A game where every player has a passive team-mate-or-not neighbour chain and a human who is out of the picture.
  function startedGame(teams, lineup, seed, mapKey) {
    const g = new Game(mapKey ? loadWorldMap(mapKey) : generateMap(220, 140, seed), seed, lineup, { teams });
    return g;
  }
`);

check('teams: attack and boat at a teammate refused, at an enemy started', () => {
  const r = rb(`(function () {
    const g = tgame([0, 0, 1]), a = g.players[0], b = g.players[1], e = g.players[2];
    chain(g, [0, 1, 2]);
    a.troops = b.troops = e.troops = 5000;
    const out = {};
    out.atkMate = g.launchAttack(a, 1, 500); out.atkEnemy = g.launchAttack(b, 2, 500);
    out.attacks = g.attacks.map(t => t.attacker + '>' + t.target).join(',');
    const [c, t] = coast({ teams: [0, 0, 1] }), h = c.players[0], m = c.players[1], f = c.players[2];
    // the teammate gets a coast spot, the enemy the first coast spot a boat can reach
    const t1 = coastNear(c, t, 8, 0, t);
    disc(c, m, t1 % c.w, Math.floor(t1 / c.w), 1);
    let t2 = -1;
    for (let i = 0; i < c.w * c.h && t2 < 0; i++) {
      if (!c.isLand(i) || c.portHome(i) < 0 || c.owner[i] !== NEUTRAL || Math.hypot(i % c.w - t % c.w, Math.floor(i / c.w) - Math.floor(t / c.w)) < 8) continue;
      c.setOwner(i, 2);
      if (c.sendBoat(h, 2, null, 1000)) { c.boats.pop(); h.troops = 5000; t2 = i; } else c.setOwner(i, NEUTRAL);
    }
    out.found = t2;
    const before = c.boats.length;
    out.boatMate = c.sendBoat(h, 1, null, 1000); out.boatEnemy = c.sendBoat(h, 2, null, 1000);
    out.boats = c.boats.length - before;
    return out;
  })()`);
  assert(r.atkMate === false, 'attack at a teammate was started');
  assert(r.atkEnemy === true && r.attacks === '1>2', 'attack at an enemy not started: ' + r.attacks);
  assert(r.boatMate === false, 'boat at a teammate was started');
  assert(r.boatEnemy === true && r.boats === 1, 'boat at an enemy not started: ' + JSON.stringify(r));
  return 'ok';
});

check('teams: ally is symmetric, and in free-for-all ally(a, b) is a === b', () => {
  const r = rb(`(function () {
    const t = [0, 1, 0, 1, 2, 2], g = tgame(t), f = tgame([0, 0, 0, 0], { teams: [] }), bad = [];
    for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) {
      if (g.ally(a, b) !== g.ally(b, a)) bad.push('asym ' + a + b);
      if (g.ally(a, b) !== (a === b || t[a] === t[b])) bad.push('team ' + a + b);
    }
    for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) if (f.ally(a, b) !== (a === b)) bad.push('ffa ' + a + b);
    return { bad, off: f.teamsOn, neg: g.ally(-1, 0) || g.ally(0, -1) };
  })()`);
  assert(r.bad.length === 0, 'ally wrong: ' + r.bad.join(' '));
  assert(r.off === false && r.neg === false, 'FFA teamsOn or ally with neutral');
  return 'ok';
});

check('teams: team win at 80% combined land, outcome win/null, clock tie goes to troops', () => {
  const r = rb(`(function () {
    const o = {};
    let g = tgame([0, 0, 0, 1, 1]);
    carve(g, [1, 2, 3, 4], [0.39, 0.39, 0.1, 0.05]); o.below = g.teamWinner();
    g = tgame([0, 0, 0, 1, 1]);
    carve(g, [1, 2, 3, 4], [0.41, 0.41, 0.1, 0.05]);
    o.team = g.teamWinner(); o.each = g.players[1].tiles < g.landTiles * 0.8 && g.players[2].tiles < g.landTiles * 0.8; o.win = g.winner() === null ? 'no player winner' : 'player winner';
    g.players[0].alive = false; o.humanDeadWin = g.outcome();
    g = tgame([0, 0, 0, 1, 1]);
    carve(g, [1, 2, 3, 4], [0.3, 0.3, 0.2, 0.15]); g.players[0].alive = false; o.fighting = g.outcome(); o.fightingW = g.teamWinner();
    g = tgame([0, 0, 0, 1, 1]);
    carve(g, [3, 4], [0.45, 0.45]); o.lose = g.outcome();
    g = tgame([0, 1]); carve(g, [0, 1], [0.3, 0.3]); g.time = g.rules.matchTime;
    g.players[0].troops = 100; g.players[1].troops = 200; o.tieMoreTroops1 = g.teamWinner();
    g.players[0].troops = 300; o.tieMoreTroops0 = g.teamWinner();
    g.players[0].troops = 200; o.tieNumber = g.teamWinner();
    g.freeplay = true; o.freeplay = g.teamWinner();
    const f = new Game(generateMap(220, 140, 5), 5, ['easy', 'easy']); o.ffa = f.teamWinner();
    return o;
  })()`);
  assert(r.below === null, 'a team below 80% won: ' + r.below);
  assert(r.team === 0 && r.each, 'team 0 did not win at 80% combined: ' + r.team);
  assert(r.humanDeadWin === 'win', 'human dead, team won: ' + r.humanDeadWin);
  assert(r.fighting === null && r.fightingW === null, 'human dead while the match is on: ' + r.fighting);
  assert(r.lose === 'lose' || r.lose === null, 'unexpected ' + r.lose);
  assert(r.tieMoreTroops1 === 1 && r.tieMoreTroops0 === 0 && r.tieNumber === 0, 'clock tie: ' + [r.tieMoreTroops1, r.tieMoreTroops0, r.tieNumber]);
  assert(r.freeplay === null && r.ffa === null, 'freeplay or FFA teamWinner not null');
  return 'ok';
});

check('teams: hostile is false between teammates, and a warship leaves a teammate boat alone', () => {
  const r = rb(`(function () {
    const g = tgame([0, 0, 1]), o = { h01: g.hostile(0, 1), h10: g.hostile(1, 0), h02: g.hostile(0, 2), h12: g.hostile(1, 2) };
    for (const teams of [[0, 0, 1], [0, 1, 1]]) {
      const [c, t] = coast({ teams }), port = fakePort(c, 0, t);
      const boat = stuckBoat(c, t, 100, 10);   // owner 1, close to the port
      for (let k = 0; k < 60 && c.boats.indexOf(boat) >= 0; k++) c.step();
      o[teams.join('')] = { sunk: c.boats.indexOf(boat) < 0, splash: c.splashes.length, target: port.ship.target === boat };
    }
    return o;
  })()`);
  assert(r.h01 === false && r.h10 === false && r.h02 === true && r.h12 === true, 'hostile: ' + JSON.stringify([r.h01, r.h10, r.h02, r.h12]));
  assert(r['001'].sunk === false && r['001'].splash === 0, 'warship took a teammate boat: ' + JSON.stringify(r['001']));
  assert(r['011'].sunk === true, 'control: warship did not sink an enemy boat: ' + JSON.stringify(r['011']));
  return 'ok';
});

check('teams: trade network counts touching teammates, capped, and FFA is unchanged', () => {
  const r = rb(`(function () {
    const o = {};
    let g = tgame([1, 0, 0, 0]); g.players[0].spawned = false; chain(g, [1, 2, 3]); g.stepTeamNet();
    o.chain = [1, 2, 3].map(i => g.players[i].net); o.human = g.players[0].net || 0;
    const h = g.players[2], base = maxTroops(h.tiles);
    o.capRatio = g.capOf(h) / base;
    const g0 = g.goldRateOf(h); h.net = 0; o.goldRatio = g0 / g.goldRateOf(h);
    g = tgame([1, 0, 0, 0]); g.players[0].spawned = false; chain(g, [1, 2, 3], true); g.stepTeamNet();
    o.split = [1, 2, 3].map(i => g.players[i].net);
    g = tgame([1, 0, 0, 0], { teamNetMax: 1 }); g.players[0].spawned = false; chain(g, [1, 2, 3]); g.stepTeamNet();
    o.capped = [1, 2, 3].map(i => g.players[i].net);
    g = tgame([1, 0, 0, 0]); g.players[0].spawned = false; chain(g, [1, 2, 3]); g.players[3].alive = false; g.stepTeamNet();
    o.dead = [1, 2, 3].map(i => g.players[i].net);
    const mk = over => { const f = new Game(generateMap(220, 140, 31676), 31676, ['easy', 'easy'], over); for (const p of f.players) p.spawned = true; f.phase = 'play'; f.time = 100; chain(f, [0, 1, 2]); return f; };
    const f1 = mk({}), f2 = mk({ teams: [] });
    f2.players.forEach(p => { p.net = 2; });
    f2.stepTeamNet = null;
    o.ffa = f1.players.every((p, i) => f1.capOf(p) === f2.capOf(f2.players[i]) && f1.goldRateOf(p) === f2.goldRateOf(f2.players[i]));
    return o;
  })()`);
  assert(r.chain.join() === '2,2,2', 'chain nets ' + r.chain);
  assert(Math.abs(r.capRatio - 1.08) < 1e-9, 'cap ratio ' + r.capRatio);
  assert(Math.abs(r.goldRatio - 1.2) < 1e-9, 'gold ratio ' + r.goldRatio);
  assert(r.split.join() === '1,1,0', 'split nets ' + r.split);
  assert(r.capped.join() === '1,1,1', 'capped nets ' + r.capped);
  assert(r.dead.join() === '1,1,0', 'dead member nets ' + r.dead);
  assert(r.ffa === true, 'FFA capOf/goldRateOf changed');
  return 'ok';
});

check('teams: 5v5 everyone spawns and teammates start closer than enemies (generated and smallest real map)', () => {
  const r = rb(`(function () {
    let small = null, sl = Infinity;
    for (const k of Object.keys(WORLD_MAPS)) { const m = loadWorldMap(k); let n = 0; for (const t of m.terrain) if (t !== WATER) n++; if (n < sl) { sl = n; small = k; } }
    const teams = [0, 0, 0, 0, 0, 1, 1, 1, 1, 1], out = { small, land: sl };
    for (const key of ['generated', small]) {
      const g = startedGame(teams, Array(9).fill('medium'), 7919, key === 'generated' ? null : key);
      playStart(g);
      const ps = g.players, d = (a, b) => Math.hypot(a.spawnX - b.spawnX, a.spawnY - b.spawnY);
      const res = { spawned: ps.filter(p => p.spawned).length, rows: [] };
      for (const t of [0, 1]) {
        let tm = 0, tn = 0, en = 0, ec = 0;
        for (const a of ps) for (const b of ps) { if (a === b || a.team !== t || !a.spawned || !b.spawned) continue; if (b.team === t) { tm += d(a, b); tn++; } else { en += d(a, b); ec++; } }
        res.rows.push([+(tm / tn).toFixed(1), +(en / ec).toFixed(1)]);
      }
      out[key] = res;
    }
    return out;
  })()`);
  for (const key of ['generated', r.small]) {
    const x = r[key];
    assert(x.spawned === 10, key + ': only ' + x.spawned + ' spawned');
    for (const [mate, enemy] of x.rows) assert(mate < enemy, key + ': teammates ' + mate + ' not closer than enemies ' + enemy);
  }
  return r.small + ' (' + r.land + ' land): ' + JSON.stringify(r[r.small].rows);
});

check('teams: 3v3 bot game, 2000 ticks, no attack or boat between teammates', () => {
  const r = rb(`(function () {
    const g = startedGame([0, 0, 0, 0, 1, 1, 1], ['hard', 'medium', 'hard', 'hard', 'medium', 'hard'], 4242);
    g.human.alive = false;
    let bad = 0, started = 0;
    const ol = g.launchAttack.bind(g), ob = g.sendBoat.bind(g);
    g.launchAttack = (p, t, tr, aim) => { const al = t >= 0 && g.ally(p.id, t), ok = ol(p, t, tr, aim); if (ok) { started++; if (al) bad++; } return ok; };
    g.sendBoat = (p, t, ...rest) => { const al = t >= 0 && g.ally(p.id, t), ok = ob(p, t, ...rest); if (ok) { started++; if (al) bad++; } return ok; };
    playStart(g);
    for (let k = 0; k < 2000; k++) g.step();
    return { bad, started, sane: sane(g) };
  })()`);
  assert(r.bad === 0, r.bad + ' attacks or boats started at a teammate');
  assert(!r.sane, 'bad value: ' + r.sane);
  assert(r.started > 0, 'no attacks at all (test is empty)');
  return r.started + ' started, none at a teammate';
});

check('teams: 2v2 same seed twice gives identical tile counts', () => {
  const t = () => rb(`(function () {
    const g = startedGame([0, 0, 0, 1, 1], ['hard', 'hard', 'hard', 'hard'], 9090);
    g.human.alive = false; playStart(g); steps(g, 90); return tiles(g) + '|' + g.players.map(p => Math.round(p.troops)).join(',');
  })()`);
  const a = t(), b = t();
  assert(a === b, a + ' vs ' + b);
  return a.split('|')[0];
});

check('teams: troop sends refused to a non-touching teammate and to an enemy, and conserve troops', () => {
  const r = rb(`(function () {
    const g = tgame([1, 0, 0, 1, 0]), [A, B, E, D] = [1, 2, 3, 4].map(i => g.players[i]), o = {};
    g.players[0].spawned = false;
    const [cx, cy] = chain(g, [1, 2, 3]);
    let far = -1;
    for (let i = 0; i < g.w * g.h && far < 0; i++) if (g.isLand(i) && Math.hypot(i % g.w - cx, Math.floor(i / g.w) - cy) > 50) far = i;
    disc(g, D, far % g.w, Math.floor(far / g.w), 2);
    for (const p of [A, B, E, D]) p.troops = 5000;
    o.toFar = g.sendTroops(A, D, 100); o.toEnemy = g.sendTroops(B, E, 100); o.farEnemy = g.sendTroops(A, E, 100);
    o.self = g.sendTroops(A, A, 100);
    // B has room for 100 more; two sends of 150 and 150 fit the in-flight limit, the third is refused
    g.stepTeamNet(); const cap = g.capOf(B); B.troops = cap - 100;
    o.s1 = g.sendTroops(A, B, 150); o.s2 = g.sendTroops(A, B, 150); o.s3 = g.sendTroops(A, B, 150);
    o.inflight = g.transfers.length; o.aTroops = A.troops;
    o.arrow = g.transfers[0] && Math.abs(g.transfers[0].tx - g.transfers[0].x) <= 2 && g.transfers[0].tx > g.transfers[0].x;
    steps(g, 1); o.stillFlying = g.transfers.length;
    steps(g, 2); o.gone = g.transfers.length;
    o.bTroops = B.troops; o.bCap = g.capOf(B);
    // the sender falls while a send is in flight: whatever the receiver cannot take is lost
    B.troops = g.capOf(B); o.s4 = g.sendTroops(A, B, 80); g.eliminate(A); steps(g, 3);
    const S = g.sendStats; o.stats = S; o.sum = S.taken + S.returned + S.lost;
    return o;
  })()`);
  assert(!r.toFar && !r.toEnemy && !r.farEnemy && !r.self, 'refusals: ' + JSON.stringify([r.toFar, r.toEnemy, r.farEnemy, r.self]));
  assert(r.s1 && r.s2 && !r.s3 && r.inflight === 2, 'in-flight limit: ' + JSON.stringify([r.s1, r.s2, r.s3, r.inflight]));
  assert(r.arrow, 'send arrow points the wrong way');
  assert(r.stillFlying === 2 && r.gone === 0, 'send delay: ' + r.stillFlying + ' then ' + r.gone);
  assert(r.bTroops <= r.bCap + 1e-6, 'receiver ended above cap: ' + r.bTroops + ' > ' + r.bCap);
  assert(r.s4 && Math.abs(r.stats.sent - r.sum) < 1e-6, 'sent != taken + returned + lost: ' + JSON.stringify(r.stats));
  assert(r.stats.lost > 0 && r.stats.returned > 0 && r.stats.taken > 0, 'accounting paths not all exercised: ' + JSON.stringify(r.stats));
  return JSON.stringify(r.stats);
});

// ---- Team play of the bots (P30.6 to P30.9) ----
check('teams: no bot ever attempts an attack or boat at a teammate (3v3, every level, 3000 ticks)', () => {
  const r = rb(`(function () {
    const g = startedGame([0, 0, 0, 0, 1, 1, 1], ['expert', 'medium', 'easy', 'hard', 'medium', 'easy'], 4242);
    g.human.alive = false;
    let tried = 0, started = 0;
    const ol = g.launchAttack.bind(g), ob = g.sendBoat.bind(g);
    g.launchAttack = (p, t, tr, aim) => { if (t >= 0 && g.ally(p.id, t)) tried++; const ok = ol(p, t, tr, aim); if (ok) started++; return ok; };
    g.sendBoat = (p, t, ...rest) => { if (t >= 0 && g.ally(p.id, t)) tried++; const ok = ob(p, t, ...rest); if (ok) started++; return ok; };
    playStart(g);
    for (let k = 0; k < 3000; k++) g.step();
    return { tried, started };
  })()`);
  assert(r.tried === 0, r.tried + ' attempted attacks or boats at a teammate');
  assert(r.started > 0, 'no attacks at all (test is empty)');
  return r.started + ' started, 0 attempted at a teammate';
});

// Three bands of land in row order: ids[0] on top, ids[1] in the middle, ids[2] below, so ids[0] never touches ids[2].
rb(`
  function bandGame(types, teams, order, fracs) {
    const g = new Game(generateMap(220, 140, 31676), 31676, types, { teams });
    for (const p of g.players) p.spawned = true;
    g.players[0].spawned = false;
    g.phase = 'play'; g.time = 100;
    carve(g, order, fracs);
    for (const p of g.players) if (p.isBot && p.botType === 'easy') p.passive = true; // the enemy only stands there
    return g;
  }
`);

check('teams: a walled-in Hard bot at 95% of its cap sends to the teammate at the front within 2 s', () => {
  const r = rb(`(function () {
    // 1 (Hard) on top touches only 2 (Hard, teammate); 2 touches the enemy 3 below.
    const g = bandGame(['hard', 'hard', 'easy'], [0, 0, 0, 1], [1, 2, 3], [0.3, 0.4, 0.3]);
    const A = g.players[1], B = g.players[2];
    const wall = !g.touches(1, 3) && !g.touches(1, NEUTRAL) && g.touches(2, 3);
    A.troops = 0.95 * g.capOf(A); B.troops = 0.3 * g.capOf(B);
    const before = A.troops;
    steps(g, 2);
    return { wall, sent: g.sendStats.sent, from: g.transfers.concat([]).map(t => t.from + '>' + t.to), got: B.gotFrom && B.gotFrom[1], dropped: before - A.troops };
  })()`);
  assert(r.wall, 'test setup: bot 1 is not walled in or bot 2 not at the front');
  assert(r.sent > 0 && r.got !== undefined, 'no send to the front teammate in 2 s (sent ' + r.sent + ')');
  return 'sent ' + Math.round(r.sent) + ' ' + r.from.join(',');
});

check('teams: a bot sends nothing back to a player that sent to it in the last 10 s', () => {
  const r = rb(`(function () {
    // 3 (enemy, top) attacks 1 (Hard); 2 (Hard, below 1, a teammate) would rescue 1, but 1 sent to 2 6 s ago.
    const g = bandGame(['hard', 'hard', 'easy'], [0, 0, 0, 1], [3, 1, 2], [0.3, 0.4, 0.3]);
    const A = g.players[1], B = g.players[2], E = g.players[3];
    A.troops = 0.05 * g.capOf(A); B.troops = 0.9 * g.capOf(B);
    B.gotFrom = { 1: g.time - 6 };
    A.nextBoat = B.nextBoat = 1e9; // no boats: B keeps its army
    const t0 = g.time, feed = () => { B.troops = Math.max(B.troops, 0.9 * g.capOf(B)); if (!g.attacks.some(a => a.attacker === 3 && a.target === 1)) { E.troops = g.capOf(E); g.launchAttack(E, 1, 0.35 * g.capOf(E)); } };
    const out = { early: 0, late: 0, setup: g.touches(3, 1) && !g.touches(3, 2) };
    for (let k = 0; k < 16; k++) {
      feed(); steps(g, 0.5);
      if (g.time - t0 < 3.5) out.early = g.sendStats.sent; else out.late = g.sendStats.sent;
    }
    return out;
  })()`);
  assert(r.setup, 'test setup: enemy should touch 1 only');
  assert(r.early === 0, 'sent back within 10 s: ' + r.early);
  assert(r.late > 0, 'never rescued even after the 10 s (the test would pass without the rule): ' + r.late);
  return 'nothing for 3.5 s, then ' + Math.round(r.late);
});

// A human and a bot on touching land, on good terms, in the once-a-second pass.
const PACT = `const g = duel({ relations: true }), h = g.players[0], b = g.players[1];
    disc(g, b, g.cx + 6, g.cy, 7); disc(g, h, g.cx - 6, g.cy, 5); g.human.nextThink = 0; b.botType = 'hard'; g.rel.fill(0); g.addStanding(0, 1, 50);`;
check('alliance: a friendly neighbour offers one; it blocks attacks both ways and brings troops home', () => {
  const r = rb(`(function () { ${PACT}
    steps(g, 0.9); const early = !!g.offer; g.addStanding(0, 1, 6); steps(g, 1.1);
    const offer = g.offer && g.offer.id, before = g.touches(0, 1), t0 = h.troops;
    const army = h.troops + b.troops; g.attacks.push({ attacker: 1, target: 0, troops: 500 }); g.acceptOffer();
    const home = g.attacks.length === 0;
    return { early, offer, before, home, a: g.launchAttack(h, 1, 1000), b: g.launchAttack(b, 0, 1000), boat: g.sendBoat(b, 0, null, 1000), foe: isFoe(g, 1, 0), other: isFoe(g, 1, 2), word: g.relWord(0, 1) };
  })()`);
  assert(!r.early && r.offer === 1, 'offer: ' + JSON.stringify(r));
  assert(r.before && r.home && r.a === false && r.b === false && r.boat === false && r.foe === false && r.other === true && r.word === 'Ally', JSON.stringify(r));
});
check('alliance: breaking it holds for 10 s, costs standing, and then attacks work again', () => {
  const r = rb(`(function () { ${PACT}
    g.addStanding(0, 1, 6); steps(g, 1.1); g.acceptOffer(); const s0 = g.standing(0, 1);
    g.breakPact(1); const drop = s0 - g.standing(0, 1); steps(g, 8); const held = !g.launchAttack(h, 1, 1000);
    steps(g, 3.5); const news = g.pactNews.map(n => n.what).join(); return { drop, held, after: g.launchAttack(h, 1, 1000), news, offer: g.offer };
  })()`);
  assert(r.drop === 45 && r.held && r.after === true && r.news === 'ended' && r.offer === null, JSON.stringify(r));
});
check('alliance: a no is respected, 2 at most, none to a giant, and allies leave a giant', () => {
  const r = rb(`(function () { ${PACT}
    g.addStanding(0, 1, 6); steps(g, 1.1); g.declineOffer(); steps(g, 60); const nagged = !!g.offer;
    g.askedAt = {}; g.rules.allyMax = 0; steps(g, 1.1); const over = !!g.offer; g.rules.allyMax = 2; steps(g, 1.1); const again = !!g.offer;
    g.acceptOffer(); g.rules.allyFear = 0; steps(g, 1.1); const left = g.pactNews.map(n => n.what).join(); steps(g, 11);
    g.askedAt = {}; g.addStanding(0, 1, 100); g.rules.allyBig = 0; steps(g, 1.1);
    return { nagged, over, again, left, gone: g.pacts.length === 0, giant: !!g.offer };
  })()`);
  assert(!r.nagged && !r.over && r.again && r.left === 'left' && r.gone && !r.giant, JSON.stringify(r));
});

// Saves a match in the middle, loads it in a fresh sandbox and plays both on: every later moment must be the same.
function saveCheck(name, make) {
  check(`save: ${name} carries on exactly the same after a save`, () => {
    const A = load(), B = load(), probe = `JSON.stringify([g.time, g.rand.state(), g.attacks.length, g.boats.length, g.buildings.length, g.owner.reduce((h, o) => (h * 31 + o + 2) | 0, 7), g.players.map(p => [p.troops, p.tiles, p.gold])])`;
    run(A, HELPERS + make + 'playStart(g); steps(g, 60);'); run(B, HELPERS);
    B.text = run(A, 'JSON.stringify(packGame(g, { said: new Set([1, "time"]) }))');
    run(B, 'var s = unpackGame(JSON.parse(text)); var g = s.game;');
    assert(run(B, 's.page.said.has("time") && g.human === g.players[0]'), 'page state or shared objects lost');
    let busy = 0;
    for (let k = 0; k < 10; k++) {
      const a = run(A, probe), b = run(B, probe);
      assert(a === b, `differs ${k * 6} s after the save`);
      busy += run(A, 'g.attacks.length + g.boats.length');
      run(A, 'steps(g, 6)'); run(B, 'steps(g, 6)');
    }
    assert(busy > 0, 'nothing was happening, so the check proves little');
    return `${Math.round(B.text.length / 1024)} KB`;
  });
}
saveCheck('a generated map', `var g = botGame(generateMap(220, 140, 4242), 4242); g.mapId = 'generated'; g.seed = 4242;`);
saveCheck('a real map with Diplomacy', `var g = new Game(loadWorldMap('europe'), 77, BOT_LINEUP, { relations: true }); g.human.alive = false; g.mapId = 'europe'; g.seed = 77;`);
saveCheck('a team game', `var g = new Game(loadWorldMap('mediterranean'), 91, ['hard', 'medium', 'hard', 'expert', 'medium'], { teams: [0, 0, 0, 1, 1, 1] }); g.mapId = 'mediterranean'; g.seed = 91;`);
check('save: another version is refused', () => {
  const r = run(load(), `(() => { try { unpackGame({ v: SAVE_VERSION + 1 }); return false; } catch (e) { return true; } })()`);
  assert(r, 'it was loaded');
});

const ok = results.filter(Boolean).length;
console.log(ok + '/' + results.length + ' passed');
process.exit(ok === results.length ? 0 : 1);
