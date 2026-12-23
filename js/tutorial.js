// The tutorial match: a small fixed island, one passive rival placed in the middle and no start
// countdown. No drawing here; main.js runs the steps.

const TUTORIAL_SEED = 2; // 60 x 40 with one landmass, mostly plains

// The most troops the rival may hold: it grows like a real player but slowly, and thins out with its land,
// so the first attack always takes some and the last tiles never get dear.
const tutorialRivalMax = g => Math.min(g.players[1].tiles * 50, 800 + 15 * g.time);

// The rival also takes a little open land every few seconds until you attack it, up to a small size.
function tutorialRivalGrow(g) {
  const r = g.players[1];
  if (r.tiles >= 90 || g.time < (r.nextGrow || 0) || g.attacks.some(a => a.attacker === r.id)) return;
  r.nextGrow = g.time + 3;
  g.launchAttack(r, NEUTRAL, 40);
}

function makeTutorialGame() {
  const map = generateMap(60, 40, TUTORIAL_SEED);
  // spawnTime is huge so the starting window waits for the player; no clock and no 80% win.
  const g = new Game(map, TUTORIAL_SEED, ['easy'], { spawnTime: 1e9, matchTime: 1e9, winShare: 2 });
  const rival = g.players[1];
  rival.name = 'Rival';
  rival.passive = true; // never thinks: places nothing, attacks nothing
  // The land tile nearest the middle whose whole start disc is land.
  const cx = map.w >> 1, cy = map.h >> 1, r = g.rules.spawnRadius;
  let best = null, bestD = Infinity;
  for (let y = r; y < map.h - r; y++) for (let x = r; x < map.w - r; x++) {
    let ok = true;
    for (let dy = -r; dy <= r && ok; dy++) for (let dx = -r; dx <= r; dx++) if (!g.isLand((y + dy) * map.w + x + dx)) { ok = false; break; }
    const d = (x - cx) ** 2 + (y - cy) ** 2;
    if (ok && d < bestD) { best = [x, y]; bestD = d; }
  }
  g.spawn(rival, best[0], best[1], 0);
  rival.troops = tutorialRivalMax(g);
  return g;
}
