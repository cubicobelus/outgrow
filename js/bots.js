// Bot decisions. Every level plays by the same rules as the human; higher levels
// only decide better and react faster.
//
// Every bot below Expert gets a personality when the match starts: each [min, max] range is
// picked once per bot, and the ranges of neighbouring levels overlap, so a sharp Medium can beat
// a sluggish Hard. On average each level still beats the one below.
//
// Easy plays almost at random (`chaos`): each decision it rolls whether to act, what to hit and
// how much to send, and on `blunder` of its decisions it makes a plainly bad move on purpose.
// Medium uses the simple rules below: it picks on players weaker than itself, but judges them by
// whole armies and attacks on a fixed rhythm, so it can be baited and leaves itself thin.
//   delay:      seconds before the first move [min, max]
//   think:      average seconds between decisions [min, max]
//   trigger:    take open land when troops reach this share of cap [min, max]
//   share:      share of troops sent at open land; earlyShare in the first earlyTime seconds
//               (overspending at the start is a classic mistake: low troops grow slowly)
//   war:        attack a player once troops reach this share of cap; warShare is the share sent
//   odds:       only attack a player whose whole army is at most 1/odds of ours (0 = attack blindly)
//   fronts:     most attacks it runs at once [min, max], picked per bot
//   aggression: chance to hit a neighbour even while open land is left
//   idle:       chance to skip a decision
//   pick:       'weakest' (fewest troops per tile) or 'random' neighbour
//   blunder:    Easy only: chance a decision is a plainly bad move (see blunder())
//   focus:      team games: weight of teammates' attacks on a target (see the Hard and Expert list below); Easy 0, Medium 0.5
//
// Hard and Expert are patient: grab open land fast without looking cheap, only attack a player
// when it stays safe, and punish neighbours that empty themselves. Expert's numbers were tuned
// by simulating many games (see the context notes); Hard is the same logic, slower and less sharp.
//   think:       seconds between decisions
//   openTrigger: take open land when troops reach this share of cap, sending openShare
//   openGuard:   while bordering players, keep troops per tile at least this share of the strongest neighbour's
//   safety:      only attack if afterwards our troops are at least this many times the biggest army
//                any neighbour has left
//   minGain:     smallest attack on a player worth making, in tiles
//   snipe:       hit any neighbour whose land costs at most this many times open land
//   lean:        how far each bot's trigger, share and safety may stray from these (0.3 = up to 30% either way)
//   delay:       seconds before the first move [min, max]
//   chip:        also consider small 15% attacks when sitting near the cap
//   exact:       price targets from the real tiles on the front instead of an average, and weigh land, gaps and sea together
//   fronts:      most attacks it runs at once (the game allows 4)
//   patience:    below the growth sweet spot (40% of the cap) spending troops costs growth, so the safety margin grows by this times how far below it we are (2 = triple at an empty army)
//   horizon:     seconds of growth an attack is charged for: sending troops from below the growth peak costs the growth they would have produced, and an attack whose lost growth (in tiles at the front's price) is over `netMin` of its gain is not worth it unless it wipes the target out or the target is small
//   minX:        no ordinary attack below this share of the cap (wait a few seconds and strike with more); wipe-outs and small players are exempt
//   chipFrom:    small attacks (under 30% of troops) wait until troops reach this share of the cap, unless they wipe the target out or it is a small player
//   reserve:     a second or later front must leave at least this share of the cap in troops
//   grudge:      attacks on players that sent troops at us lately are worth this much more (up to x(1 + grudge))
//   capAt:       once troops reach this share of the cap growth has stalled, so take any attack that is not reckless (safety x0.6, chips, no minimum gain)
//   attackBias:  with open land still around, attack instead of expanding when the attack gains at least this share of what expanding would per troop (lower = readier to attack; 0 = never)
//   rival:       attacks on strong rivals are worth more, up to this much extra for the biggest one (win chance, not only land gained)
//   cleanup:     a player holding at most this share of all land is worth chipping at however few tiles it gives
//   crowd:       each boat already heading for a target scales its appeal by this (lower = avoids crowds)
//   noise:       how far estimates are off: each option's score is scaled by 1 plus or minus this (0 = perfect)
//   reach:       look for players this many open tiles away (not touching yet) and thrust at ones worth hitting; 0 = only neighbours
//   crowdK:      with several neighbours, this share of every army but the biggest also counts as a threat in the safety check (0 = only the biggest)
//   luckTop:     battle luck: while one of our attacks has a lucky round (tiles at most 0.8 of their price), add this share of our troops to it (0 = never)
//   fortAt:      (buildings) build a Fort at the front when the strongest neighbour's army is above this share of ours
//   buildSiege:  (buildings) build a Siege camp while attacking a fortified or denser player
//   cityFirst:   (buildings) with fewer cities than this, a City comes before forts and siege camps (3: +7 wins per 160 games, sims 2026-11-23)
//   barracksPer: (buildings) Barracks wanted per City (at least one); Medium uses 1
//   focus:       (team games, every level but Easy, which has 0) each target's score is multiplied by 1 + focus x the number of teammate attacks and boats already aimed at it; rules.noTeamPlay (team numbers) switches focus and sends off for those teams
const EXPERT = { think: 0.15, openTrigger: 0.38, openShare: 0.35, openGuard: 0.5, safety: 0.65, minGain: 30, snipe: 1.5, lean: 0.05, delay: [0, 0.6], chip: true, reach: 10, exact: true, noise: 0, crowd: 0.5, rival: 0.8, cleanup: 0.04, attackBias: 0.5, fronts: 4, grudge: 0.1, capAt: 0.88, reserve: 0.3, patience: 2, chipFrom: 0.5, minX: 0.3, horizon: 25, netMin: 0.5, luckTop: 0.15, crowdK: 0.25, fortAt: 0.8, buildSiege: true, cityFirst: 3, barracksPer: 1, focus: 1 };
const HARD =   { think: 1, openTrigger: 0.52, openShare: 0.25, openGuard: 0.35, safety: 0.7, minGain: 10, snipe: 1, lean: 0.2, delay: [0, 3], chip: false, reach: 0, exact: false, noise: 0.5, crowd: 0.7, rival: 0, cleanup: 0.02, attackBias: 0, fronts: 3, grudge: 0.6, capAt: 0.88, reserve: 0.35, patience: 0, chipFrom: 0, minX: 0, horizon: 0, netMin: 0.5, luckTop: 0, barracksPer: 1, focus: 1 };

// Seconds between building checks per level.
const BUILD_EVERY = { easy: 10, medium: 5, hard: 2, expert: 2 };

const BOT_TYPES = {
  easy:   { label: 'Easy',   chaos: true, delay: [0, 5], think: [1.8, 4],   trigger: [0.35, 0.85], share: [0.15, 0.4], earlyShare: [0.45, 0.85], earlyTime: 60,
            war: [0.85, 1],    warShare: [0.15, 0.35], odds: 0, aggression: [0, 0.03], idle: 0.6, hit: 0.08, hitShare: [0.1, 0.5], pick: 'random', blunder: 0.3, focus: 0 },
  medium: { label: 'Medium', delay: [0, 4], think: [0.4, 1],   trigger: [0.4, 0.7],   share: [0.25, 0.45], earlyShare: [0.5, 0.8], earlyTime: 45,
            war: [0.5, 0.7],   warShare: [0.4, 0.6],   odds: [1.2, 1.6], aggression: [0, 0.08], idle: 0.05, fronts: [1, 2.99], pick: 'weakest', focus: 0.5 },
  hard:   { label: 'Hard',   patient: HARD },
  expert: { label: 'Expert', patient: EXPERT },
};

const BOT_LINEUP = ['easy', 'easy', 'easy', 'medium', 'medium', 'medium', 'hard', 'hard', 'expert', 'expert'];

// Easy and Medium go easier on the human (Ethan 2026-11-24: spawning big in the middle had six bots on
// him at once). When one of them picks the human it lets them be with chance MERCY.spare, and it never
// opens a new attack on the human while MERCY.pile players already attack them. Hard gets a light
// touch (Ethan: "even if it's 5-10%"); Expert plays it straight. Only the human is ever spared, so
// bot-only games (sims) are unchanged.
const MERCY = { spare: { easy: 0.5, medium: 0.35, hard: 0.1 }, pile: { easy: 2, medium: 2, hard: 3 } };
// Relations: a bot opens no attack on a player whose standing with it is at least CALM[level] (Easy and
// Medium leave Friendly players alone, Hard from 55, Expert only Close ones: the most opportunistic).
// A per-decision coin flip did not protect anyone (the bot re-picked the same target seconds later; sims
// 2026-12-03). A nearly dead player (under RELFINISH tiles) is never spared.
const CALM = { easy: 40, medium: 40, hard: 55, expert: 75 };
const RELFINISH = 30;
function spares(game, p, q) {
  if (!q) return false;
  if (q === game.human && p.botType in MERCY.spare) {
    const on = new Set(game.attacks.filter(a => a.target === q.id && a.attacker !== p.id).map(a => a.attacker));
    for (const b of game.boats) if (b.target === q.id && b.owner !== p.id) on.add(b.owner);
    if (on.size >= MERCY.pile[p.botType] || game.rand() < MERCY.spare[p.botType]) return true;
  }
  if (!game.rules.relations || q.tiles < RELFINISH) return false;
  const calm = CALM[p.botType] || Infinity;
  if (game.standing(p.id, q.id) < calm) return false;
  // Boxed in by friends (no open land, every land neighbour a friend) with an army near full: nobody would
  // ever move, so the friendship gives way (sims 2026-12-03: bot games ran 2x longer and stalled without
  // this; without the army test every boxed-in bot turned on its friends and sparing mostly stopped).
  if (p.troops >= 0.85 * game.capOf(p) && !game.touches(p.id, NEUTRAL) && neighbourIds(game, p).every(o => game.standing(p.id, o.id) >= calm)) return false;
  return true;
}

// Sore: a player we hold a grudge against, or are Hostile with after a hit.
function sore(game, p, q, cap) {
  return game.grudge(p, q.id) > 0.1 * cap || (game.rules.relations && game.standing(p.id, q.id) <= -game.rules.relHit);
}

// Diplomacy, played like a person at a table (all of it only with rules.relations):
//  - answer a hit: whoever sent troops at us in the last RETAL.win seconds is the next player we open on
//    (with probability RETAL.p[level]), and stays a favourite for two minutes;
//  - leave calm neighbours be: an unprovoked player we stand well with is far less likely to be picked;
//  - picking on a neutral or friendly neighbour needs a reason: it is much weaker, or we are boxed in.
const RETAL = { calm: 25, win: 90, memory: 120, p: { easy: 0.7, medium: 0.9, hard: 0.9, expert: 0.8 } };
// Seconds since q last sent troops at p (Infinity if never or too faint to count).
function sinceHit(game, p, q, cap) {
  const g = p.grudge && p.grudge[q.id];
  return g && game.grudge(p, q.id) > 0.02 * cap ? game.time - g.t : Infinity;
}
// Weight for choosing q as a player to open on (1 with Diplomacy off).
function regard(game, p, q, cap) {
  if (game.teamsOn) return focusMul(game, p, q);
  if (!game.rules.relations) return 1;
  const since = sinceHit(game, p, q, cap);
  if (since < RETAL.memory) return since < 45 ? 10 : 5;
  const s = game.standing(p.id, q.id);
  return s > 0 ? 1 / (1 + s / 3) : 1 + Math.min(2, -s / 30);
}
// The neighbour to hit back at, if one hit us lately and we are not already attacking it.
function avenger(game, p, near, cap) {
  if (!game.rules.relations || game.rand() > (RETAL.p[p.botType] || 0.5)) return null;
  let best = null, bs = RETAL.win;
  for (const q of near) {
    const t = sinceHit(game, p, q, cap);
    if (t < bs && !game.sendingAt(p.id, q.id)) { best = q; bs = t; }
  }
  return best;
}
// Unprovoked: does opening on q (not provoked, standing at least RETAL.calm) have a reason?
function reason(game, p, q, cap) {
  if (!game.rules.relations || game.standing(p.id, q.id) < RETAL.calm || sinceHit(game, p, q, cap) < RETAL.memory) return true;
  return q.tiles < RELFINISH || q.troops < 0.3 * p.troops || p.troops >= 0.9 * cap && !game.touches(p.id, NEUTRAL);
}

// Alliances with the human (Game.stepPacts); `share` is the human's part of the land.
// A bot offers one at the standing where it would leave the human alone anyway, unless the human is getting too big.
function botWouldAlly(game, p, share) {
  return share < game.rules.allyBig && game.standing(p.id, game.human.id) >= CALM[p.botType] && !game.sendingAt(p.id, game.human.id) && !game.sendingAt(game.human.id, p.id);
}
// It leaves when the human holds too much, has soured on its friends, or is the only one left to fight.
function botLeaves(game, p, share) {
  if (share >= game.rules.allyFear || game.standing(p.id, game.human.id) < CALM[p.botType] - 20) return true;
  if (game.players.filter(q => q.alive && q.spawned).length <= 2) return true;
  return p.troops >= 0.85 * game.capOf(p) && !game.touches(p.id, NEUTRAL) && !neighbourIds(game, p).length && !game.hasCoast(p);
}

const AVG_TERRAIN = 1.3; // rough average terrain multiplier, for estimates only

function density(q) { return q.troops / Math.max(1, q.tiles); }

function neighbourIds(game, p) {
  const ids = new Set();
  for (const b of p.border) for (const j of game.neighbors(b)) {
    const o = game.owner[j];
    if (o !== NEUTRAL && o !== p.id && isFoe(game, p.id, o)) ids.add(o);
  }
  return [...ids].map(id => game.players[id]);
}

// ---- Team games (P30.6 to P30.9). Everything here runs only with game.teamsOn; free-for-all never gets in. ----
// Whether player b (an id) is an enemy of player a (an id): not a teammate and not an ally of the human.
function isFoe(game, a, b) { return !game.ally(a, b); }
// Whether p plays as a team: team games only, and not a team listed in rules.noTeamPlay (a test switch).
function teamPlay(game, p) { return game.teamsOn && !(game.rules.noTeamPlay && game.rules.noTeamPlay.includes(p.team)); }
// Teammates' attacks and boats aimed at q (not counting p's own).
function teamAimed(game, p, q) {
  let k = 0;
  for (const a of game.attacks) if (a.target === q.id && a.attacker !== p.id && game.ally(a.attacker, p.id)) k++;
  for (const b of game.boats) if (b.target === q.id && b.owner !== p.id && game.ally(b.owner, p.id)) k++;
  return k;
}
// Score multiplier for hitting the enemy q that teammates are already hitting: 1 + focus x k.
function focusMul(game, p, q) {
  const T = BOT_TYPES[p.botType], f = T && (T.patient || T).focus;
  return f && teamPlay(game, p) ? 1 + f * teamAimed(game, p, q) : 1;
}

// Expected troops per tile when p attacks q.
function estCost(game, p, q) {
  return (game.rules.tileCost + game.rules.defenseMult * density(q)) * AVG_TERRAIN *
    (1 + game.rules.sizePenalty * p.tiles / game.landTiles);
}

const pick = (game, v) => (Array.isArray(v) ? v[0] + game.rand() * (v[1] - v[0]) : v);

// A bot's personality, picked on its first decision: one value from every [min, max] range.
function personality(game, p, T) {
  if (!p.pers) {
    p.pers = {};
    for (const k in T) p.pers[k] = pick(game, T[k]);
  }
  return p.pers;
}

// Hard and Expert keep their tuned logic but each bot leans a little (Hard a lot more than Expert).
function lean(game, p, E) {
  if (!p.lean) {
    const j = () => 1 + (game.rand() * 2 - 1) * E.lean;
    p.lean = { trigger: j(), share: j(), safety: j() };
  }
  return p.lean;
}

// The first decision only sets when the bot will really start.
function firstMove(game, p, delay) {
  if (p.started) return false;
  p.started = true;
  p.nextThink = game.time + pick(game, delay);
  return true;
}

// With no reachable land to take, cross the water: open land first, else (when `war` is set)
// the weakest player that can actually be reached by sea. Tried at most every 3 seconds since
// the search covers the sea.
// Medium and up skip shores a hostile Port's warship guards (P53); Easy sails blind.
function avoid(p) { return p.botType === 'easy' ? null : { avoidGuarded: true }; }

function tryBoat(game, p, share, war) {
  if (game.time < (p.nextBoat || 0)) return false;
  p.nextBoat = game.time + 2 + game.rand() * 5;
  if (game.neutralLeft() > 0 && !(game.boats.some(b => b.target === NEUTRAL) && game.rand() < 0.7) && game.sendBoat(p, NEUTRAL, null, p.troops * share, -1, avoid(p))) return true;
  if (!war) return false;
  const others = game.players.filter(q => q.alive && q.spawned && q !== p && isFoe(game, p.id, q.id) && !spares(game, p, q) && reason(game, p, q, game.capOf(p))).sort((a, b) => a.troops - b.troops);
  return others.some(q => !(game.boats.some(b => b.target === q.id) && game.rand() < 0.6) && game.sendBoat(p, q.id, null, p.troops * war, -1, avoid(p)));
}

// Troops it takes to wipe q out. A small player is priced tile by tile (a single mountain tile
// held by a big army costs far more than the average estimate); a big one by the estimate.
function wipeCost(game, p, q) {
  const est = estCost(game, p, q) * q.tiles;
  if (q.tiles > 150 || !q.border.size) return est;
  let sum = 0;
  for (const i of q.border) sum += game.tileCost(i, q.id, p.id);
  return sum * q.tiles / q.border.size;
}

// The real average cost of a tile on the front between p and q (null when they do not touch).
function frontCost(game, p, q) {
  const front = game.front(p.id, q.id);
  if (!front.size) return null;
  let sum = 0;
  for (const i of front.keys()) sum += game.tileCost(i, q.id, p.id);
  return sum / front.size;
}

// What happens if p sends `share` of its troops at q: tiles gained, whether q is wiped out,
// and how safe p is afterwards: its remaining troops over the biggest army any neighbour has
// left. A neighbour can only take land in proportion to its own troops over ours, so whole
// armies are what matter, not troops per tile.
function plan(game, p, q, share, near, tile, crowdK = 0) {
  // Never more than it takes to wipe q out (with a margin), so finishing off a small player is cheap.
  const cost = tile || estCost(game, p, q), need = (tile ? tile * q.tiles : wipeCost(game, p, q)) * 1.2, send = Math.min(p.troops * share, need);
  const gain = send >= need ? q.tiles : Math.min(q.tiles, send / cost);
  let threat = Math.max(0, q.troops - gain * density(q));
  let others = 0;
  for (const r of near) if (r !== q) { threat = Math.max(threat, r.troops); others += r.troops; }
  // Many neighbours can strike at once: part of every other army counts too.
  if (crowdK) threat += crowdK * (others - Math.max(0, ...near.filter(r => r !== q).map(r => r.troops)));
  return { send, gain, cost, wipes: gain >= q.tiles, safe: threat > 0 ? (p.troops - send) / threat : Infinity };
}

// ---- Gold and buildings ----------------------------------------------------------------------
// Every build goes through game.canBuild / game.build. Tile searches only sample: a few dozen
// random walks from a cached list of border tiles, never a scan of the whole map.
// Smallest ring radius (up to maxR) around a tile holding land that is not ours; maxR + 1 if none.
function clearance(game, p, tile, maxR, enemyOnly) {
  const w = game.w, h = game.h, x = tile % w, y = (tile - x) / w;
  const foreign = (xx, yy) => {
    if (xx < 0 || yy < 0 || xx >= w || yy >= h) return false;
    const o = game.owner[yy * w + xx];
    return o !== p.id && (!enemyOnly || o !== NEUTRAL && isFoe(game, p.id, o));
  };
  for (let r = 1; r <= maxR; r++) {
    for (let d = -r; d <= r; d++) {
      if (foreign(x + d, y - r) || foreign(x + d, y + r) || foreign(x - r, y + d) || foreign(x + r, y + d)) return r;
    }
  }
  return maxR + 1;
}

// Border tiles, refreshed every 10 s; `face` maps a border tile to the neighbouring player it touches.
function borderCache(game, p) {
  const c = p._bc;
  if (c && game.time - c.t < 10) return c;
  const list = [], face = new Map();
  for (const b of p.border) {
    list.push(b);
    for (const j of game.neighbors(b)) { const o = game.owner[j]; if (o !== NEUTRAL && o !== p.id && isFoe(game, p.id, o)) { face.set(b, o); break; } }
  }
  return (p._bc = { t: game.time, list, face });
}

// A tile up to `steps` own-land steps inward from the given tile (random walk).
function walkIn(game, p, tile, steps) {
  let t = tile;
  for (let k = 0; k < steps; k++) {
    const ns = game.neighbors(t).filter(j => game.owner[j] === p.id);
    if (!ns.length) break;
    t = ns[Math.floor(game.rand() * ns.length)];
  }
  return t;
}

function sampleTiles(game, p, n, lo, hi, from) {
  const src = from || borderCache(game, p).list, out = [];
  if (!src.length) return out;
  for (let k = 0; k < n; k++) out.push(walkIn(game, p, src[Math.floor(game.rand() * src.length)], lo + Math.floor(game.rand() * (hi - lo + 1))));
  return out;
}

const CAPITAL_WORRY = 8; // tiles: enemy land this close to our Capital makes a Fort next to it the first build

// Own tiles 3..5 tiles from the Capital, nearest the closest enemy tile first. Empty when no enemy land is within CAPITAL_WORRY.
function capitalFortSpots(game, p, cap) {
  const w = game.w, R = CAPITAL_WORRY;
  let ex = -1, ey = -1, bd = Infinity;
  for (let y = Math.max(0, cap.y - R); y <= Math.min(game.h - 1, cap.y + R); y++) for (let x = Math.max(0, cap.x - R); x <= Math.min(w - 1, cap.x + R); x++) {
    const o = game.owner[y * w + x], d = (x - cap.x) ** 2 + (y - cap.y) ** 2;
    if (o !== NEUTRAL && o !== p.id && d <= R * R && d < bd && isFoe(game, p.id, o)) { bd = d; ex = x; ey = y; }
  }
  if (ex < 0) return [];
  const out = [];
  for (let y = cap.y - 5; y <= cap.y + 5; y++) for (let x = cap.x - 5; x <= cap.x + 5; x++) {
    if (x < 0 || y < 0 || x >= w || y >= game.h) continue;
    const d = (x - cap.x) ** 2 + (y - cap.y) ** 2;
    if (d < 9 || d > 30 || game.owner[y * w + x] !== p.id) continue;
    out.push([(x - ex) ** 2 + (y - ey) ** 2, y * w + x]);
  }
  return out.sort((a, b) => a[0] - b[0]).map(v => v[1]);
}

const PORT_COAST = 0.3; // Hard and Expert want a port once this share of their border is coast

function botBuild(game, p) {
  const R = game.rules, level = p.botType;
  p.nextBuild = game.time + (BUILD_EVERY[level] || 5) * (0.9 + game.rand() * 0.2);
  if (!R.buildings || !p.alive || !p.spawned || p.tiles < 1 || game.phase === 'start') return;
  const expert = level === 'expert', hard = level === 'hard', easy = level === 'easy';
  // Remember when an enemy boat last headed for us.
  if (hard || expert) for (const b of game.boats) if (b.target === p.id && b.owner !== p.id && isFoe(game, p.id, b.owner)) p.boatAt = game.time;
  let cities = 0, ports = 0, barracks = 0, siege = false;
  const barracksPer = expert ? EXPERT.barracksPer : hard ? HARD.barracksPer : 1;
  for (const b of game.buildings) if (b.owner === p.id) {
    if (b.kind === 'city') cities++; else if (b.kind === 'port') ports++; else if (b.kind === 'barracks') barracks++; else if (b.kind === 'siege') siege = true;
  }
  const reserve = cities < 3 ? game.price(p, 'city') : 0;
  // Saving: below three cities only urgent builds (and Mines, which pay back) dip into the next City's price.
  const afford = (kind, urgent) => p.gold >= game.price(p, kind) + (urgent || kind === 'mine' || kind === 'city' ? 0 : reserve);
  // Barracks (Medium and up): barracksPer per City (at least one), on an interior tile.
  const wantBarracks = () => barracks < Math.max(1, Math.round(barracksPer * cities)) && afford('barracks')
    && tryOn('barracks', sampleTiles(game, p, 16, 2, 10).filter(t => clearance(game, p, t, 6, true) > 6));
  const tryOn = (kind, tiles) => { for (const t of tiles) if (!game.canBuild(p, kind, t) && game.build(p, kind, t)) return true; return false; };

  if (easy) {
    if (game.rand() < 0.5) return;
    const kinds = ['city', 'barracks', 'fort'].filter(k => p.gold >= game.price(p, k));
    if (kinds.length) tryOn(kinds[Math.floor(game.rand() * kinds.length)], sampleTiles(game, p, 10, 0, 6));
    return;
  }

  // Capital guard (Medium and up): a Capital within CAPITAL_WORRY tiles of enemy land and no Fort of ours
  // within 6 tiles of it: a Fort between the Capital and the nearest enemy comes first.
  if (R.capital && afford('fort', true)) {
    const cap = game.capitalOf(p);
    if (cap && !game.buildings.some(f => f.kind === 'fort' && f.owner === p.id && (f.x - cap.x) ** 2 + (f.y - cap.y) ** 2 <= 36) && tryOn('fort', capitalFortSpots(game, p, cap))) return;
  }

  if (afford('mine')) {
    const ores = game.ores.filter(o => game.owner[o] === p.id);
    if (tryOn('mine', ores)) return;
  }

  const boats = game.time - (p.boatAt === undefined ? -1e9 : p.boatAt) < 60;
  const near = easy ? [] : neighbourIds(game, p);
  let foe = null;
  for (const q of near) if (!foe || q.troops > foe.troops) foe = q;
  const bc = hard || expert ? borderCache(game, p) : null;
  const facing = q => bc.list.filter(b => bc.face.get(b) === q.id);
  // Ports wanted: two on an island, one when a good part of the border is coast or boats come at us.
  const portsWanted = () => {
    const list = borderCache(game, p).list;
    let coast = 0;
    for (let k = 0; k < list.length; k += 4) if (game.portHome(list[k]) >= 0) coast++;
    const share = coast / Math.max(1, Math.ceil(list.length / 4));
    const base = !near.length && share > 0 ? 2 : share > PORT_COAST || boats ? 1 : 0;
    // P53: blocked by a guarded shore lately, Hard and Expert build one more Port (3 at most) to contest the sea.
    return (hard || expert) && share > 0 && p.guardedAt !== undefined && game.time - p.guardedAt <= 30 ? Math.min(3, base + 1) : base;
  };
  const coastTiles = () => sampleTiles(game, p, 24, 0, 0).filter(t => game.portHome(t) >= 0);

  if (expert) {
    // Siege camp while attacking a player whose front is fortified or whose density is above ours.
    const X = EXPERT;
    // cityFirst: with fewer than X.cityFirst cities, a City comes before forts and siege camps.
    if (cities < X.cityFirst && afford('city')) {
      const c = sampleTiles(game, p, 16, 3, 12).map(t => [clearance(game, p, t, 10), t]).sort((a, b) => b[0] - a[0]);
      if (tryOn('city', c.map(x => x[1]))) return;
    }
    const att = X.buildSiege && !siege && game.attacks.find(a => a.attacker === p.id);
    if (att && afford('siege', true)) {
      const q = game.players[att.target];
      if (q && q.alive) {
        const fr2 = R.fortRadius * R.fortRadius, fb = facing(q);
        const fortified = game.buildings.some(f => f.kind === 'fort' && f.owner === q.id && fb.some(b => (f.x - b % game.w) ** 2 + (f.y - Math.floor(b / game.w)) ** 2 <= fr2));
        if ((fortified || density(q) > density(p)) && tryOn('siege', sampleTiles(game, p, 12, 0, 2, fb))) return;
      }
    }
    // Fort at the front of the biggest threat when its army is close to ours.
    if (foe && foe.troops > X.fortAt * p.troops && afford('fort', true) && tryOn('fort', sampleTiles(game, p, 12, 1, 3, facing(foe)))) return;
    // Port when boats target us, or when we have no land neighbours and rely on boats.
    if (ports < portsWanted() && afford('port') && tryOn('port', coastTiles())) return;
    if (wantBarracks()) return;
    // City deep inside: the sample furthest from any other land.
    if (afford('city')) {
      const c = sampleTiles(game, p, 16, 3, 12).map(t => [clearance(game, p, t, 10), t]).sort((a, b) => b[0] - a[0]);
      tryOn('city', c.map(x => x[1]));
    }
    return;
  }

  if (hard) {
    if (foe && foe.troops > p.troops && afford('fort', true) && tryOn('fort', sampleTiles(game, p, 12, 1, 3, facing(foe)))) return;
    if (ports < portsWanted() && afford('port') && tryOn('port', coastTiles())) return;
  }
  if (level === 'medium' && !near.length && ports < 1 && cities >= 1 && afford('port') && tryOn('port', coastTiles())) return;
  if (wantBarracks()) return;
  // City on an interior tile: no enemy-owned land within 6.
  if (afford('city')) tryOn('city', sampleTiles(game, p, 16, 2, 10).filter(t => clearance(game, p, t, 6, true) > 6));
}

// Troop sends to teammates (P30.9), checked about once a second on a bot's think. Easy never sends; Medium only
// feeds the front; Hard and Expert also rescue. The human is a teammate like any other (and never sends by itself).
//   every: seconds between checks; full: feed once troops reach this share of the cap; share: most of its troops a
//   send takes; keep: a rescue must leave this share of the cap; recent: no send to someone who sent to us this lately
const SEND = { every: 1, full: 0.9, share: 0.5, keep: 0.4, recent: 10 };
const SEND_LEVEL = { easy: 0, medium: 1, hard: 2, expert: 2 };

function botSend(game, p) {
  const lvl = SEND_LEVEL[p.botType];
  if (!lvl || !teamPlay(game, p) || game.phase !== 'play' || game.time < (p.nextSend || 0)) return;
  p.nextSend = game.time + SEND.every;
  if (!p.alive || !p.spawned || p.troops < 1) return;
  const cap = game.capOf(p), touch = game.borderOwners(p);
  const mates = game.players.filter(q => q !== p && q.alive && q.spawned && game.ally(p.id, q.id));
  const fresh = q => !(p.gotFrom && game.time - (p.gotFrom[q.id] === undefined ? -Infinity : p.gotFrom[q.id]) < SEND.recent);
  const next = mates.filter(q => touch.has(q.id) && fresh(q));
  if (!next.length) return;
  // Rescue: the touching teammate with the biggest hole between the enemy troops coming at it and its own.
  if (lvl >= 2) {
    let best = null;
    for (const q of next) {
      let inc = 0;
      for (const a of game.attacks) if (a.target === q.id && isFoe(game, q.id, a.attacker)) inc += a.troops;
      for (const b of game.boats) if (b.target === q.id && isFoe(game, q.id, b.owner)) inc += b.troops;
      if (inc - q.troops > 0 && (!best || inc - q.troops > best.gap)) best = { q, gap: inc - q.troops };
    }
    if (best) {
      const send = Math.min(best.gap, SEND.share * p.troops, game.capOf(best.q) - best.q.troops);
      if (send >= 1 && p.troops - send >= SEND.keep * cap && game.sendTroops(p, best.q, send)) return;
    }
  }
  // Feed the front: walled in (no enemy neighbour, no open land) and nearly full.
  if (p.troops < SEND.full * cap || game.touches(p.id, NEUTRAL) || neighbourIds(game, p).length) return;
  const bo = new Map(), owners = q => bo.get(q.id) || (bo.set(q.id, game.borderOwners(q)), bo.get(q.id));
  const dist = new Map(), queue = [];
  for (const q of mates) if ([...owners(q)].some(o => isFoe(game, q.id, o))) { dist.set(q.id, 0); queue.push(q); }
  for (let i = 0; i < queue.length; i++) {
    for (const r of mates) if (!dist.has(r.id) && owners(queue[i]).has(r.id)) { dist.set(r.id, dist.get(queue[i].id) + 1); queue.push(r); }
  }
  const send = SEND.share * p.troops;
  let best = null;
  for (const q of next) {
    const d = dist.get(q.id), room = game.capOf(q) - q.troops;
    if (d === undefined || room < 0.2 * send) continue;
    if (!best || d < best.d || d === best.d && room > best.room) best = { q, d, room };
  }
  if (best) game.sendTroops(p, best.q, send);
}

function botThink(game, p) {
  if (game.time >= (p.nextBuild || 0)) botBuild(game, p);
  if (game.time < p.nextThink) return;
  if (game.teamsOn) botSend(game, p);
  const T = BOT_TYPES[p.botType];
  if (T.patient) return patientThink(game, p, T.patient);
  const P = personality(game, p, T);
  if (firstMove(game, p, T.delay)) return;
  p.nextThink = game.time + P.think * (0.6 + game.rand() * 0.8);
  if (T.chaos) return chaosThink(game, p, T);
  const cap = game.capOf(p);
  if (game.frontCount(p.id) >= Math.floor(P.fronts)) return;
  if (game.rand() < T.idle) return;

  const near = neighbourIds(game, p);
  let target = null;
  if (near.length) {
    target = T.pick === 'random' ? near[Math.floor(game.rand() * near.length)]
      : near.reduce((a, b) => (density(b) < density(a) ? b : a));
    // A neighbour that sent troops at us lately is the likelier target.
    const sores = near.filter(q => sore(game, p, q, cap));
    if (sores.length && game.rand() < 0.5) target = sores[Math.floor(game.rand() * sores.length)];
    if (game.rules.relations) {
      // Weighted pick: thin-defended (low density) neighbours first, scaled by how we regard each.
      const w = near.map(q => regard(game, p, q, cap) / (T.pick === 'random' ? 1 : Math.max(0.05, density(q))));
      let x = game.rand() * w.reduce((a, b) => a + b, 0), i = 0;
      while (i < near.length - 1 && (x -= w[i]) > 0) i++;
      target = near[i];
      const av = avenger(game, p, near, cap);
      if (av) target = av;
      else if (!reason(game, p, target, cap)) target = null;
    }
    // Team games: a neighbour that teammates are already hitting scores x(1 + focus x k), on top of the weakest-first pick.
    if (game.teamsOn && near.some(q => focusMul(game, p, q) > 1)) {
      let bs = -1;
      for (const q of near) { const sc = focusMul(game, p, q) / (T.pick === 'random' ? 1 : Math.max(0.05, density(q))); if (sc > bs) { bs = sc; target = q; } }
    }
    if (spares(game, p, target)) target = near.filter(q => q !== game.human && game.standing(p.id, q.id) <= 0).reduce((a, b) => (!a || density(b) < density(a) ? b : a), null);
  }
  const open = game.touches(p.id, NEUTRAL);
  if (open && p.troops >= P.trigger * cap && !(target && game.rand() < P.aggression)) {
    game.launchAttack(p, NEUTRAL, p.troops * (game.time < P.earlyTime ? P.earlyShare : P.share));
  } else if (!open && p.troops >= P.trigger * cap && tryBoat(game, p, P.share, target ? 0 : P.warShare)) {
    return;
  } else if (target && p.troops >= (open ? P.trigger : P.war) * cap && p.troops >= (p.troops >= 0.9 * cap ? Math.min(P.odds, 0.5) : P.odds) * target.troops) {
    game.launchAttack(p, target.id, p.troops * P.warShare);
  }
}

// Easy's blunders: pour nearly every troop into open land (an empty army regrows slowly and is
// cheap to take), poke the strongest neighbour (and earn its grudge), or doze off for a while.
function blunder(game, p, r) {
  const k = r();
  if (k < 0.4 && game.touches(p.id, NEUTRAL)) { game.launchAttack(p, NEUTRAL, p.troops * (0.85 + r() * 0.15)); return; }
  const near = neighbourIds(game, p);
  if (k < 0.7 && near.length) {
    const big = near.reduce((a, b) => (b.troops > a.troops ? b : a));
    if (spares(game, p, big) || !reason(game, p, big, game.capOf(p))) { p.nextThink = game.time + 5 + r() * 10; return; }
    game.launchAttack(p, big.id, p.troops * (0.2 + r() * 0.2));
    return;
  }
  p.nextThink = game.time + 5 + r() * 10;
}

// Easy: a coin toss each time. Acts only above a random fill level, sends a random share, and
// picks open land or a random neighbour (or a boat) without weighing anything. `hit` is the chance
// a decision attacks a player, sending a random share within `hitShare`.
function chaosThink(game, p, T) {
  const r = () => game.rand();
  if (r() < T.idle) return;
  // A blunder: the plainly bad moves a new player makes, so Easy is beatable on purpose.
  if (T.blunder && r() < T.blunder) return blunder(game, p, r);
  if (p.troops < (0.1 + r() * 0.8) * game.capOf(p)) return;
  const share = 0.1 + r() * 0.7;
  const near = neighbourIds(game, p);
  if (near.length && r() < T.hit) {
    const cap = game.capOf(p), sores = near.filter(q => sore(game, p, q, cap));
    const av = avenger(game, p, near, cap);
    const who = av ? [av] : sores.length && r() < 0.5 ? sores : near;
    const hitShare = T.hitShare[0] + (share - 0.1) / 0.7 * (T.hitShare[1] - T.hitShare[0]);
    const q = who[Math.floor(r() * who.length)];
    if (!spares(game, p, q) && (av || reason(game, p, q, cap))) { game.launchAttack(p, q.id, p.troops * hitShare); return; }
  }
  if (game.touches(p.id, NEUTRAL)) { game.launchAttack(p, NEUTRAL, p.troops * share); return; }
  if (r() < 0.3) tryBoat(game, p, share, share);
}

const CAPITAL_AIM = 6, CAPITAL_BONUS = 1.5; // Hard/Expert: score x1.5 for a target whose Capital is within 6 tiles of our border facing them

// True when q has a Capital and one of p's border tiles touching q is within CAPITAL_AIM of it (never for our own).
function reachesCapital(game, p, q) {
  if (q === p) return false;
  const cap = game.capitalOf(q);
  if (!cap) return false;
  const w = game.w, lim = CAPITAL_AIM * CAPITAL_AIM, face = borderCache(game, p);
  for (const b of face.list) {
    if (face.face.get(b) !== q.id) continue;
    if ((b % w - cap.x) ** 2 + (Math.floor(b / w) - cap.y) ** 2 <= lim) return true;
  }
  return false;
}

function patientThink(game, p, E) {
  if (firstMove(game, p, E.delay)) return;
  const L = lean(game, p, E);
  p.nextThink = game.time + E.think * (0.7 + game.rand() * 0.6);
  const cap = game.capOf(p);
  const busy = target => game.attacks.some(a => a.attacker === p.id && a.target === target);
  const near = neighbourIds(game, p);
  const openCost = game.rules.tileCost * AVG_TERRAIN;
  // Troops we keep so that neighbours do not find us cheap.
  // A tiny enemy with a big army has a huge density but cannot take much, so the guard never
  // exceeds one and a half times the strongest neighbouring army.
  const guard = near.length ? Math.min(E.openGuard * Math.max(...near.map(density)) * p.tiles, 1.5 * Math.max(...near.map(q => q.troops))) : 0;

  // Snipe: a neighbour that just emptied itself is nearly as cheap as open land.
  for (const q of near) {
    const cost = estCost(game, p, q);
    if (busy(q.id) || cost > E.snipe * openCost || spares(game, p, q) || !reason(game, p, q, cap)) continue;
    const need = wipeCost(game, p, q) * 1.2, send = Math.min(p.troops - guard, need);
    // A snipe that does not finish the target must be worth the growth the troops would have produced.
    const lost = E.horizon ? Math.max(0, growthPerSec(p.troops, cap) - growthPerSec(p.troops - send, cap)) * E.horizon : 0;
    if (send < need && lost > send * E.netMin) continue;
    if (send > cost * 10) game.launchAttack(p, q.id, send);
  }

  // Only attack when it stays safe; among safe options take the most land, wiping someone out
  // counts double, and a player that can be wiped out is always worth it however small.
  const top = Math.max(1, ...game.players.filter(q => q.alive && q.spawned && q !== p && isFoe(game, p.id, q.id)).map(q => q.tiles));
  // Troop growth peaks at 40% of the cap. Below it, troops spent now are growth lost, so a patient bot
  // asks for a bigger safety margin and holds back small attacks until it has recovered.
  const x = p.troops / cap, deficit = Math.max(0, 0.4 - x) / 0.4;
  // A lucky round makes the tiles in front of an attack cheap for a moment: feed it while it lasts.
  if (E.luckTop && x >= E.minX) {
    for (const a of [...game.attacks]) {
      // Once per lucky round, which lasts until a.luckUntil.
      if (a.attacker !== p.id || a.target === NEUTRAL || a.aim || !(a.luck <= 0.8) || a.fedUntil === a.luckUntil) continue;
      const add = Math.min(p.troops * E.luckTop, p.troops - guard);
      a.fedUntil = a.luckUntil;
      if (add > game.rules.tileCost * 5) game.launchAttack(p, a.target, add);
    }
  }
  // Troops of growth given up over the next `horizon` seconds by sending `send` now (0 above the peak, where sending speeds growth up).
  const lostGrowth = send => (E.horizon ? Math.max(0, growthPerSec(p.troops, cap) - growthPerSec(p.troops - send, cap)) * E.horizon : 0);
  const choose = (targets, relaxed) => {
    const out = [];
    for (const q of targets) {
      if ((p.cool && p.cool[q.id]) > game.time || busy(q.id) || spares(game, p, q)) continue;
      const unprovoked = !reason(game, p, q, cap);
      let best = null;
      const tile = E.exact ? frontCost(game, p, q) : null;
      let fuzz = 1 + E.noise * (game.rand() * 2 - 1);
      // Their Capital within CAPITAL_AIM tiles of our front: taking it costs them troops and gold, so x1.5.
      if (game.rules.capital && reachesCapital(game, p, q)) fuzz *= CAPITAL_BONUS;
      // A target other boats are already heading for is less appealing (sharper bots mind more).
      if (!near.includes(q)) fuzz *= Math.pow(E.crowd, game.boats.filter(b => b.target === q.id && !(teamPlay(game, p) && b.owner !== p.id && game.ally(b.owner, p.id))).length);
      // A chip (15%, Expert only): an army at its cap regrows a slice at full speed, so a small
      // safe attack is nearly free even when a big one would leave the bot exposed.
      for (const share of E.chip || relaxed ? [0.08, 0.15, 0.3, 0.5, 0.7] : [0.3, 0.5, 0.7]) {
        const pl = plan(game, p, q, share, near.includes(q) ? near : [...near, q], tile, E.crowdK);
        const small = q.tiles <= E.cleanup * game.landTiles;
        if (unprovoked && !pl.wipes) continue; // no reason to start on a calm neighbour
        if (!relaxed && !pl.wipes && !small && (x < E.minX || (share < 0.3 && x < E.chipFrom))) continue;
        if (!relaxed && !pl.wipes && !small && lostGrowth(pl.send) / (tile || estCost(game, p, q)) > pl.gain * E.netMin) continue;
        if (pl.safe < E.safety * L.safety * (relaxed ? 0.6 : 1 + E.patience * deficit) || (pl.gain < E.minGain && !pl.wipes && !relaxed && q.tiles > E.cleanup * game.landTiles)) continue;
        // Land gained, doubled for a wipe-out, and more for hitting a rival that is a real contender.
        const score = pl.gain * (pl.wipes ? 2 : 1) * (1 + E.rival * q.tiles / top) * (1 + E.grudge * Math.min(1, game.grudge(p, q.id) / (0.25 * cap))) * (game.rules.relations ? 1 + 0.3 * Math.max(0, -game.standing(p.id, q.id)) / 100 : 1) * regard(game, p, q, cap) * fuzz;
        if (!best || score > best.score) best = { q, score, send: pl.send, wipes: pl.wipes };
      }
      if (best) out.push(best);
    }
    return out.sort((a, b) => b.score - a.score);
  };
  // An attack that ends at once (too few troops for the tile in front) must not be repeated
  // forever: leave that player alone for a while so the other options get their turn.
  // Extra fronts must leave a reserve: a thin army sits on the weak side of the growth hump.
  const spare = send => (game.frontCount(p.id) ? Math.min(send, p.troops - E.reserve * cap) : send);
  const strike = o => {
    const send = spare(o.send);
    if (send < game.rules.tileCost * 5) return false;
    p.cool = p.cool || {}; p.tried = p.tried || {};
    if (game.time - (p.tried[o.q.id] || -9) < 1.5) p.cool[o.q.id] = game.time + 10;
    p.tried[o.q.id] = game.time;
    return game.launchAttack(p, o.q.id, send);
  };

  // Prey across a gap: a weak player a few open tiles away is as good as a neighbour, so push a narrow
  // thrust across the gap and let the normal attack logic take over once the borders touch.
  if (E.reach && game.time >= (p.nextPrey || 0) && !game.attacks.some(a => a.attacker === p.id && a.aim)) {
    p.nextPrey = game.time + 1.5;
    let best = null;
    for (const g of game.gapTo(p, E.reach).values()) {
      const q = game.players[g.id];
      if (!q.alive || near.includes(q) || !isFoe(game, p.id, q.id)) continue;
      const pl = plan(game, p, q, 0.5, [...near, q]);
      if (pl.safe < E.safety * L.safety || (pl.gain < E.minGain && !pl.wipes && q.tiles > E.cleanup * game.landTiles)) continue;
      const send = g.depth * 8 * game.rules.tileCost * game.rules.contested * AVG_TERRAIN * 1.5 + 300;
      if (send > p.troops * 0.5 || p.troops - send < guard) continue;
      const score = (pl.gain * (pl.wipes ? 2 : 1)) / g.depth;
      if (!best || score > best.score) best = { score, send, q, tile: g.tile };
    }
    if (best) game.launchAttack(p, NEUTRAL, best.send, { x: best.tile % game.w, y: Math.floor(best.tile / game.w), target: best.q.id });
  }

  const ready = p.troops >= E.openTrigger * L.trigger * cap;
  const openTouch = game.touches(p.id, NEUTRAL);
  if (openTouch) {
    // Expanding is not always the best use of troops: an attack that gains nearly as much per troop
    // (more for a wipe-out or a strong rival) is taken instead, more readily by the sharper bots.
    if (E.attackBias && ready && game.frontCount(p.id) < E.fronts) {
      const openValue = 1 / (openCost * game.rules.contested);
      // Only for a wipe-out or a contender: hitting a minor player is not worth slowing down expansion.
      const o = choose(near).find(o => (o.wipes || o.q.tiles >= 0.8 * top) && o.score / o.send >= E.attackBias * openValue);
      if (o && strike(o)) return;
    }
    // The guard can swallow every troop when a neighbour has a bigger army; a small send still
    // clears the last open pockets, so the bot does not sit forever beside a few open tiles.
    const send = spare(Math.min(p.troops * E.openShare * L.share, Math.max(p.troops - guard, openCost * 30)));
    if (!busy(NEUTRAL) && ready && send > openCost * 5 && game.launchAttack(p, NEUTRAL, send)) return;
  }
  if (game.frontCount(p.id) >= E.fronts) return;
  const full = p.troops >= E.capAt * cap;
  // With land around, only expansion and the strategic strikes above are worth the troops,
  // unless growth has stalled at the cap.
  if (openTouch && !full) return;
  if (!openTouch && ready && game.neutralLeft() > 0 && tryBoat(game, p, E.openShare * L.share, 0)) return;

  let land = choose(near, full);
  // The sharpest bots weigh sea targets against land ones instead of only when land runs out.
  if (E.exact && game.time >= (p.nextSea || 0)) {
    p.nextSea = game.time + 2 + game.rand() * 4;
    const sea = choose(game.players.filter(q => q.alive && q.spawned && q !== p && !near.includes(q) && isFoe(game, p.id, q.id)), full);
    if (sea.length && (!land.length || sea[0].score * 0.7 > land[0].score) && sea.some(o => game.sendBoat(p, o.q.id, null, o.send, -1, avoid(p)))) return;
  }
  if (land.length && game.rules.relations) {
    // Answer a hit: the player that hit us lately goes first (Expert may still weigh numbers).
    const av = avenger(game, p, near, cap), o = av && land.find(o => o.q === av);
    if (o) land.unshift(o);
  }
  if (land.length) { strike(land[0]); return; }
  // Nothing worth taking by land: weigh every other player across the sea the same way.
  if (game.time < (p.nextSea || 0)) return;
  p.nextSea = game.time + 2 + game.rand() * 4;
  const sea = choose(game.players.filter(q => q.alive && q.spawned && q !== p && !near.includes(q) && isFoe(game, p.id, q.id)), full);
  sea.some(o => game.sendBoat(p, o.q.id, null, o.send, -1, avoid(p)));
}
