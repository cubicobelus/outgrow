// Game state and rules: ownership, troops, attacks. Bot decisions are in bots.js. No drawing here.

const TICK = 0.1; // seconds per simulation step
const NEUTRAL = -1;

const PLAYER_COLORS = [
  [235, 64, 52], [52, 120, 235], [240, 200, 40], [150, 70, 210], [30, 190, 170], [240, 130, 30],
  [220, 80, 170], [110, 200, 60], [90, 90, 200], [190, 120, 80], [60, 160, 230], [200, 200, 200],
  [130, 40, 60], [250, 170, 150], [40, 110, 80], [170, 170, 60],
  [0, 225, 255], [0, 235, 110], [255, 30, 200], [200, 150, 255],
];
// Team games (set in the constructor): you, your teammates, and every rival.
const YOU_BLUE = [35, 115, 245];
const MATE_BLUES = [[80, 195, 240], [55, 60, 175], [40, 165, 175], [125, 120, 235]];
const RIVAL_REDS = [[225, 45, 45], [165, 25, 55], [240, 110, 130], [205, 60, 120], [135, 35, 25]];
// Invented nations for the rivals. The order comes from the match seed through its own random stream, so the match itself plays the same.
const NATIONS = ['Veldia', 'Torvia', 'Karsk', 'Ombria', 'Selmark', 'Dravia', 'Norvane', 'Quista', 'Belgar', 'Ithria', 'Moravel', 'Zelmar',
  'Fennoria', 'Hestrel', 'Ulvania', 'Pelluna', 'Cassur', 'Ashkar', 'Lorune', 'Brennoc', 'Gallisk', 'Jorath', 'Wendral', 'Rhovar'];
function nationNames(seed) {
  const rng = mulberry32(seed ^ 0x6e616d65), a = NATIONS.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

class Game {
  // lineup: bot type keys from BOT_TYPES, one per bot. rules: this match's settings over the
  // defaults in ECON (match length, fronts, fresh ground, luck ...); read as game.rules everywhere.
  constructor(map, seed, lineup, rules = {}) {
    this.rules = Object.assign({}, ECON, rules);
    this.map = map;
    this.w = map.w; this.h = map.h;
    this.rand = mulberry32(seed ^ 0x9e3779b9);
    this.owner = new Int16Array(this.w * this.h).fill(NEUTRAL);
    this.takenAt = new Float32Array(this.w * this.h).fill(-1e9); // when each tile last changed owner
    this.players = [];
    this.attacks = [];
    this.boats = [];
    this.clashes = []; // player tiles just taken, flashed on the map
    this.feed = [];    // who was taken out by whom, for the kill feed: { victim, killer, time }
    this.wakes = []; // routes of boats that just landed, kept briefly so their trail can fade
    this.eliminated = []; // players in the order they fell
    this.history = { t: [], tiles: [], troops: [] }; // sampled every sampleEvery ticks, for the end-of-match graph
    this.sampleEvery = 20; this.ticks = 0;
    this.dirty = new Set();
    this.time = 0;
    this.relNext = 0;               // game time of the next once-a-second relations pass
    this.pacts = [];                // the human's alliances: { id: the bot, since, ends: when a broken one runs out, or null }
    this.offer = null;              // a bot asking for one: { id, until }
    this.askedAt = {};              // bot id -> when it may ask again
    this.pactNews = [];             // for the page to announce: { id, what: 'left' | 'ended' }
    this.phase = 'start';
    this.startLeft = this.rules.spawnTime;
    this.landTiles = 0;
    for (const t of map.terrain) if (t !== WATER) this.landTiles++;
    this.buildings = [];            // see build(): { id, kind, owner, tile, x, y, done, doneAt, until, ship }
    this.buildingMap = new Map();   // tile -> building
    this.nextBuildingId = 1;
    this.splashes = [];             // where a port ship sank a boat: { x, y, until }
    this.ores = [];                 // ore spots (tile indices), the only place for a Mine
    this.oreSet = new Set();
    this.seaId = null;              // lazily: water body id per tile, -1 for land
    this.seaSize = [];
    this.bfsPrev = new Int32Array(this.w * this.h);
    this.bfsMark = new Int32Array(this.w * this.h);
    this.bfsStamp = 0;
    if (this.rules.buildings) this.placeOres(seed);
    this.human = this.addPlayer('You', PLAYER_COLORS[0], null);
    const names = nationNames(seed);
    lineup.forEach((type, b) => {
      this.addPlayer(names[b % names.length] + (b < names.length ? '' : ` ${Math.floor(b / names.length) + 1}`), PLAYER_COLORS[(b + 1) % PLAYER_COLORS.length], type);
    });
    // Teams: rules.teams is a team number per player id (id 0 is the human). Absent or empty = free-for-all.
    const tm = this.rules.teams;
    this.teamsOn = !!(tm && tm.length);
    if (this.teamsOn && tm.length !== this.players.length) throw new Error(`rules.teams has ${tm.length} entries for ${this.players.length} players`);
    for (const p of this.players) p.team = this.teamsOn ? tm[p.id] : -1;
    this.teamCount = this.teamsOn ? Math.max(...tm) + 1 : 0;
    if (this.teamsOn) this.rules.relations = false; // no Diplomacy in team games
    // Team games: your side in blues, every rival in reds; which rival is which comes from the shade, the
    // border between players and the name. You are the strongest blue, so your land stands out from your mates'.
    if (this.teamsOn) {
      let b = 0, r = 0;
      for (const p of this.players) {
        if (p === this.human) p.color = YOU_BLUE;
        else if (p.team === this.human.team) p.color = MATE_BLUES[b++ % MATE_BLUES.length];
        else p.color = RIVAL_REDS[r++ % RIVAL_REDS.length];
      }
    }
    this.teamNetNext = 0;          // game time of the next once-a-second team trade pass
    this.transfers = [];            // troop sends between teammates in flight: { from, to, troops, at, x, y, tx, ty }
    this.sendStats = { sent: 0, taken: 0, returned: 0, lost: 0 };
  }

  // Players a and b (ids) are on the same side: the same player, teammates in a team game, or in an alliance.
  ally(a, b) {
    return a === b || (this.pacts.length > 0 && this.pactOf(a, b) !== null) || (this.teamsOn && a >= 0 && b >= 0 && this.players[a].team === this.players[b].team);
  }

  // ---- Alliances between the human and bots (Diplomacy) ----------------------------------------
  pactOf(a, b) {
    const h = this.human.id, o = a === h ? b : b === h ? a : -1;
    if (o < 0) return null;
    for (const p of this.pacts) if (p.id === o) return p;
    return null;
  }

  // The human takes the open offer: the pact starts, and troops on their way between the two go home.
  acceptOffer() {
    const o = this.offer, h = this.human;
    if (!o) return false;
    this.offer = null;
    this.askedAt[o.id] = this.time + this.rules.allyAgain;
    this.pacts.push({ id: o.id, since: this.time, ends: null });
    this.attacks = this.attacks.filter(a => {
      if (!((a.attacker === h.id && a.target === o.id) || (a.attacker === o.id && a.target === h.id))) return true;
      this.players[a.attacker].troops += a.troops;
      return false;
    });
    return true;
  }

  declineOffer() {
    if (this.offer) this.askedAt[this.offer.id] = this.time + this.rules.allyAgain;
    this.offer = null;
  }

  // The human ends an alliance: it holds for allyNotice more seconds, and the bot and its friends think less of you.
  breakPact(id) {
    const p = this.pactOf(this.human.id, id);
    if (!p || p.ends !== null) return false;
    p.ends = this.time + this.rules.allyNotice;
    this.askedAt[id] = p.ends + this.rules.allyAgain;
    this.hitStanding(this.human.id, id, this.rules.allyCost);
    return true;
  }

  // Once a second: broken alliances run out, bots leave when they have a reason, and a friendly neighbour may offer one.
  stepPacts() {
    const R = this.rules, h = this.human, n = this.pactNews;
    const share = h.tiles / this.landTiles;
    this.pacts = this.pacts.filter(p => {
      if (!h.alive || !this.players[p.id].alive) return false;
      if (p.ends !== null && this.time >= p.ends) { n.push({ id: p.id, what: 'ended' }); return false; }
      if (p.ends === null && botLeaves(this, this.players[p.id], share)) {
        p.ends = this.time + R.allyNotice;
        this.askedAt[p.id] = p.ends + R.allyAgain;
        this.addStanding(h.id, p.id, Math.min(0, -this.standing(h.id, p.id))); // no longer a friend
        n.push({ id: p.id, what: 'left' });
      }
      return true;
    });
    const o = this.offer, can = b => b.alive && h.nbrs.has(b.id) && botWouldAlly(this, b, share);
    if (!h.alive || !h.spawned || !h.nbrs) { this.offer = null; return; }
    if (o && (this.time >= o.until || !can(this.players[o.id]))) this.declineOffer();
    if (this.offer || this.pacts.length >= R.allyMax) return;
    let best = null;
    for (const id of h.nbrs) {
      const b = this.players[id];
      if (this.pactOf(h.id, id) || this.time < (this.askedAt[id] || 0) || !can(b)) continue;
      if (!best || this.standing(h.id, id) > this.standing(h.id, best.id)) best = b;
    }
    if (best) this.offer = { id: best.id, until: this.time + R.allyOffer };
  }

  // The owners of the land touching p's border (4 neighbours), other than p and neutral.
  borderOwners(p) {
    const w = this.w, owner = this.owner, id = p.id, seen = new Set();
    for (const t of p.border) {
      const x = t % w;
      let o;
      if (x > 0 && (o = owner[t - 1]) !== NEUTRAL && o !== id) seen.add(o);
      if (x < w - 1 && (o = owner[t + 1]) !== NEUTRAL && o !== id) seen.add(o);
      if (t >= w && (o = owner[t - w]) !== NEUTRAL && o !== id) seen.add(o);
      if ((o = owner[t + w]) !== undefined && o !== NEUTRAL && o !== id) seen.add(o);
    }
    return seen;
  }

  // Team games, once a second: teammates whose land touches (in a chain) form a trade group; p.net is
  // the group's other members, at most teamNetMax. Dead or unplaced players have 0.
  stepTeamNet() {
    const parent = this.players.map((_, i) => i);
    const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const live = p => p.alive && p.spawned;
    for (const p of this.players) {
      if (!live(p)) continue;
      for (const o of this.borderOwners(p)) {
        const q = this.players[o];
        if (live(q) && q.team === p.team) parent[find(p.id)] = find(o);
      }
    }
    const size = new Map();
    for (const p of this.players) if (live(p)) size.set(find(p.id), (size.get(find(p.id)) || 0) + 1);
    for (const p of this.players) p.net = live(p) ? Math.min(size.get(find(p.id)) - 1, this.rules.teamNetMax) : 0;
  }

  // ---- Troop sends between teammates -----------------------------------------------------------

  // Whether some tile of p has a 4-neighbour owned by q.
  touchesLand(p, q) { return this.borderOwners(p).has(q.id); }

  canSend(p, q) {
    if (!this.teamsOn || this.phase !== 'play' || p === q) return false;
    if (!p.alive || !p.spawned || !q.alive || !q.spawned || !this.ally(p.id, q.id)) return false;
    if (p.troops < 1 || !this.touchesLand(p, q)) return false;
    return this.transfers.filter(t => t.from === p.id).length < this.rules.maxSends;
  }

  // Sends troops to a teammate whose land touches p's; they arrive after sendDelay (see stepTransfers).
  sendTroops(p, q, troops) {
    if (!this.canSend(p, q)) return false;
    troops = Math.min(troops, p.troops);
    if (!(troops > 0)) return false;
    p.troops -= troops;
    // Where the arrow runs: the mean of p's border tiles that touch q, and of the q tiles they touch.
    const w = this.w, mine = [], theirs = new Set();
    for (const t of p.border) {
      let hit = false;
      for (const j of this.neighbors(t)) if (this.owner[j] === q.id) { theirs.add(j); hit = true; }
      if (hit) mine.push(t);
    }
    const mean = a => { let sx = 0, sy = 0; for (const t of a) { sx += t % w; sy += Math.floor(t / w); } return [sx / a.length, sy / a.length]; };
    const [x, y] = mean(mine), [tx, ty] = mean([...theirs]);
    this.transfers.push({ from: p.id, to: q.id, troops, at: this.time + this.rules.sendDelay, x, y, tx, ty });
    q.gotFrom = q.gotFrom || {};
    q.gotFrom[p.id] = this.time;
    this.sendStats.sent += troops;
    return true;
  }

  // Sends that have arrived: the receiver takes what fits under its cap, the rest goes back to the sender
  // (which may then sit above its cap) or is lost if the sender has fallen.
  stepTransfers() {
    const keep = [], St = this.sendStats;
    for (const t of this.transfers) {
      if (t.at > this.time + 1e-9) { keep.push(t); continue; }
      const s = this.players[t.from], r = this.players[t.to];
      let take = 0;
      if (r.alive) { take = Math.min(t.troops, Math.max(0, this.capOf(r) - r.troops)); r.troops += take; }
      const rest = t.troops - take;
      St.taken += take;
      if (s.alive) { s.troops += rest; St.returned += rest; } else St.lost += rest;
    }
    this.transfers = keep;
  }

  addPlayer(name, color, botType) {
    const p = {
      id: this.players.length, name, color, isBot: !!botType, botType, alive: true, spawned: false,
      troops: 0, tiles: 0, peak: 0, kills: 0, sumX: 0, sumY: 0, border: new Set(), nextThink: 0,
      spawnAt: 0.5 + this.rand() * (this.rules.spawnTime - 1.5), // when a bot places its start
      gold: 0, goldRate: 0, built: {}, // gold, last tick's gold per second, copies bought this match per kind
    };
    this.players.push(p);
    this.growRelations();
    return p;
  }

  // ---- Relations: standing between every pair, -100..100, the same both ways -------------------
  growRelations() {
    const n = this.players.length, old = this.rel, oldN = old ? Math.round(Math.sqrt(old.length)) : 0;
    const rel = new Float32Array(n * n), hit = new Float64Array(n * n).fill(-1e9);
    const base = this.rules.relations ? this.rules.relBase : 0;
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
      if (a < oldN && b < oldN) { rel[a * n + b] = old[a * oldN + b]; hit[a * n + b] = this.hitAt[a * oldN + b]; }
      else if (a !== b) rel[a * n + b] = base;
    }
    this.rel = rel; this.hitAt = hit; this.relN = n;
  }

  standing(a, b) { return a === b || a < 0 || b < 0 || a >= this.relN || b >= this.relN ? 0 : this.rel[a * this.relN + b]; }

  addStanding(a, b, d) {
    if (a === b || a < 0 || b < 0 || a >= this.relN || b >= this.relN) return;
    const n = this.relN, v = Math.max(-100, Math.min(100, this.rel[a * n + b] + d));
    this.rel[a * n + b] = v; this.rel[b * n + a] = v;
  }

  // The word for where a and b stand.
  relWord(a, b) { return this.pactOf(a, b) ? 'Ally' : this.relLabel(this.standing(a, b)); }

  relLabel(s) {
    const R = this.rules;
    return s <= R.relWar ? 'War' : s < 0 ? 'Hostile' : s >= R.relClose ? 'Close' : s >= R.relFriend ? 'Friendly' : 'Neutral';
  }

  // Game time troops were last sent between a and b, either way (a very negative number if never).
  lastHit(a, b) { return a === b || a < 0 || b < 0 || a >= this.relN || b >= this.relN ? -1e9 : this.hitAt[a * this.relN + b]; }

  // Called when `from` sends troops at player `to`. A fresh attack costs relHit; more troops into
  // a fight already running between them do not cost again (the per-second relFight covers that).
  noteSend(from, to, fresh) {
    if (to === NEUTRAL || to === from) return;
    const n = this.relN;
    this.hitAt[from * n + to] = this.time; this.hitAt[to * n + from] = this.time;
    if (this.rules.relations && fresh) this.hitStanding(from, to, 1);
  }

  // `from` hurt `to`: standing falls by mult x relHit and ripples to third parties.
  hitStanding(from, to, mult) {
    const R = this.rules;
    this.addStanding(from, to, -R.relHit * mult);
    // Ripple: the victim's friends think less of the attacker, the victim's enemies think more of it.
    for (const c of this.players) {
      if (c.id === from || c.id === to || !c.alive || !c.spawned) continue;
      const s = this.standing(c.id, to);
      if (s >= R.relFriend) this.addStanding(c.id, from, -R.relRipple * R.relHit * mult);
      else if (s < 0) this.addStanding(c.id, from, R.relRipple * R.relHit * mult);
    }
  }

  sendingAt(from, to) {
    return this.attacks.some(a => a.attacker === from && a.target === to) || this.boats.some(b => b.owner === from && b.target === to);
  }

  // Once a second: peace on quiet shared borders, the cost of running fights, friend trade.
  stepRelations() {
    const R = this.rules, n = this.relN, w = this.w, owner = this.owner;
    const fight = new Set();
    for (const a of this.attacks) if (a.target !== NEUTRAL) fight.add(a.attacker * n + a.target);
    for (const b of this.boats) if (b.target !== NEUTRAL) fight.add(b.owner * n + b.target);
    for (const p of this.players) {
      p.tradeGold = 0; p.tradeFriends = 0;
      if (!p.alive || !p.spawned) continue;
      const seen = new Set(), id = p.id;
      for (const t of p.border) {
        const x = t % w;
        let o;
        if (x > 0 && (o = owner[t - 1]) !== NEUTRAL && o !== id) seen.add(o);
        if (x < w - 1 && (o = owner[t + 1]) !== NEUTRAL && o !== id) seen.add(o);
        if (t >= w && (o = owner[t - w]) !== NEUTRAL && o !== id) seen.add(o);
        if ((o = owner[t + w]) !== undefined && o !== NEUTRAL && o !== id) seen.add(o);
      }
      p.nbrs = seen;
    }
    for (const p of this.players) {
      if (!p.alive || !p.spawned) continue;
      let friends = 0;
      for (const o of p.nbrs) {
        const q = this.players[o];
        if (!q.alive) continue;
        const s = this.rel[p.id * n + o];
        if (s >= R.relFriend) friends++;
        if (p.id > o && q.nbrs && q.nbrs.has(p.id)) continue; // a pair seen from both sides is handled once, from the lower id
        this.relPair(p.id, o, fight);
      }
      p.tradeFriends = Math.min(friends, R.relTradeMax);
      p.tradeGold = R.relTrade * p.tradeFriends;
    }
    // Pairs with no shared border drift back toward relBase (unless troops are in flight between them).
    for (const p of this.players) {
      if (!p.alive || !p.spawned) continue;
      for (let o = p.id + 1; o < n; o++) {
        const q = this.players[o];
        if (!q.alive || !q.spawned || p.nbrs.has(o) || (q.nbrs && q.nbrs.has(p.id)) || fight.has(p.id * n + o) || fight.has(o * n + p.id)) continue;
        const s = this.rel[p.id * n + o];
        if (s !== R.relBase) this.addStanding(p.id, o, s < R.relBase ? Math.min(R.relDrift, R.relBase - s) : -Math.min(R.relDrift, s - R.relBase));
      }
    }
    const done = new Set();
    for (const k of fight) {
      const a = Math.floor(k / n), b = k % n, u = Math.min(a, b) * n + Math.max(a, b);
      if (done.has(u)) continue;
      done.add(u);
      if (this.players[a].alive && this.players[b].alive) this.addStanding(a, b, -R.relFight);
    }
  }

  relPair(a, b, fight) {
    const n = this.relN, R = this.rules;
    if (fight.has(a * n + b) || fight.has(b * n + a)) return;
    if (this.time - this.hitAt[a * n + b] < R.relQuiet) return;
    this.addStanding(a, b, this.rel[a * n + b] < 0 ? R.relPeace / 2 : R.relPeace);
  }

  neighbors(i) {
    const w = this.w, x = i % w, y = (i - x) / w, out = [];
    if (x > 0) out.push(i - 1);
    if (x < w - 1) out.push(i + 1);
    if (y > 0) out.push(i - w);
    if (y < this.h - 1) out.push(i + w);
    return out;
  }

  isLand(i) { return this.map.terrain[i] !== WATER; }

  isBorder(i) {
    const o = this.owner[i];
    if (o === NEUTRAL) return false;
    const n = this.neighbors(i);
    if (n.length < 4) return true;
    for (const j of n) if (this.owner[j] !== o) return true;
    return false;
  }

  refreshBorder(i) {
    const o = this.owner[i];
    if (o === NEUTRAL) return;
    const set = this.players[o].border;
    if (this.isBorder(i)) set.add(i); else set.delete(i);
  }

  setOwner(i, pid) {
    const old = this.owner[i];
    const x = i % this.w, y = (i - x) / this.w;
    if (old !== NEUTRAL) {
      const p = this.players[old];
      p.tiles--; p.sumX -= x; p.sumY -= y; p.border.delete(i);
      if (p.tiles <= 0) this.eliminate(p, pid);
    }
    this.owner[i] = pid;
    this.takenAt[i] = this.time;
    if (this.buildings.length) this.captureBuilding(i, pid);
    if (pid !== NEUTRAL) {
      const p = this.players[pid];
      p.tiles++; p.sumX += x; p.sumY += y;
    }
    this.refreshBorder(i);
    this.dirty.add(i);
    for (const j of this.neighbors(i)) { this.refreshBorder(j); this.dirty.add(j); }
  }

  eliminate(p, by) {
    p.alive = false;
    this.eliminated.push(p);
    if (by !== undefined && by !== NEUTRAL && by !== p.id) this.players[by].kills++;
    this.feed.push({ victim: p.name, killer: by !== undefined && by !== NEUTRAL ? this.players[by].name : null, time: this.time });
    if (this.feed.length > 20) this.feed.shift();
    this.boats = this.boats.filter(b => b.owner !== p.id);
    for (let o = 0; o < this.relN; o++) { this.rel[p.id * this.relN + o] = 0; this.rel[o * this.relN + p.id] = 0; }
    p.tradeGold = 0; p.tradeFriends = 0;
    p.troops = 0;
    this.attacks = this.attacks.filter(a => a.attacker !== p.id);
  }

  // A start must be open land and at least this.rules.spawnGap tiles from every other start.
  canSpawn(p, cx, cy, gap = this.rules.spawnGap) {
    const c = cy * this.w + cx;
    if (cx < 0 || cy < 0 || cx >= this.w || cy >= this.h || !this.isLand(c)) return false;
    if (this.owner[c] !== NEUTRAL && this.owner[c] !== p.id) return false;
    return !this.players.some(q => q !== p && q.spawned && (q.spawnX - cx) ** 2 + (q.spawnY - cy) ** 2 < gap * gap);
  }

  // Claims a small disc around (cx, cy), moving p's start if it already has one.
  spawn(p, cx, cy, gap) {
    if (!this.canSpawn(p, cx, cy, gap)) return false;
    if (p.spawned) this.clearStart(p);
    const r = this.rules.spawnRadius;
    for (let y = cy - r; y <= cy + r; y++) {
      for (let x = cx - r; x <= cx + r; x++) {
        if (x < 0 || y < 0 || x >= this.w || y >= this.h) continue;
        if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
        const i = y * this.w + x;
        if (this.isLand(i) && this.owner[i] === NEUTRAL) this.setOwner(i, p.id);
      }
    }
    p.spawned = true;
    p.spawnX = cx; p.spawnY = cy;
    p.troops = this.capOf(p) * this.rules.startTroopsFrac;
    return true;
  }

  // Gives the start back without eliminating the player (only during the starting window).
  clearStart(p) {
    const tiles = [...p.border];
    for (let i = 0; i < this.owner.length; i++) if (this.owner[i] === p.id) tiles.push(i);
    for (const i of tiles) this.owner[i] = NEUTRAL;
    p.tiles = 0; p.sumX = 0; p.sumY = 0; p.border.clear();
    for (const i of tiles) {
      this.dirty.add(i);
      for (const j of this.neighbors(i)) { this.refreshBorder(j); this.dirty.add(j); }
    }
  }

  // A random valid spot. With `looks` above 1, compares that many and keeps the best: far from
  // other starts, plenty of cheap plains nearby and land (not water) to grow into. Bots look more
  // the better they are: Easy takes the first spot, Medium 3, Hard 10, Expert 60.
  findStart(p, looks = 1) {
    if (this.teamsOn) looks = Math.max(looks, 10);
    const smart = looks > 1;
    let best = null, bestScore = -1, found = 0;
    for (let tries = 0; tries < 3000 && found < looks; tries++) {
      const x = Math.floor(this.rand() * this.w), y = Math.floor(this.rand() * this.h);
      if (!this.canSpawn(p, x, y, tries < 2500 ? this.rules.spawnGap : 4)) continue;
      found++;
      let score = 0;
      if (smart) {
        let near = 40;
        for (const q of this.players) if (q !== p && q.spawned) near = Math.min(near, Math.hypot(q.spawnX - x, q.spawnY - y));
        let plains = 0, room = 0;
        for (let dy = -12; dy <= 12; dy += 2) for (let dx = -12; dx <= 12; dx += 2) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= this.w || yy >= this.h) continue;
          const t = this.map.terrain[yy * this.w + xx];
          if (t !== WATER) room++;
          if (t === PLAINS && dx * dx + dy * dy <= 64) plains++;
        }
        score = near + plains * 0.3 + room * 0.1;
        if (this.teamsOn) {
          // Team games: start near teammates' starts and far from enemy starts (a term with no such start counts 0).
          let dTeam = Infinity, dEnemy = Infinity;
          for (const q of this.players) {
            if (q === p || !q.spawned) continue;
            const d = Math.hypot(q.spawnX - x, q.spawnY - y);
            if (q.team === p.team) dTeam = Math.min(dTeam, d); else dEnemy = Math.min(dEnemy, d);
          }
          if (dTeam < Infinity) score += this.rules.teamNear * (40 - Math.min(40, dTeam));
          if (dEnemy < Infinity) score += this.rules.teamFar * Math.min(40, dEnemy);
        }
      }
      if (score > bestScore) { best = [x, y]; bestScore = score; }
    }
    return best;
  }

  placeBot(p) {
    const spot = this.findStart(p, { medium: 3, hard: 10, expert: 60 }[p.botType] || 1);
    if (spot) this.spawn(p, spot[0], spot[1], 4);
    else p.alive = false;
  }

  // Starting window: bots drop in at random moments, the human may place and move freely.
  stepStart() {
    this.startLeft -= TICK;
    const elapsed = this.rules.spawnTime - this.startLeft;
    for (const p of this.players) {
      if (!p.isBot || !p.alive || p.spawned || elapsed < p.spawnAt) continue;
      // Team games: the human's teammates give the human a few seconds to place first, so they can settle near.
      if (this.teamsOn && p.team === this.human.team && this.human.alive && !this.human.spawned && elapsed < 6) continue;
      this.placeBot(p);
    }
    if (this.startLeft > 0) return;
    for (const p of this.players) {
      if (!p.alive || p.spawned) continue;
      if (p.isBot) this.placeBot(p);
      else { const spot = this.findStart(p); if (spot) this.spawn(p, spot[0], spot[1], 4); }
    }
    this.phase = 'play';
    this.time = 0;
    if (this.capitalOn()) for (const p of this.players) if (p.alive && p.spawned) this.foundCapital(p, this.nearestOwned(p, p.spawnY * this.w + p.spawnX));
  }

  // Tiles of `target` (or neutral land) touching `attacker`, with how many attacker tiles each touches.
  front(attacker, target) {
    const counts = new Map();
    for (const b of this.players[attacker].border) {
      for (const j of this.neighbors(b)) {
        if (this.owner[j] === target && this.isLand(j)) counts.set(j, (counts.get(j) || 0) + 1);
      }
    }
    return counts;
  }

  // An attack's front. A beachhead attack (from a boat, with `edge`) only spreads from the tiles
  // it took itself; any other attack uses the attacker's whole border with the target.
  frontOf(a) {
    if (!a.edge) return this.front(a.attacker, a.target);
    const counts = new Map();
    for (const t of a.edge) {
      let open = false;
      if (this.owner[t] === a.attacker) {
        for (const j of this.neighbors(t)) {
          if (this.owner[j] === a.target && this.isLand(j)) { counts.set(j, (counts.get(j) || 0) + 1); open = true; }
        }
      }
      if (!open) a.edge.delete(t);
    }
    return counts;
  }

  // Players within `maxDepth` tiles of p across open land that p does not touch yet: for each, how many
  // open tiles lie in between (`depth`, 1 = a single tile of gap) and the player's tile nearest the way in.
  gapTo(p, maxDepth, cap = 6000) {
    const seen = new Set(), out = new Map();
    let frontier = [];
    for (const b of p.border) for (const j of this.neighbors(b)) {
      if (this.owner[j] === NEUTRAL && this.isLand(j) && !seen.has(j)) { seen.add(j); frontier.push(j); }
    }
    for (let d = 1; d <= maxDepth && frontier.length && seen.size < cap; d++) {
      const next = [];
      for (const i of frontier) for (const j of this.neighbors(i)) {
        const o = this.owner[j];
        if (o === NEUTRAL) { if (this.isLand(j) && !seen.has(j)) { seen.add(j); next.push(j); } }
        else if (o !== p.id && !out.has(o)) out.set(o, { id: o, depth: d, tile: j });
      }
      frontier = next;
    }
    return out;
  }

  // How many troops `id` has sent at p lately (halves every 2 minutes).
  grudge(p, id) {
    const g = p.grudge && p.grudge[id];
    return g ? g.v * Math.pow(0.5, (this.time - g.t) / 120) : 0;
  }

  frontCount(id) { return this.attacks.filter(a => a.attacker === id).length; }

  touches(attacker, target) {
    for (const b of this.players[attacker].border) {
      for (const j of this.neighbors(b)) if (this.owner[j] === target && this.isLand(j)) return true;
    }
    return false;
  }

  // Whether p owns any tile on landmass `landId` (read from the border tiles, so it is cheap).
  ownsOnLandmass(p, landId) {
    if (landId < 0) return false;
    for (const b of p.border) if (this.map.landId[b] === landId) return true;
    return false;
  }

  // `aim` ({ x, y, target }) makes an open-land attack a thrust: it only takes the open tiles nearest
  // that point and stops as soon as the attacker touches the player `target`.
  launchAttack(p, target, troops, aim) {
    troops = Math.min(troops, p.troops);
    if (!p.alive || target === p.id || troops < 1) return false;
    if (this.ally(p.id, target)) return false;
    if (!this.touches(p.id, target)) return false;
    // At most this.rules.maxFronts attacks at once; more troops at a target already being attacked just join it.
    if (this.attacks.filter(a => a.attacker === p.id).length >= this.rules.maxFronts) {
      const joins = !aim && this.attacks.some(a => a.attacker === p.id && a.target === target && !a.edge && !a.aim);
      const counter = this.attacks.find(a => a.attacker === target && a.target === p.id);
      if (!joins && !(counter && troops <= counter.troops)) return false;
    }
    if (target !== NEUTRAL) this.noteSend(p.id, target, !this.sendingAt(p.id, target));
    p.troops -= troops;
    // The target remembers who sent troops at it (a grudge that fades with a 2 minute half-life).
    if (target !== NEUTRAL) {
      const t = this.players[target], old = t.grudge && t.grudge[p.id];
      t.grudge = t.grudge || {};
      t.grudge[p.id] = { v: (old ? old.v * Math.pow(0.5, (this.time - old.t) / 120) : 0) + troops, t: this.time };
    }
    // Opposing attacks between the same two players cancel out first.
    const counter = this.attacks.find(a => a.attacker === target && a.target === p.id);
    if (counter) {
      const clash = Math.min(counter.troops, troops);
      counter.troops -= clash; troops -= clash;
      if (counter.troops <= 0) this.attacks.splice(this.attacks.indexOf(counter), 1);
      if (troops <= 0) return true;
    }
    const same = aim ? null : this.attacks.find(a => a.attacker === p.id && a.target === target && !a.edge && !a.aim);
    if (same) same.troops += troops;
    else this.attacks.push({ attacker: p.id, target, troops, aim });
    return true;
  }

  // Fresh ground: how much of its owner's defense a tile has, from
  // freshWeak the moment it is taken up to 1 after freshTime seconds. Always 1 with the rule off.
  // With `attacker` given, an active Siege camp of that player makes enemy tiles in its radius
  // defend as just taken.
  freshness(i, attacker) {
    let f = 1;
    if (this.rules.freshGround) {
      const age = this.time - this.takenAt[i];
      f = age >= this.rules.freshTime ? 1 : this.rules.freshWeak + (1 - this.rules.freshWeak) * age / this.rules.freshTime;
    }
    if (attacker !== undefined && this.buildings.length && f > this.rules.freshWeak && this.sieged(i, attacker)) f = this.rules.freshWeak;
    return f;
  }

  // Battle luck: every luckRound seconds an attack on a player rolls a
  // factor for its cost per tile, averaging 1. Below 1 the attacker is lucky, above 1 the defender
  // is. The roll is the same for every fight, big or small, attacker or defender: luck favours no side.
  rollLuck(a, def) {
    if (!this.rules.battleLuck || !def) { a.luck = 1; return; }
    if (a.luckUntil !== undefined && this.time < a.luckUntil) return;
    const s = this.rules.luckSpread;
    const z = Math.sqrt(-2 * Math.log(1 - this.rand())) * Math.cos(2 * Math.PI * this.rand());
    a.luck = Math.max(0.5, Math.min(2, Math.exp(s * z - s * s / 2)));
    a.luckUntil = this.time + this.rules.luckRound;
  }

  // Terrain multiplies everything. Open land touching a rival's border is contested and costs
  // more; owned land costs more the more troops the defender holds per tile, and big empires
  // can be made to pay extra to attack players (sizePenalty, off by default).
  tileCost(i, target, attacker) {
    const mult = TERRAIN[this.map.terrain[i]].mult;
    if (target === NEUTRAL) {
      let cost = this.rules.tileCost * mult;
      for (const j of this.neighbors(i)) {
        const o = this.owner[j];
        if (o !== NEUTRAL && !this.ally(o, attacker)) { cost *= this.rules.contested; break; }
      }
      return cost;
    }
    const d = this.players[target];
    const cost = (this.rules.tileCost + this.rules.defenseMult * this.freshness(i, attacker) * d.troops / Math.max(1, d.tiles)) * mult *
      (1 + this.rules.sizePenalty * this.players[attacker].tiles / this.landTiles);
    return this.buildings.length ? cost * this.fortFactor(i, target, attacker) : cost;
  }

  stepAttack(a) {
    const attacker = this.players[a.attacker];
    const def = a.target === NEUTRAL ? null : this.players[a.target];
    if (a.aim && this.touches(a.attacker, a.aim.target)) return false;
    const counts = this.frontOf(a);
    if (counts.size === 0) return false;
    if (a.aim) {
      // A thrust: keep only the front tiles nearest the aim point.
      const dist = new Map();
      let best = Infinity;
      for (const i of counts.keys()) {
        const d = Math.hypot(i % this.w - a.aim.x, Math.floor(i / this.w) - a.aim.y);
        dist.set(i, d);
        if (d < best) best = d;
      }
      for (const [i, d] of dist) if (d > best + 3.5) counts.delete(i);
    }
    // A big force for the front it pushes against moves faster, a thin one slower: speed follows how
    // many front-widths of tiles the troops can pay for (1 = the base speed).
    let avg = 0, sample = 0;
    for (const i of counts.keys()) { avg += this.tileCost(i, a.target, a.attacker); if (++sample >= 24) break; }
    const speed = Math.max(0.5, Math.min(2.5, 0.6 + 0.4 * Math.sqrt(a.troops / (counts.size * (avg / sample)))));
    let pick = [];
    if (def) {
      // Against a player the front moves as a line: the most wrapped tiles fall first, so gaps
      // fill in before the line pushes deeper. Rough ground slows the whole line and costs more.
      let sumMult = 0;
      const cand = [];
      const forts = this.rules.fortHold && this.buildings.some(b => b.kind === 'fort' && b.done && b.owner === def.id);
      for (const [i, c] of counts) {
        // Behind a Fort's wall most tiles hold this tick, and the line moves on elsewhere.
        if (forts) { const f = this.fortFactor(i, def.id, attacker.id, true); if (f > 1 && this.rand() * f > 1) continue; }
        sumMult += TERRAIN[this.map.terrain[i]].mult; cand.push([i, c + this.rand() * 0.6]);
      }
      if (!cand.length) return true;
      const n = Math.max(1, Math.round(cand.length * this.rules.spreadFrac * speed * 1.15 / Math.pow(sumMult / cand.length, 1.3) + this.rand() - 0.5));
      cand.sort((p, q) => q[1] - p[1]);
      pick = cand.slice(0, n).map(x => x[0]);
    } else {
      // Open land: every front tile may fall this tick, each terrain at its own pace (plains fast,
      // mountains about four times slower), so a front touching both advances on both, unequally.
      // Tiles already wrapped by the attacker fall sooner, which keeps fronts smooth.
      for (const [i, c] of counts) {
        const mult = TERRAIN[this.map.terrain[i]].mult;
        if (this.rand() < this.rules.spreadFrac * speed * (0.6 + 0.4 * c) / Math.pow(mult, 1.3)) pick.push(i);
      }
      for (let k = pick.length - 1; k > 0; k--) { const j = Math.floor(this.rand() * (k + 1)); [pick[k], pick[j]] = [pick[j], pick[k]]; }
    }
    let sx = 0, sy = 0, taken = 0, spent = false;
    this.rollLuck(a, def);
    for (const i of pick) {
      const cost = this.tileCost(i, a.target, a.attacker) * a.luck;
      if (a.troops < cost) { spent = true; break; }
      a.troops -= cost;
      // The defender loses the troops that held the tile (fewer on fresh ground).
      if (def) def.troops -= Math.min(def.troops, this.freshness(i, attacker.id) * def.troops / Math.max(1, def.tiles));
      this.setOwner(i, attacker.id);
      if (a.edge) a.edge.add(i);
      if (def) this.clashes.push({ i, until: this.time + 0.6 });
      sx += i % this.w; sy += Math.floor(i / this.w); taken++;
      if (def && !def.alive) break;
    }
    // Where the fighting is, smoothed, for the number drawn on the map.
    if (taken) {
      const x = sx / taken, y = sy / taken;
      if (a.fx === undefined || Math.hypot(a.fx - x, a.fy - y) > 25) { a.fx = x; a.fy = y; }
      else { a.fx += (x - a.fx) * 0.15; a.fy += (y - a.fy) * 0.15; }
    }
    if (spent || (def && !def.alive)) return false;
    return a.troops >= this.rules.tileCost;
  }

  // ---- boats ----

  isWater(i) { return this.map.terrain[i] === WATER; }

  // Whether the patch of land around tile i (same owner, connected) touches p's territory.
  reachableByLand(p, i) {
    const o = this.owner[i];
    const seen = new Set([i]), stack = [i];
    while (stack.length) {
      const t = stack.pop();
      for (const j of this.neighbors(t)) {
        if (this.owner[j] === p.id) return true;
        if (!seen.has(j) && this.owner[j] === o && this.isLand(j)) { seen.add(j); stack.push(j); }
      }
    }
    return false;
  }

  hasCoast(p) {
    for (const b of p.border) for (const j of this.neighbors(b)) if (this.isWater(j)) return true;
    return false;
  }

  neutralLeft() {
    let owned = 0;
    for (const p of this.players) if (p.alive) owned += p.tiles;
    return this.landTiles - owned;
  }

  // Water tiles a boat can move to from water tile i: the four sides plus diagonals that do not
  // cut across a land corner, so routes run straight and diagonal instead of in steps.
  seaSteps(i) {
    const w = this.w, x = i % w, y = (i - x) / w, out = [];
    for (const j of this.neighbors(i)) if (this.isWater(j)) out.push(j);
    for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= this.h) continue;
      const j = ny * w + nx;
      if (this.isWater(j) && this.isWater(y * w + nx) && this.isWater(ny * w + x)) out.push(j);
    }
    return out;
  }

  // Players a and b are enemies for ships: never the same player; under Diplomacy not when either holds the other at Friendly or better.
  hostile(a, b) {
    if (a === b || this.ally(a, b)) return false;
    if (this.rules.relations) { const f = this.rules.relFriend; if (this.standing(a, b) >= f || this.standing(b, a) >= f) return false; }
    return true;
  }

  // The Port whose afloat warship guards `landTile` against player pid: a hostile Port (finished, ship afloat) within
  // portRange of the landing, and (unless `anywhere`) its ship within guardReach of `waterTile`. Null if none or portGuard is off.
  guarded(pid, landTile, waterTile, anywhere = false) {
    const R = this.rules, w = this.w;
    if (!R.portGuard) return null;
    const lx = landTile % w, ly = (landTile - lx) / w, wx = waterTile % w, wy = (waterTile - wx) / w;
    for (const b of this.buildings) {
      const s = b.ship;
      if (b.kind !== 'port' || !b.done || !s || s.downUntil !== null || !this.hostile(b.owner, pid)) continue;
      if ((b.x - lx) ** 2 + (b.y - ly) ** 2 > R.portRange ** 2) continue;
      if (!anywhere && (s.x - wx) ** 2 + (s.y - wy) ** 2 > R.guardReach ** 2) continue;
      return b;
    }
    return null;
  }

  // Sends a boat from p's coast to a shore of `target` (a player id or NEUTRAL) on landmass
  // `landmass` (any landmass when null): the shore closest to tile `near` if given, else the
  // closest one by sea. Returns false if there is no way there. With a finished Port the route
  // starts there when it reaches a shore. opts.avoidGuarded (bots) skips shores a hostile Port guards.
  sendBoat(p, target, landmass, troops, near = -1, opts = null) {
    troops = Math.min(troops, p.troops);
    if (!p.alive || troops < this.rules.tileCost * 3 || target === p.id) return false;
    if (this.ally(p.id, target)) return false;
    if (this.boats.filter(b => b.owner === p.id).length >= this.rules.maxBoats) return false;
    const nx = near % this.w, ny = Math.floor(near / this.w), R = this.rules;
    let skipped = false;
    const ownCover = j => {
      for (const b of this.buildings) {
        if (b.kind !== 'port' || !b.done || b.owner !== p.id || !b.ship || b.ship.downUntil !== null) continue;
        if ((b.x - j % this.w) ** 2 + (b.y - Math.floor(j / this.w)) ** 2 <= R.portRange ** 2) return true;
      }
      return false;
    };
    const search = starts => {
      const prev = new Int32Array(this.w * this.h).fill(-2);
      const queue = [];
      for (const j of starts) if (prev[j] === -2) { prev[j] = -1; queue.push(j); }
      let best = null, bestD = Infinity;
      for (let qi = 0; qi < queue.length; qi++) {
        const wtile = queue[qi];
        for (const j of this.seaSteps(wtile)) if (prev[j] === -2) { prev[j] = wtile; queue.push(j); }
        for (const j of this.neighbors(wtile)) {
          if (this.isWater(j)) continue;
          if (this.owner[j] === target && (landmass === null || this.map.landId[j] === landmass)) {
            if (opts && opts.avoidGuarded && this.guarded(p.id, j, wtile, true) && !ownCover(j)) { skipped = true; continue; }
            if (near < 0) { best = [wtile, j]; break; }
            const d = (j % this.w - nx) ** 2 + (Math.floor(j / this.w) - ny) ** 2;
            if (d < bestD) { bestD = d; best = [wtile, j]; }
          }
        }
        if (best && near < 0) break;
      }
      if (!best) return null;
      const path = [];
      for (let t = best[0]; t !== -1; t = prev[t]) path.push(t);
      path.reverse();
      return { path, land: best[1] };
    };
    let found = null, fromPort;
    const ports = this.buildings.filter(b => b.kind === 'port' && b.done && b.owner === p.id && this.portHome(b.tile) >= 0);
    if (ports.length) {
      found = search(ports.map(b => this.portHome(b.tile)));
      if (found) fromPort = ports.find(b => this.portHome(b.tile) === found.path[0]).id;
    }
    if (!found) {
      const starts = [];
      for (const b of p.border) for (const j of this.neighbors(b)) if (this.isWater(j)) starts.push(j);
      found = search(starts);
    }
    if (skipped) p.guardedAt = this.time;
    if (!found) return false;
    if (target !== NEUTRAL) this.noteSend(p.id, target, !this.sendingAt(p.id, target));
    p.troops -= troops;
    const boat = { owner: p.id, target, troops, path: found.path, pos: 0, land: found.land };
    if (fromPort !== undefined) { boat.fromPort = fromPort; boat.launched = this.time; }
    this.boats.push(boat);
    return true;
  }

  stepBoats() {
    const keep = [];
    for (const b of this.boats) {
      const p = this.players[b.owner];
      if (!p.alive) continue;
      b.pos += this.rules.boatSpeed * TICK;
      if (b.pos < b.path.length - 1) { keep.push(b); continue; }
      this.wakes.push({ owner: b.owner, path: b.path, until: this.time + 3 });
      // P53: a hostile warship near the landing, with its Port in range of the beach, sinks the boat.
      if (this.rules.portGuard && this.guarded(p.id, b.land, b.path[b.path.length - 1])) {
        const lt = b.path[b.path.length - 1];
        this.splashes.push({ x: lt % this.w, y: Math.floor(lt / this.w), until: this.time + 1 });
        continue;
      }
      // Landed: whoever holds the beach now is the enemy.
      const target = this.owner[b.land];
      if (target === p.id || this.ally(p.id, target)) { p.troops += b.troops; continue; } // own or a teammate's beach: the troops come home
      const cost = this.tileCost(b.land, target, p.id);
      if (b.troops < cost) continue; // too few to take the beach: lost
      b.troops -= cost;
      if (target !== NEUTRAL) {
        const d = this.players[target];
        d.troops -= Math.min(d.troops, d.troops / Math.max(1, d.tiles));
      }
      this.setOwner(b.land, p.id);
      // The landing party fights on from the beach only, never merging into attacks elsewhere.
      this.attacks.push({ attacker: p.id, target, troops: b.troops, edge: new Set([b.land]),
        fx: b.land % this.w, fy: Math.floor(b.land / this.w) });
    }
    this.boats = keep;
    this.wakes = this.wakes.filter(t => t.until > this.time);
    if (this.clashes.length) this.clashes = this.clashes.filter(c => c.until > this.time);
  }

  step() {
    if (this.phase === 'start') return this.stepStart();
    this.time += TICK;
    // Players and attacks are visited from a random starting point each tick, so nobody gains from
    // being first in the list (two equal bots otherwise split about 4 to 1).
    const n = this.players.length, off = Math.floor(this.rand() * n);
    for (let k = 0; k < n; k++) {
      const p = this.players[(k + off) % n];
      if (!p.alive || !p.spawned) continue;
      const cap = this.capOf(p);
      p.troops += growthPerSec(p.troops, cap) * TICK;
      let bar = 0;
      for (const b of this.buildings) if (b.kind === 'barracks' && b.done && b.owner === p.id) bar++;
      if (bar && p.troops < cap) p.troops = Math.min(cap, p.troops + this.rules.barracksRate * cap * bar * TICK);
      if (p.isBot && !p.passive) botThink(this, p); // passive: the tutorial's rival
    }
    const keep = [], list = this.attacks, m = list.length, offA = m ? Math.floor(this.rand() * m) : 0;
    for (let k = 0; k < m; k++) {
      const a = list[(k + offA) % m];
      if (this.stepAttack(a)) keep.push(a);
      else if (this.players[a.attacker].alive) this.players[a.attacker].troops += a.troops;
    }
    this.attacks = keep;
    this.stepBoats();
    if (this.transfers.length) this.stepTransfers();
    if (this.teamsOn && this.time >= this.teamNetNext - 1e-9) { this.teamNetNext = this.time + 1; this.stepTeamNet(); }
    if (this.rules.relations && this.time >= this.relNext - 1e-9) { this.relNext = this.time + 1; this.stepRelations(); if (this.rules.alliances && this.human.isBot === false && this.human.spawned) this.stepPacts(); }
    if (this.rules.buildings) { this.stepBuildings(); this.stepShips(); }
    for (const p of this.players) if (p.tiles > p.peak) p.peak = p.tiles;
    if (this.ticks++ % this.sampleEvery === 0) this.record();
  }

  // ---- Gold and buildings -------------------------------------------------------------------

  // Ore spots on hills and mountains from their own generator, so the game's rand never moves.
  placeOres(seed) {
    const rng = mulberry32(seed ^ 0x6f726531), t = this.map.terrain, cand = [];
    for (let i = 0; i < t.length; i++) if (t[i] === HILLS || t[i] === MOUNTAINS) cand.push(i);
    for (let i = cand.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const v = cand[i]; cand[i] = cand[j]; cand[j] = v; }
    const want = Math.max(1, Math.floor(this.landTiles / this.rules.orePerLand)), gap2 = this.rules.oreGap ** 2;
    for (const c of cand) {
      if (this.ores.length >= want) break;
      const x = c % this.w, y = (c - x) / this.w;
      if (this.ores.every(o => (o % this.w - x) ** 2 + (Math.floor(o / this.w) - y) ** 2 >= gap2)) this.ores.push(c);
    }
    this.oreSet = new Set(this.ores);
  }

  buildingAt(tile) { return this.buildingMap.get(tile) || null; }

  // The owner's troop cap, with +cityCap for each finished City and +capitalCap for a held Capital,
  // then x(1 + relTradeCap) per trading friend under Diplomacy.
  capOf(p) {
    let cities = 0, cap = 0;
    for (const b of this.buildings) if (b.done && b.owner === p.id) { if (b.kind === 'city') cities++; else if (b.kind === 'capital') cap = this.rules.capitalCap; }
    const trade = this.rules.relations && p.tradeFriends ? 1 + this.rules.relTradeCap * p.tradeFriends : 1;
    const net = this.teamsOn && p.net ? 1 + this.rules.teamNetCap * p.net : 1;
    return maxTroops(p.tiles) * (1 + this.rules.cityCap * cities + cap) * trade * net;
  }

  capitalOn() { return !!(this.rules.buildings && this.rules.capital); }

  capitalOf(p) { for (const b of this.buildings) if (b.kind === 'capital' && b.owner === p.id) return b; return null; }

  // The tile itself if p owns it, else the nearest tile p owns (ring search, then a full scan).
  nearestOwned(p, tile) {
    if (this.owner[tile] === p.id) return tile;
    const w = this.w, x0 = tile % w, y0 = (tile - x0) / w;
    for (let r = 1; r <= 40; r++) {
      let best = -1, bd = Infinity;
      for (let y = Math.max(0, y0 - r); y <= Math.min(this.h - 1, y0 + r); y++) for (let x = Math.max(0, x0 - r); x <= Math.min(w - 1, x0 + r); x++) {
        const i = y * w + x, d = (x - x0) ** 2 + (y - y0) ** 2;
        if (this.owner[i] === p.id && d < bd && !this.buildingMap.has(i)) { bd = d; best = i; }
      }
      if (best >= 0) return best;
    }
    for (let i = 0; i < this.owner.length; i++) if (this.owner[i] === p.id && !this.buildingMap.has(i)) return i;
    return -1;
  }

  // Puts p's Capital on `tile` (finished at once, free, ignores spacing). One per player.
  foundCapital(p, tile) {
    if (tile < 0 || this.capitalOf(p) || this.buildingMap.has(tile)) return false;
    const x = tile % this.w, y = (tile - x) / this.w;
    const b = { id: this.nextBuildingId++, kind: 'capital', owner: p.id, tile, x, y, done: true, doneAt: this.time, until: null, ship: null };
    this.buildings.push(b);
    this.buildingMap.set(tile, b);
    return true;
  }

  // A lost Capital comes back capitalRefound s later: on a finished City if any (the City is converted),
  // else on the owned tile with the most owned tiles in a radius-4 box among ~200 evenly spaced owned tiles.
  refoundCapital(p) {
    if (this.capitalOf(p)) return;
    const city = this.buildings.find(b => b.kind === 'city' && b.done && b.owner === p.id);
    if (city) { this.removeBuilding(city); this.foundCapital(p, city.tile); return; }
    const own = [];
    for (let i = 0; i < this.owner.length; i++) if (this.owner[i] === p.id && !this.buildingMap.has(i)) own.push(i);
    if (!own.length) return;
    const step = Math.max(1, Math.ceil(own.length / 200)), w = this.w;
    let best = own[0], bs = -1;
    for (let k = 0; k < own.length; k += step) {
      const i = own[k], x0 = i % w, y0 = (i - x0) / w;
      let n = 0;
      for (let y = Math.max(0, y0 - 4); y <= Math.min(this.h - 1, y0 + 4); y++) for (let x = Math.max(0, x0 - 4); x <= Math.min(w - 1, x0 + 4); x++) if (this.owner[y * w + x] === p.id) n++;
      if (n > bs) { bs = n; best = i; }
    }
    this.foundCapital(p, best);
  }

  // Gold per second now: base + land + finished Cities and Mines.
  // Trade: other finished ports, anyone's, on the same sea as this one (at most portTradeMax).
  tradePartners(b) {
    const sea = this.seaOf(this.portHome(b.tile));
    let n = 0;
    for (const c of this.buildings) if (c !== b && c.kind === 'port' && c.done && this.seaOf(this.portHome(c.tile)) === sea && ++n >= this.rules.portTradeMax) break;
    return n;
  }

  goldRateOf(p) {
    let r = this.rules.goldBase + this.rules.goldPerTile * Math.pow(p.tiles, this.rules.goldExp);
    if (this.rules.relations && p.tradeGold) r += p.tradeGold;
    for (const b of this.buildings) if (b.done && b.owner === p.id) {
      if (b.kind === 'city') r += this.rules.cityGold; else if (b.kind === 'mine') r += this.rules.mineGold;
      else if (b.kind === 'port') r += this.rules.portGold + this.rules.portTrade * this.tradePartners(b);
      else if (b.kind === 'capital') r += this.rules.capitalGold;
    }
    if (this.teamsOn && p.net) r *= 1 + this.rules.teamNetGold * p.net;
    return r;
  }

  price(p, kind) {
    const R = this.rules, base = R['price' + kind[0].toUpperCase() + kind.slice(1)];
    if (kind === 'siege') return Math.round(base * Math.pow(R.siegeGrowth, p.built.siege || 0));
    let n = 0;
    // Only buildings p built itself and still holds raise the price; captured ones do not.
    for (const b of this.buildings) if (b.kind === kind && b.owner === p.id && b.by === p.id) n++;
    return Math.round(base * Math.pow(R.priceGrowth, n));
  }

  // Water body ids (sea or lake), found once.
  seaOf(i) {
    if (!this.seaId) {
      const id = this.seaId = new Int32Array(this.w * this.h).fill(-1);
      for (let s = 0; s < id.length; s++) {
        if (!this.isWater(s) || id[s] !== -1) continue;
        const n = this.seaSize.length, stack = [s]; let size = 0;
        id[s] = n;
        while (stack.length) { const t = stack.pop(); size++; for (const j of this.neighbors(t)) if (this.isWater(j) && id[j] === -1) { id[j] = n; stack.push(j); } }
        this.seaSize.push(size);
      }
    }
    return this.seaId[i];
  }

  // A water tile boats can sail from: part of a body of at least seaMin tiles.
  isSea(i) { const k = this.seaOf(i); return k >= 0 && this.seaSize[k] >= this.rules.seaMin; }

  // The sea tile a Port's ship calls home: the first sea tile next to the port.
  portHome(tile) { for (const j of this.neighbors(tile)) if (this.isSea(j)) return j; return -1; }

  // Null when p may build `kind` on `tile`, else a short reason for the UI.
  canBuild(p, kind, tile) {
    const R = this.rules, w = this.w;
    if (!R.buildings) return 'Buildings are off';
    if (this.phase === 'start') return 'Wait for the start to end';
    if (kind === 'capital') return 'The Capital is placed for you';
    if (!p.alive || !p.spawned || this.owner[tile] !== p.id) return 'Not your land';
    if (this.buildingMap.has(tile)) return 'Something is already built here';
    const x = tile % w, y = (tile - x) / w;
    if (kind === 'mine' && !this.oreSet.has(tile)) return 'Mines go on ore';
    if (kind === 'port' && this.portHome(tile) < 0) return 'Ports go on the coast';
    if (kind === 'siege') {
      const r = R.siegeNear; let near = false;
      for (let yy = Math.max(0, y - r); yy <= Math.min(this.h - 1, y + r) && !near; yy++) {
        for (let xx = Math.max(0, x - r); xx <= Math.min(w - 1, x + r); xx++) {
          const o = this.owner[yy * w + xx];
          if (o !== NEUTRAL && !this.ally(o, p.id) && (xx - x) ** 2 + (yy - y) ** 2 <= r * r) { near = true; break; }
        }
      }
      if (!near) return 'Siege camps go near an enemy border';
    }
    const gap = R['gap' + kind[0].toUpperCase() + kind.slice(1)];
    if (gap > 0) for (const b of this.buildings) if (b.kind === kind && (b.x - x) ** 2 + (b.y - y) ** 2 < gap * gap) return 'Too close to another ' + kind;
    // Any two buildings keep gapAny apart, so their markers do not merge at normal zoom.
    const ga = R.gapAny || 0;
    if (ga > 0) for (const b of this.buildings) if ((b.x - x) ** 2 + (b.y - y) ** 2 < ga * ga) return 'Too close to another building';
    if (p.gold < this.price(p, kind)) return 'Not enough gold';
    return null;
  }

  // Pays and starts a building; it works once `buildTime` is up. Returns false when canBuild says no.
  build(p, kind, tile) {
    if (this.canBuild(p, kind, tile)) return false;
    p.gold -= this.price(p, kind);
    p.built[kind] = (p.built[kind] || 0) + 1;
    const x = tile % this.w, y = (tile - x) / this.w;
    // Land taken in the last freshTime seconds can be built on, but the build takes freshBuild times longer.
    const slow = this.time - this.takenAt[tile] < this.rules.freshTime ? this.rules.freshBuild : 1, doneAt = this.time + this.rules.buildTime * slow;
    const b = { id: this.nextBuildingId++, kind, owner: p.id, by: p.id, tile, x, y, done: false, doneAt,
      until: kind === 'siege' ? doneAt + this.rules.siegeTime : null, ship: null };
    this.buildings.push(b);
    this.buildingMap.set(tile, b);
    return true;
  }

  removeBuilding(b) {
    this.buildings = this.buildings.filter(c => c !== b);
    this.buildingMap.delete(b.tile);
  }

  // Called by setOwner after the tile changed hands.
  captureBuilding(i, pid) {
    const b = this.buildingMap.get(i);
    if (!b || b.owner === pid) return;
    if (b.kind === 'capital') { this.capitalTaken(b, pid); return; }
    if (pid === NEUTRAL || !b.done || b.kind === 'fort' || b.kind === 'siege') { this.removeBuilding(b); return; }
    b.owner = pid;
    if (b.ship) b.ship.target = null;
  }

  // The Capital changed hands: it is gone. The old owner (if still alive) loses capitalLoss of their troops
  // and capitalSteal of their gold goes to the taker; Diplomacy: a double relHit with a double ripple.
  capitalTaken(b, pid) {
    const R = this.rules, old = this.players[b.owner];
    this.removeBuilding(b);
    if (!old.alive) return;
    old.capitalLostAt = this.time;
    if (pid === NEUTRAL) return;
    old.troops *= 1 - R.capitalLoss;
    const loot = old.gold * R.capitalSteal;
    old.gold -= loot; this.players[pid].gold += loot;
    this.capitalsTaken = (this.capitalsTaken || 0) + 1;
    if (R.relations) this.hitStanding(pid, old.id, 2);
  }

  // The Siege camp of `attacker` that is active and covers tile i, if any (enemy tiles only).
  sieged(i, attacker) {
    if (this.owner[i] === attacker) return false;
    const R = this.rules, x = i % this.w, y = (i - x) / this.w;
    for (const b of this.buildings) {
      if (b.kind === 'siege' && b.done && b.owner === attacker && (b.x - x) ** 2 + (b.y - y) ** 2 <= R.siegeRadius ** 2) return true;
    }
    return false;
  }

  // Multiplier on the cost of the defender's tile i from its strongest finished Fort or Capital near enough (fortsOnly: Forts alone).
  fortFactor(i, target, attacker, fortsOnly = false) {
    const R = this.rules, x = i % this.w, y = (i - x) / this.w;
    let best = 0, sieges = null;
    for (const b of this.buildings) {
      if ((b.kind !== 'fort' && (fortsOnly || b.kind !== 'capital')) || !b.done || b.owner !== target) continue;
      const cap = b.kind === 'capital', r = cap ? R.capitalGuard : R.fortRadius;
      if ((b.x - x) ** 2 + (b.y - y) ** 2 > r * r) continue;
      const boost = cap ? R.capitalBoost : R.fortBoost;
      if (boost <= best) continue;
      if (!sieges) sieges = this.buildings.filter(c => c.kind === 'siege' && c.done && c.owner === attacker);
      const lim = (R.siegeRadius + R.siegeFort) ** 2;
      if (sieges.some(c => (c.x - b.x) ** 2 + (c.y - b.y) ** 2 <= lim)) continue;
      best = boost;
    }
    return 1 + best;
  }

  // Finishes buildings, ends Siege camps, pays gold.
  stepBuildings() {
    let expired = false;
    for (const b of this.buildings) {
      if (!b.done && this.time >= b.doneAt - 1e-9) {
        b.done = true;
        if (b.kind === 'port' && !b.ship) { const h = this.portHome(b.tile); b.ship = { tile: h, x: h % this.w, y: Math.floor(h / this.w), target: null, hp: this.rules.shipHp, downUntil: null }; }
      }
      if (b.kind === 'siege' && b.done && this.time >= b.until) expired = true;
    }
    if (expired) for (const b of this.buildings.slice()) if (b.kind === 'siege' && b.done && this.time >= b.until) this.removeBuilding(b);
    for (const p of this.players) {
      if (!p.alive || !p.spawned) continue;
      if (p.capitalLostAt !== undefined && this.time - p.capitalLostAt >= this.rules.capitalRefound - 1e-9) { p.capitalLostAt = undefined; if (this.capitalOn()) this.refoundCapital(p); }
      p.goldRate = this.goldRateOf(p);
      p.gold += p.goldRate * TICK;
    }
    if (this.splashes.length) this.splashes = this.splashes.filter(s => s.until > this.time);
  }

  // Port ships: hunt the nearest hostile boat in range of their port and wear it down, then go home. With portGuard
  // they also hunt and fight hostile ships near their Port; a sunk ship is back at its Port after shipRespawn.
  stepShips() {
    const R = this.rules, w = this.w, guard = R.portGuard, afloat = [];
    for (const b of this.buildings) {
      const s = b.ship;
      if (b.kind !== 'port' || !b.done || !s) continue;
      if (s.downUntil !== undefined && s.downUntil !== null) {
        if (this.time < s.downUntil - 1e-9) continue;
        const h = this.portHome(b.tile);
        s.downUntil = null; s.hp = R.shipHp; s.target = null; s.foe = null;
        if (h >= 0) { s.tile = h; s.x = h % w; s.y = Math.floor(h / w); }
      }
      afloat.push(b);
    }
    for (const b of afloat) {
      const s = b.ship;
      s.foe = null;
      // Target: first (portGuard) the nearest afloat hostile ship within portRange of the port, else the nearest hostile boat.
      let foe = null, fd = Infinity;
      if (guard) for (const c of afloat) {
        if (c === b || !this.hostile(b.owner, c.owner)) continue;
        if ((c.ship.x - b.x) ** 2 + (c.ship.y - b.y) ** 2 > R.portRange ** 2) continue;
        const d = (c.ship.x - s.x) ** 2 + (c.ship.y - s.y) ** 2;
        if (d < fd) { fd = d; foe = c; }
      }
      let tgt = null, bd = Infinity, tx = 0, ty = 0;
      if (foe) { s.foe = foe.ship; tx = Math.round(foe.ship.x); ty = Math.round(foe.ship.y); bd = fd; }
      else for (const boat of this.boats) {
        if (!this.hostile(b.owner, boat.owner)) continue;
        const bt = boat.path[Math.min(boat.path.length - 1, Math.floor(boat.pos))];
        const bx = bt % w, by = (bt - bx) / w;
        if ((bx - b.x) ** 2 + (by - b.y) ** 2 > R.portRange ** 2) continue;
        const d = (bx - s.x) ** 2 + (by - s.y) ** 2;
        if (d < bd) { bd = d; tgt = boat; tx = bx; ty = by; }
      }
      s.target = tgt;
      const home = this.portHome(b.tile);
      let goal, reach;
      if (foe) { goal = ty * w + tx; reach = R.shipFight; }
      else if (tgt) {
        // Lead the boat: head for the tile on its route where it will be by the time the ship gets there.
        const lead = R.shipSpeed > 0 ? Math.sqrt(bd) / R.shipSpeed * R.boatSpeed : 0;
        goal = tgt.path[Math.min(tgt.path.length - 1, Math.floor(tgt.pos + lead))]; reach = R.shipReach;
      } else { goal = home; reach = 0; }
      if (goal < 0) continue;
      const gx = goal % w, gy = (goal - gx) / w;
      if (tgt && bd <= reach * reach) {
        tgt.troops -= R.portDps * this.capOf(this.players[b.owner]) * TICK;
        if (tgt.troops <= 0) {
          this.boats = this.boats.filter(c => c !== tgt);
          this.splashes.push({ x: tx, y: ty, until: this.time + 1 });
          s.target = null;
        }
        continue;
      }
      if (s.x === gx && s.y === gy) {
        if (guard && !foe && !tgt && s.hp < R.shipHp) s.hp = Math.min(R.shipHp, s.hp + R.shipHeal * TICK);
        continue;
      }
      if (foe && bd <= reach * reach) continue;
      this.moveShip(s, goal, reach);
    }
    if (!guard) return;
    // Ship fights: both sides' damage from this tick is applied together, then the ships at 0 sink.
    const dmg = new Map();
    for (let i = 0; i < afloat.length; i++) for (let j = i + 1; j < afloat.length; j++) {
      const a = afloat[i], c = afloat[j], sa = a.ship, sc = c.ship;
      if (!this.hostile(a.owner, c.owner)) continue;
      if ((sa.x - sc.x) ** 2 + (sa.y - sc.y) ** 2 > R.shipFight ** 2) continue;
      const ma = (sa.x - a.x) ** 2 + (sa.y - a.y) ** 2 <= R.portRange ** 2 ? R.shipHome : 1;
      const mc = (sc.x - c.x) ** 2 + (sc.y - c.y) ** 2 <= R.portRange ** 2 ? R.shipHome : 1;
      dmg.set(sc, (dmg.get(sc) || 0) + R.shipDps * TICK * ma);
      dmg.set(sa, (dmg.get(sa) || 0) + R.shipDps * TICK * mc);
    }
    for (const b of afloat) {
      const s = b.ship, d = dmg.get(s);
      if (!d) continue;
      s.hp -= d;
      if (s.hp <= 0) {
        s.hp = 0; s.downUntil = this.time + R.shipRespawn; s.target = null; s.foe = null;
        this.splashes.push({ x: Math.round(s.x), y: Math.round(s.y), until: this.time + 1 });
      }
    }
  }

  // Moves a ship shipSpeed * TICK tiles along the shortest sea route (breadth first) towards `goal`,
  // stopping within `reach` tiles of it.
  moveShip(s, goal, reach) {
    const w = this.w, prev = this.bfsPrev, mark = this.bfsMark, stamp = ++this.bfsStamp;
    const gx = goal % w, gy = (goal - gx) / w, r2 = reach * reach;
    const start = Math.round(s.y) * w + Math.round(s.x);
    const queue = [start]; mark[start] = stamp; prev[start] = -1;
    let found = -1;
    for (let qi = 0; qi < queue.length; qi++) {
      const t = queue[qi], x = t % w, y = (t - x) / w;
      if ((x - gx) ** 2 + (y - gy) ** 2 <= r2) { found = t; break; }
      for (const j of this.seaSteps(t)) if (mark[j] !== stamp) { mark[j] = stamp; prev[j] = t; queue.push(j); }
    }
    if (found < 0) return;
    const path = [];
    for (let t = found; t !== -1; t = prev[t]) path.push(t);
    path.reverse();
    let budget = this.rules.shipSpeed * TICK, k = 1;
    while (budget > 0 && k < path.length) {
      const nx = path[k] % w, ny = Math.floor(path[k] / w), dx = nx - s.x, dy = ny - s.y, d = Math.sqrt(dx * dx + dy * dy);
      if (d <= budget) { s.x = nx; s.y = ny; budget -= d; k++; }
      else { s.x += dx / d * budget; s.y += dy / d * budget; budget = 0; }
    }
    s.tile = Math.round(s.y) * w + Math.round(s.x);
  }

  // One history sample (no random numbers, so it cannot change a match). Past 600 samples every other one is dropped.
  record() {
    const h = this.history;
    h.t.push(this.time);
    h.tiles.push(this.players.map(p => p.tiles));
    h.troops.push(this.players.map(p => Math.round(p.troops)));
    if (this.teamsOn) {
      const tt = new Array(this.teamCount).fill(0);
      for (const p of this.players) if (p.alive && p.spawned) tt[p.team] += p.tiles;
      (h.teamTiles = h.teamTiles || []).push(tt);
    }
    if (h.t.length > 600) {
      for (const k of this.teamsOn ? ['t', 'tiles', 'troops', 'teamTiles'] : ['t', 'tiles', 'troops']) h[k] = h[k].filter((_, i) => i % 2 === 0);
      this.sampleEvery *= 2;
    }
  }

  // The winning player, or null while the match is on.
  winner() {
    if (this.phase === 'start') return null;
    const alive = this.players.filter(p => p.alive && p.spawned);
    if (!alive.length) return null;
    const top = alive.reduce((a, b) => (b.tiles > a.tiles ? b : a));
    if (alive.length === 1) return top;
    // After "keep playing" (freeplay) the clock and the 80% rule no longer end the match.
    if (!this.freeplay && (top.tiles >= this.landTiles * this.rules.winShare || this.time >= this.rules.matchTime)) return top;
    return null;
  }

  // Team games: tiles held by the living members of team t.
  teamLand(t) {
    let n = 0;
    for (const p of this.players) if (p.team === t && p.alive && p.spawned) n += p.tiles;
    return n;
  }

  // The winning team number, or null while the match is on (and always null in free-for-all).
  // Same ends as winner(): a team at winShare of the land, the last team standing, or at the clock the
  // most land (ties: more combined troops, then the lower team number). After "keep playing" only the last team ends it.
  teamWinner() {
    if (!this.teamsOn || this.phase === 'start') return null;
    const land = new Array(this.teamCount).fill(0), troops = new Array(this.teamCount).fill(0), live = [];
    for (const p of this.players) {
      if (!p.alive || !p.spawned) continue;
      land[p.team] += p.tiles; troops[p.team] += p.troops;
      if (!live.includes(p.team)) live.push(p.team);
    }
    if (!live.length) return null;
    if (live.length === 1) return live[0];
    if (this.freeplay) return null;
    let top = live[0];
    for (const t of live) if (land[t] > land[top] || (land[t] === land[top] && (troops[t] > troops[top] || (troops[t] === troops[top] && t < top)))) top = t;
    if (land[top] >= this.landTiles * this.rules.winShare || this.time >= this.rules.matchTime) return top;
    return null;
  }

  // 'win', 'lose' or null.
  outcome() {
    const h = this.human;
    if (!h.spawned) return null;
    if (this.teamsOn) { const t = this.teamWinner(); return t === null ? null : t === h.team ? 'win' : 'lose'; }
    if (!h.alive) return 'lose';
    const w = this.winner();
    return w ? (w === h ? 'win' : 'lose') : null;
  }
}
