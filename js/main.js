// Page wiring: menus, input, HUD, the main loop.

const MAP_W = 220, MAP_H = 140;
const SHARES = [0.1, 0.2, 0.4, 0.6, 0.8];
const LEVELS = [
  ['easy', 'Easy', 'makes mistakes'],
  ['medium', 'Medium', 'gets greedy'],
  ['hard', 'Hard', 'patient'],
  ['expert', 'Expert', 'plays its best'],
];
const MAX_BOTS = MAX_PLAYERS - 1;
const defaultBots = map => playersForLand(mapLand(map)) - 1; // the map's size sets the default number of rivals
const MIX = [4, 3, 2, 1]; // default mix: each bot is Easy, Medium, Hard or Expert with these odds

const canvas = document.getElementById('map');
const el = id => document.getElementById(id);
// Opponents: mode 'mix' draws `count` bots by MIX, 'one' makes `count` bots of level `one`,
// 'custom' uses the per-level counts.
// 'ffa' remembers which of those three to go back to from Teams.
// Mode 'teams' makes size v size: you and size-1 bot teammates against size bots, all of level tlevel ('mix' or a level key).
const setup = { mode: 'mix', ffa: 'mix', count: defaultBots('generated'), one: 'medium', diplomacy: true, easy: 3, medium: 3, hard: 2, expert: 2, map: 'generated', size: 3, tlevel: 'mix' };
const TEAM_SIZES = [2, 3, 4, 5];
// TEAM_NAMES and TEAM_COLORS are in render.js
const teamsMode = () => setup.mode === 'teams';
const badgeHtml = t => `<span class="tb" style="background:${TEAM_COLORS[t]}"></span>`;
// Lifetime stats, the menu settings and sound on or off live in the browser's localStorage under one key. Every access is guarded: when
// storage is missing or throws (private window, some file:// setups) the game works the same, just without saving.
const store = {
  key: 'outgrow.v1',
  get() { try { const o = JSON.parse(localStorage.getItem(this.key) || '{}'); return o && typeof o === 'object' ? o : {}; } catch (e) { return null; } },
  set(obj) { try { localStorage.setItem(this.key, JSON.stringify(obj)); return true; } catch (e) { return false; } },
};
// The menu settings are kept between visits. Anything missing or out of range falls back to the default.
function loadSetup() {
  const s = (store.get() || {}).setup;
  if (!s || typeof s !== 'object') return;
  const oneOf = (k, list) => { if (list.includes(s[k])) setup[k] = s[k]; };
  const levels = LEVELS.map(l => l[0]), whole = (v, min) => Number.isInteger(v) && v >= min && v <= MAX_BOTS;
  oneOf('mode', ['mix', 'one', 'custom', 'teams']); oneOf('ffa', ['mix', 'one', 'custom']);
  oneOf('one', levels); oneOf('tlevel', ['mix', ...levels]);
  oneOf('size', TEAM_SIZES); oneOf('diplomacy', [true, false]);
  if (MAP_INFO.some(m => m.id === s.map)) { setup.map = s.map; setup.count = defaultBots(s.map); }
  if (whole(s.count, 1)) setup.count = s.count;
  const total = levels.reduce((a, k) => a + (whole(s[k], 0) ? s[k] : NaN), 0);
  if (total >= 1 && total <= MAX_BOTS) for (const k of levels) setup[k] = s[k];
}
// After every change the player makes in the menu.
function setupChanged() {
  const o = store.get();
  if (o) { o.setup = setup; store.set(o); }
  renderSetup();
}
let tutorial = null; // while the tutorial runs: { step, t, size, rivalTiles }
let game, renderer, mode = 'menu', share = 0.4, speed = 1, paused = false, acc = 0, last = 0;
let armed = null; // the building kind picked in the build bar, waiting for a map click
// Touch: ghost is the tile of the placement ghost (-1: none yet; touch placing takes a tap, then Place);
// touchTip is the tile a long press (or a leaderboard row tap) is showing a tip for, until the next touch.
let ghost = -1, touchTip = null, lastTouch = -1e9, bannerMsg = '';
const recentTouch = () => performance.now() - lastTouch < 900; // browsers send emulated mouse events after a touch
let msgTimer = 0, ended = false, watching = false, howFrom = 'menu';
let outShown = false, outCard = false, teamRecorded = false, teamOver = false; // team games: the "You're out" card has been shown / the result was recorded
let sendsSeen = new Set(); // team sends to the human still in flight, to announce their arrival
let warned = new Map(); // attacks and boats on the human already announced -> seconds their warning still shows
let alarmFor = null; // the newest of them, named in the red banner while its warning shows
const ALARM_TIME = 4;
let goalSaid = new Set(); // players or teams already announced as near the win, and 'time' for the last minute
let lastPhase = null; // the phase seen last frame, to catch the start window ending

// The default mix is drawn from the match seed, so ?seed= replays the same opponents.
function lineupFromSetup(rand, count = setup.count) {
  if (teamsMode()) {
    const n = setup.size, draw = () => {
      let r = rand() * MIX.reduce((a, b) => a + b), k = 0;
      while (r >= MIX[k]) r -= MIX[k++];
      return LEVELS[k][0];
    };
    let enemies, mates;
    if (setup.tlevel === 'mix') {
      enemies = Array.from({ length: n }, draw);
      mates = enemies.slice();
      mates.splice(Math.floor(rand() * n), 1);
    } else {
      enemies = Array(n).fill(setup.tlevel);
      mates = Array(n - 1).fill(setup.tlevel);
    }
    return { lineup: [...mates, ...enemies], teams: [0, ...Array(n - 1).fill(0), ...Array(n).fill(1)] };
  }
  if (setup.mode === 'one') return Array(count).fill(setup.one);
  if (setup.mode === 'custom') return LEVELS.flatMap(([key]) => Array(setup[key]).fill(key));
  const total = MIX.reduce((a, b) => a + b);
  const picks = Array.from({ length: count }, () => {
    let r = rand() * total, k = 0;
    while (r >= MIX[k]) r -= MIX[k++];
    return k;
  });
  return picks.sort((a, b) => a - b).map(k => LEVELS[k][0]);
}

const botCount = () => (teamsMode() ? 2 * setup.size - 1 : setup.mode === 'custom' ? LEVELS.reduce((s, [k]) => s + setup[k], 0) : setup.count);

// A match map can be fixed with ?seed=123 in the address, which helps to replay or test a map.
// lineup: bot types, or a function that draws them from a random source seeded by the match.
function load(lineup, human) {
  const fixed = human && new URLSearchParams(location.search).get('seed');
  const seed = fixed ? +fixed : Math.floor(Math.random() * 1e9);
  // Random picks a real map from its own stream of the match seed, so ?seed= replays the same map
  // (a separate stream keeps the bot lineup the same as it would be without the pick).
  let id = setup.map, bots = setup.count;
  if (id === 'random') {
    const ids = realMapIds();
    id = ids[Math.floor(mulberry32(seed ^ 0x51ed270b)() * ids.length)];
    // The map's own default size, unless the player has set a count of their own.
    if (setup.count === defaultBots('random')) bots = defaultBots(id);
  }
  const map = id === 'generated' ? generateMap(MAP_W, MAP_H, seed) : loadWorldMap(id);
  let teams = null;
  if (typeof lineup === 'function') {
    lineup = lineup(mulberry32(seed ^ 0x2545f491), bots);
    if (!Array.isArray(lineup)) ({ lineup, teams } = lineup); // team mode: { lineup, teams }
  }
  game = new Game(map, seed, lineup, human ? (teams ? { relations: false, teams } : { relations: setup.diplomacy }) : {});
  game.mapName = id === 'generated' ? 'Generated' : MAP_INFO.find(m => m.id === id).name;
  game.mapId = id; game.seed = seed;
  if (!human) game.human.alive = false;
  game.human.peak = 0;
  showGame();
  if (setup.map === 'random' && human) showMsg(`Random map: ${MAP_INFO.find(m => m.id === id).name}`, 4);
}

// Points the page at the match in `game`, with nothing left over from the one before.
function showGame() {
  renderer = new Renderer(canvas, game);
  measureFree();
  renderer.resize();
  lastPhase = game.phase;
  ended = false; watching = false; paused = false; acc = 0; clearAlarm(); goalSaid = new Set();
  outShown = false; outCard = false; sendsSeen = new Set(); teamRecorded = false; teamOver = false;
  document.body.classList.toggle('teams', game.teamsOn);
  el('board').classList.remove('show'); el('relBtn').classList.remove('on');
  setArmed(null); pactAsk = -1;
  showMsg('', 0);
}

// ---- an unfinished match, kept until it ends or another one replaces it (save.js) ----

const SAVE_EVERY = 15; // seconds between saves while playing; leaving the page or the match saves too
let saveIn = SAVE_EVERY;
function saveMatch() {
  saveIn = SAVE_EVERY;
  if (mode !== 'game' || tutorial || (ended && !outCard) || game.phase !== 'play' || game.freeplay) return;
  matchSave.write(game, { speed, share, goalSaid, outShown, teamRecorded, cam: renderer.cam, touched: renderer.touched });
}

function showContinue() {
  const s = matchSave.read();
  el('continue').hidden = !s;
  el('play').className = s ? '' : 'primary';
  el('play').textContent = s ? 'New match' : 'Play';
  if (s) el('continue').innerHTML = `Continue<small>${esc(s.name)}, ${mmss(Math.max(0, ECON.matchTime - s.time))} left</small>`;
}

function continueMatch() {
  let s;
  try { s = unpackGame(matchSave.read()); } catch (e) { matchSave.clear(); showContinue(); return; }
  const p = s.page;
  leaveTutorial();
  mode = 'game';
  document.body.classList.remove('in-menu');
  showScreen(null);
  game = s.game;
  showGame();
  goalSaid = p.goalSaid; outShown = p.outShown; teamRecorded = p.teamRecorded;
  Object.assign(renderer.cam, p.cam); renderer.touched = p.touched;
  setSpeed(p.speed); setShare(p.share);
}

// The menu sits over a bot-only match running in the background.
function toMenu() {
  saveMatch();
  leaveTutorial();
  mode = 'menu';
  showContinue();
  document.body.classList.add('in-menu');
  showScreen('menu');
  load(['easy', 'medium', 'medium', 'hard', 'hard', 'expert', 'expert'], false);
}

function startMatch() {
  leaveTutorial();
  mode = 'game';
  document.body.classList.remove('in-menu');
  showScreen(null);
  load(lineupFromSetup, true);
  setSpeed(1);
}

// ---- tutorial: a short guided match on a tiny map, never recorded in the stats ----

const COACH = [
  'Click open land to place your start.',
  'Click open land beside you to grow. The buttons at the bottom set how many troops go.',
  'Troops grow toward a cap set by your land. Watch the Troops bar.',
  'Blue is a rival. Grow until you touch it, then click its land to attack.',
  'Gold arrows show your attack. Red arrows mean someone is attacking you.',
  'You earn gold from your land. Pick City in the build bar, then click your land.',
  'Now finish Blue: keep attacking until it has no land left.',
];

function leaveTutorial() {
  tutorial = null;
  document.body.classList.remove('tutorial');
  el('coach').hidden = true;
  document.querySelectorAll('.focus').forEach(n => n.classList.remove('focus'));
}

function startTutorial() {
  mode = 'game';
  document.body.classList.remove('in-menu');
  document.body.classList.add('tutorial');
  showScreen(null);
  game = makeTutorialGame();
  game.human.peak = 0;
  renderer = new Renderer(canvas, game);
  measureFree();
  renderer.resize();
  lastPhase = game.phase;
  ended = false; watching = false; paused = false; acc = 0; clearAlarm();
  setArmed(null);
  showMsg('', 0);
  setSpeed(1);
  tutorial = { step: 0, t: 0, size: 0, rivalTiles: game.players[1].tiles };
  showCoach();
}

function showCoach() {
  const text = COACH[tutorial.step];
  el('coachText').textContent = document.body.classList.contains('touch') ? text.replace(/click/g, 'tap').replace(/Click/g, 'Tap') : text;
  el('coach').hidden = false;
  const troops = [el('troops').parentElement, el('fill').parentElement];
  troops.forEach(n => n.classList.toggle('focus', tutorial.step === 2));
  el('shares').classList.toggle('focus', tutorial.step === 1);
  document.querySelector('#build [data-kind=city]').classList.toggle('focus', tutorial.step === 5);
  // Folded build bar (narrow landscape): open it while the tutorial points at a build button.
  if (tutorial.step === 5 && document.body.classList.contains('fold')) {
    el('build').classList.add('open'); el('buildToggle').classList.add('on');
    el('hud').classList.remove('open'); el('board').classList.remove('show'); el('relBtn').classList.remove('on');
  }
}

function markTutorialDone() {
  const o = store.get();
  if (o) { o.tutorialDone = true; store.set(o); }
}

function skipTutorial() {
  markTutorialDone();
  toMenu();
}

// The rival is out: the match is over, said on the same card a real match ends with.
function showTutorialEnd() {
  sound.play('win');
  endLayout(false);
  const built = game.buildings.some(b => b.owner === game.human.id);
  // `tutorial` stays set until the card is left, so the normal end screen and the stats stay out of it.
  el('coach').hidden = true;
  document.querySelectorAll('.focus').forEach(x => x.classList.remove('focus'));
  markTutorialDone();
  ended = true;
  setArmed(null);
  el('result').textContent = 'Victory';
  el('endNote').innerHTML = '<b>Tutorial complete</b>Blue is out, so the match is over. Real matches also end when someone holds 80% of the land, or after 15 minutes: most land wins.' +
    (built ? '' : ' Your land earns gold too, so spend it on buildings.');
  el('endNote').hidden = false;
  el('stats').innerHTML = ''; el('graph').hidden = true; el('takenBox').hidden = true;
  el('watch').hidden = true;
  el('again').hidden = false; el('again').textContent = 'Play a match';
  showScreen('overlay');
}

// Each step moves on when its condition holds; the timed steps count real seconds.
function tutorialTick(dt) {
  const T = tutorial, me = game.human, rival = game.players[1];
  rival.troops = Math.min(rival.troops, tutorialRivalMax(game)); // stays weaker than you
  if (rival.spawned && !rival.alive) { showTutorialEnd(); return; }
  T.t += dt;
  if (T.step >= 1 && T.step <= 3) { tutorialRivalGrow(game); T.rivalTiles = Math.max(T.rivalTiles, rival.tiles); }
  let done = false;
  if (T.step === 0) {
    done = me.spawned;
    if (done) {
      game.phase = 'play'; game.time = 0; T.size = me.tiles; // no countdown: straight to play
      // Move the rival to about 10 tiles from the player's start, leaning toward the middle, so
      // step 4 does not wait on a long walk across the island. Hills and mountains on the way are dear, so avoid them.
      let best = null, bestD = Infinity;
      for (let y = 0; y < game.h; y++) for (let x = 0; x < game.w; x++) {
        const d = Math.hypot(x - me.spawnX, y - me.spawnY);
        if (d < 9 || d > 12 || !game.canSpawn(rival, x, y, 6)) continue;
        let rough = 0;
        for (let k = 1; k <= 10; k++) {
          const m = TERRAIN[game.map.terrain[Math.round(me.spawnY + (y - me.spawnY) * k / 10) * game.w + Math.round(me.spawnX + (x - me.spawnX) * k / 10)]].mult;
          rough += m === Infinity ? 5 : m - 1;
        }
        const score = rough * 4 + Math.abs(d - 10) * 4 + Math.hypot(x - game.w / 2, y - game.h / 2) * 0.2;
        if (score < bestD) { bestD = score; best = [x, y]; }
      }
      if (best && game.spawn(rival, best[0], best[1], 6)) { rival.troops = tutorialRivalMax(game); T.rivalTiles = rival.tiles; }
    }
  } else if (T.step === 1) done = me.tiles >= T.size * 3;
  else if (T.step === 2) done = T.t >= 5;
  else if (T.step === 3) done = game.attacks.some(a => a.attacker === me.id && a.target === rival.id) || rival.tiles < T.rivalTiles;
  else if (T.step === 4) done = T.t >= 5;
  else if (T.step === 5) {
    const price = game.price(me, 'city');
    if (me.gold < price) me.gold = price; // the tutorial pays for the City
    done = game.buildings.some(b => b.owner === me.id && b.kind === 'city');
  }
  if (done && T.step < COACH.length - 1) { T.step++; T.t = 0; showCoach(); }
}

function showScreen(id) {
  for (const s of ['menu', 'picker', 'how', 'statsScreen', 'pause', 'overlay']) el(s).hidden = s !== id;
}

function showMsg(text, seconds) {
  el('msg').textContent = text;
  el('msg').hidden = !text;
  msgTimer = seconds;
}

// Send buttons: the share and the troops it would send right now.
el('shares').innerHTML = SHARES.map(s => `<button data-share="${s}">${s * 100}%<b></b></button>`).join('');

function setShare(s) {
  share = s;
  document.querySelectorAll('#shares button').forEach(b => b.classList.toggle('on', +b.dataset.share === s));
}

const SPEEDS = [1, 2, 4, 8, 16];
function setSpeed(s) {
  speed = s;
  document.querySelectorAll('#speeds button').forEach(b => b.classList.toggle('on', +b.dataset.speed === s));
  el('speedBtn').textContent = `${s}x`;
}

function setPaused(on) {
  if (mode !== 'game' || ended) return;
  paused = on;
  showScreen(on ? 'pause' : null);
}

const counter = (key, value, min, max) =>
  `<button data-key="${key}" data-d="-1" ${value <= min ? 'disabled' : ''}>&minus;</button>` +
  `<span class="count">${value}</span>` +
  `<button data-key="${key}" data-d="1" ${value >= max ? 'disabled' : ''}>+</button>`;

// ---- map picker ----

const THUMB_SEED = 1234; // fixed seed for the generated map's thumbnail, so it looks the same every time
const THUMB_W = 96, THUMB_H = 56;
const thumbCache = {};   // map id -> ImageData of its terrain colours at THUMB_W x THUMB_H
let pickerRegion = 'All';

// Where a thumbnail's map data comes from. Today every real map is already loaded (worldmaps.js);
// when maps are loaded on demand from separate files, only this function has to change.
function thumbMapData(id) {
  return id === 'generated' ? generateMap(MAP_W, MAP_H, THUMB_SEED) : loadWorldMap(id);
}

// Paints a map's terrain colours scaled to fit the canvas (keeping its shape), water around it.
function drawThumb(canvas, id) {
  canvas.width = THUMB_W; canvas.height = THUMB_H;
  const g = canvas.getContext('2d');
  if (id === 'random') { // not a map: a question mark on open water
    const [r, gr, b] = TERRAIN[WATER].color;
    g.fillStyle = `rgb(${r},${gr},${b})`; g.fillRect(0, 0, THUMB_W, THUMB_H);
    g.fillStyle = 'rgba(255,255,255,0.85)'; g.font = 'bold 40px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('?', THUMB_W / 2, THUMB_H / 2 + 2);
    return;
  }
  if (!thumbCache[id]) {
    const map = thumbMapData(id), img = g.createImageData(THUMB_W, THUMB_H);
    const s = Math.min(THUMB_W / map.w, THUMB_H / map.h);
    const dw = Math.round(map.w * s), dh = Math.round(map.h * s), ox = (THUMB_W - dw) >> 1, oy = (THUMB_H - dh) >> 1;
    for (let y = 0; y < THUMB_H; y++) for (let x = 0; x < THUMB_W; x++) {
      const inside = x >= ox && x < ox + dw && y >= oy && y < oy + dh;
      const mx = Math.min(map.w - 1, Math.floor((x - ox) / s)), my = Math.min(map.h - 1, Math.floor((y - oy) / s));
      const c = TERRAIN[inside ? map.terrain[my * map.w + mx] : WATER].color, k = (y * THUMB_W + x) * 4;
      img.data[k] = c[0]; img.data[k + 1] = c[1]; img.data[k + 2] = c[2]; img.data[k + 3] = 255;
    }
    thumbCache[id] = img;
  }
  g.putImageData(thumbCache[id], 0, 0);
}

const mapBadge = id => id === 'random' ? 'a real map, picked at Play' : `${sizeClass(mapLand(id))} \u00b7 ${playersForLand(mapLand(id))} players`;

function renderPicker() {
  const regions = ['All', ...MAP_REGIONS.filter(r => MAP_INFO.some(m => m.regions.includes(r)))];
  if (!regions.includes(pickerRegion)) pickerRegion = 'All';
  el('regions').innerHTML = regions.map(r => `<button data-region="${r}" class="${r === pickerRegion ? 'on' : ''}">${r}</button>`).join('');
  const q = el('mapSearch').value.trim().toLowerCase();
  const shown = MAP_INFO.filter(m => (pickerRegion === 'All' || m.regions.includes(pickerRegion)) && m.name.toLowerCase().includes(q));
  el('mapGrid').innerHTML = shown.length
    ? shown.map(m => `<button class="mapTile${m.id === setup.map ? ' on' : ''}" data-map="${m.id}"${m.note ? ` title="${m.note}"` : ''}><canvas></canvas><span class="tname">${m.name}</span><span class="tbadge">${mapBadge(m.id)}</span></button>`).join('')
    : '<p class="none">No maps match</p>';
  el('mapGrid').querySelectorAll('.mapTile').forEach(b => drawThumb(b.querySelector('canvas'), b.dataset.map));
}

function openPicker() {
  el('mapSearch').value = '';
  pickerRegion = 'All';
  renderPicker();
  showScreen('picker');
  el('mapGrid').scrollTop = 0;
}

function renderSetup() {
  const total = botCount();
  const tm = teamsMode();
  document.querySelectorAll('#oppMode button').forEach(b => b.classList.toggle('on', (b.dataset.mode === 'teams') === tm));
  el('diplRule').hidden = tm;
  el('diplomacy').classList.toggle('on', setup.diplomacy);
  el('diplomacy').textContent = setup.diplomacy ? 'On' : 'Off';
  // The level list: one entry for the default mix, one per level, and (free for all only) counts of your own.
  const level = tm ? setup.tlevel : setup.mode === 'one' ? setup.one : setup.mode;
  const levels = [['mix', 'Mix of levels'], ...LEVELS, ...(tm ? [] : [['custom', 'Custom']])];
  const row = (name, control) => `<div class="lv"><span class="name">${name}</span>${control}</div>`;
  el('lineup').innerHTML =
    (tm ? row('Team size', `<div class="seg wide" id="teamSize">${TEAM_SIZES.map(n => `<button data-size="${n}" class="${n === setup.size ? 'on' : ''}">${n}v${n}</button>`).join('')}</div>`)
      : setup.mode === 'custom' ? '' : row('Bots', counter('count', setup.count, 1, MAX_BOTS))) +
    row('Bot level', `<select id="level" aria-label="Bot level">${levels.map(([key, name]) => `<option value="${key}"${key === level ? ' selected' : ''}>${name}</option>`).join('')}</select>`) +
    (setup.mode === 'custom' ? LEVELS.map(([key, name, note]) => row(`${name}<small>${note}</small>`,
      counter(key, setup[key], total <= 1 ? setup[key] : 0, total >= MAX_BOTS ? setup[key] : MAX_BOTS))).join('') : '');
  renderMapRow(total);
}

// The maps on the menu card: as many favourites as the screen has room for, then All maps (the picker).
// A chosen map that is not among them takes the last one's place.
const MENU_MAPS = ['generated', 'random', 'world', 'europe', 'northamerica', 'mediterranean', 'eastasia', 'africa', 'japan', 'caribbean', 'britishisles'];
const menuMapCount = () => innerWidth >= 700 ? 11 : innerWidth < innerHeight && innerHeight >= 740 ? 8 : 5; // 700: the two-column card in style.css
let mapRowCount = 0;
function renderMapRow(total) {
  mapRowCount = menuMapCount();
  const ids = MENU_MAPS.slice(0, mapRowCount);
  if (!ids.includes(setup.map)) ids[ids.length - 1] = setup.map;
  const info = id => MAP_INFO.find(m => m.id === id);
  el('mapRow').innerHTML = ids.map(id => `<button class="mapTile${id === setup.map ? ' on' : ''}" data-map="${id}" title="${info(id).name}"><canvas></canvas><span class="tname">${info(id).name}</span></button>`).join('') +
    `<button id="mapPick" class="mapTile" title="Choose from all maps"><span class="more">${realMapIds().length}</span><span class="tname">All maps</span></button>`;
  el('mapRow').querySelectorAll('[data-map]').forEach(b => drawThumb(b.querySelector('canvas'), b.dataset.map));
  const note = info(setup.map).note;
  el('mapNote').textContent = [setup.map === 'random' ? '' : sizeClass(mapLand(setup.map)), `${total + 1} players`, note].filter(Boolean).join(' \u00b7 ');
}

// ---- building ----

const BUILD_KEYS = { c: 'city', f: 'fort', m: 'mine', p: 'port', s: 'siege', b: 'barracks' };
el('build').innerHTML = BUILD_KINDS.map(k =>
  `<button data-kind="${k}">${buildIconSvg(k, 22)}<span class="t"><span class="nm">${BUILD_NAMES[k]}</span><span class="pr"></span></span><span class="rd"></span></button>`).join('');

// What a building does, for its button: a tip over it with a mouse, the banner after a tap on touch.
function buildInfo(kind) {
  const R = game.rules, pct = x => +(x * 100).toFixed(1);
  return {
    city: `+${pct(R.cityCap)}% troop cap, +${R.cityGold} gold/s`,
    barracks: `Adds ${pct(R.barracksRate)}% of your troop cap in troops every second`,
    fort: `A wall: your land within ${R.fortRadius} tiles costs attackers ${1 + R.fortBoost} times more and falls slower`,
    mine: `+${R.mineGold} gold/s, only on ore gems`,
    port: `+${R.portGold} gold/s, more with other ports on its sea. Boats sail from it; its warship guards the coast`,
    siege: `Goes near an enemy border: weakens land and Forts around it for ${R.siegeTime} s, then it is gone`,
  }[kind];
}
let buildTipKind = null; // the build button under the mouse
el('build').addEventListener('pointerover', e => { const b = e.pointerType !== 'touch' && e.target.closest('button'); buildTipKind = b ? b.dataset.kind : null; });
el('build').addEventListener('pointerout', () => { buildTipKind = null; });

document.querySelectorAll('[data-icon]').forEach(n => { n.innerHTML = buildIconSvg(n.dataset.icon, 24); }); // the help screen's icons

// Phone layout: the build bar folds into one Build button on a short landscape screen (see updatePhone).
function closeBuildFold() { el('build').classList.remove('open'); el('buildToggle').classList.remove('on'); }
el('buildToggle').addEventListener('click', () => {
  const open = el('build').classList.toggle('open');
  el('buildToggle').classList.toggle('on', open);
  if (open) { el('hud').classList.remove('open'); el('board').classList.remove('show'); el('relBtn').classList.remove('on'); }
});

// Arms a building kind (null or the same kind again disarms). Not while placing starts.
function setArmed(kind) {
  if (kind && (mode !== 'game' || ended || !game.rules.buildings)) kind = null;
  if (kind && game.phase === 'start') { showMsg('Wait for the start to end.', 2); kind = null; }
  armed = kind === armed ? null : kind;
  ghost = -1;
  if (!armed && bannerMsg && el('msg').textContent === bannerMsg) showMsg('', 0);
  bannerMsg = '';
  closeBuildFold();
  document.querySelectorAll('#build button').forEach(b => b.classList.toggle('on', b.dataset.kind === armed));
}

// Where a build click or preview lands: the cursor tile if it works, else the nearest tile that would
// (a lack of gold does not count against it) within a reach that depends on the kind.
const SNAP = { port: 6, mine: 6, siege: 4 };
function snapTile(kind, i) {
  if (!kind || i < 0 || !game.human.alive) return i;
  const me = game.human, usable = t => { const w = game.canBuild(me, kind, t); return w === null || w === 'Not enough gold'; };
  if (usable(i)) return i;
  const reach = SNAP[kind] || 2, x0 = i % game.w, y0 = (i - x0) / game.w;
  let best = -1, bd = reach * reach + 0.01;
  if (kind === 'mine') {
    for (const t of game.ores) { const d = (t % game.w - x0) ** 2 + (Math.floor(t / game.w) - y0) ** 2; if (d < bd && usable(t)) { bd = d; best = t; } }
    return best >= 0 ? best : i;
  }
  for (let y = Math.max(0, y0 - reach); y <= Math.min(game.h - 1, y0 + reach); y++) {
    for (let x = Math.max(0, x0 - reach); x <= Math.min(game.w - 1, x0 + reach); x++) {
      const d = (x - x0) ** 2 + (y - y0) ** 2, t = y * game.w + x;
      if (d < bd && game.owner[t] === me.id && usable(t)) { bd = d; best = t; }
    }
  }
  return best >= 0 ? best : i;
}

function buildAt(i) {
  const me = game.human, kind = armed, why = game.canBuild(me, kind, i);
  if (why) {
    showMsg(tutorial && why.startsWith('Land just taken') ? "Pick land you've held a little longer" : why, 2.5);
    setArmed(null); // a failed placement drops back to attack mode
    return;
  }
  game.build(me, kind, i);
  sound.play('build');
  setArmed(null);
}

// ---- input ----

// Does a tap on tile i do something? A valid start in the start window, land not ours once play begins.
function tapActs(i) {
  const me = game.human;
  if (!game.isLand(i)) return false;
  if (game.phase === 'start') return game.canSpawn(me, i % game.w, (i - i % game.w) / game.w);
  return me.alive && game.owner[i] !== me.id;
}

// Touch assist: a tap that lands on water or a bad start spot acts on the nearest tile that would act, within
// min(3 tiles, 14 CSS px) of the finger. Ties go to the owner with the most candidates in range, then the lower id.
function assistTile(clientX, clientY) {
  const r = canvas.getBoundingClientRect(), v = renderer.view, dpr = renderer.dpr;
  const px = (clientX - r.left) * dpr, py = (clientY - r.top) * dpr;
  const fx = (px - v.x) / v.scale, fy = (py - v.y) / v.scale; // finger in tile units
  const rad = Math.min(3, 14 * dpr / v.scale);
  const found = [];
  for (let y = Math.max(0, Math.floor(fy - rad - 1)); y <= Math.min(game.h - 1, Math.ceil(fy + rad)); y++) {
    for (let x = Math.max(0, Math.floor(fx - rad - 1)); x <= Math.min(game.w - 1, Math.ceil(fx + rad)); x++) {
      const d = Math.hypot(x + 0.5 - fx, y + 0.5 - fy);
      const i = y * game.w + x;
      if (d <= rad && tapActs(i)) found.push({ i, d, o: game.owner[i] });
    }
  }
  if (!found.length) return -1;
  const eps = 1e-9, best = Math.min(...found.map(c => c.d));
  const near = found.filter(c => c.d <= best + eps);
  if (near.length === 1) return near[0].i;
  const count = new Map();
  for (const c of found) count.set(c.o, (count.get(c.o) || 0) + 1);
  near.sort((a, b) => (count.get(b.o) - count.get(a.o)) || (a.o - b.o) || (a.i - b.i));
  return near[0].i;
}

// A tap or click on a teammate's land: send them the chosen share of your troops, or say why not.
let pactAsk = -1; // the ally whose land you clicked: the bar asks whether to break the alliance
function pactTick() {
  const h = game.human;
  for (const n of game.pactNews.splice(0)) {
    const who = game.players[n.id].name;
    showMsg(n.what === 'left' ? `${who} leaves your alliance. It ends in ${game.rules.allyNotice} seconds.` : `Your alliance with ${who} is over.`, 5);
    if (n.what === 'left') sound.play('alarm');
  }
  const p = pactAsk >= 0 ? game.pactOf(h.id, pactAsk) : null;
  if (!p || p.ends !== null) pactAsk = -1;
  const id = pactAsk >= 0 ? pactAsk : game.offer ? game.offer.id : -1, bar = el('pactBar');
  bar.hidden = id < 0 || armed !== null || ended;
  if (bar.hidden) return;
  const set = (k, t) => { if (el(k).textContent !== t) el(k).textContent = t; };
  set('pactText', pactAsk >= 0 ? `${game.players[id].name} is your ally. Break the alliance?` : `${game.players[id].name} offers an alliance: no attacks on each other`);
  set('pactYes', pactAsk >= 0 ? 'Break' : 'Accept');
  set('pactNo', pactAsk >= 0 ? 'Keep' : 'No');
  el('pactYes').className = pactAsk >= 0 ? '' : 'primary'; el('pactNo').className = pactAsk >= 0 ? 'primary' : '';
}
function answerPact(yes) {
  if (pactAsk >= 0) {
    if (yes && game.breakPact(pactAsk)) showMsg(`Your alliance with ${game.players[pactAsk].name} ends in ${game.rules.allyNotice} seconds.`, 5);
    pactAsk = -1;
  } else if (game.offer) {
    const who = game.players[game.offer.id].name;
    if (!yes) game.declineOffer();
    else if (game.acceptOffer()) showMsg(`You and ${who} are allies.`, 4);
  }
  pactTick();
}

function sendToMate(q) {
  const me = game.human;
  if (game.sendTroops(me, q, me.troops * share)) return;
  if (!game.touchesLand(me, q)) showMsg('You can only send troops to a teammate whose land touches yours.', 2.5);
  else if (game.transfers.filter(t => t.from === me.id).length >= game.rules.maxSends) showMsg('Two sends are already on their way.', 2.5);
  else showMsg('Not enough troops to send.', 2);
}

function clickTile(clientX, clientY, touch) {
  if (mode !== 'game' || ended) return;
  if (paused && (!armed || !el('pause').hidden)) return; // while paused only a build can be placed
  let i = renderer.tileAt(clientX, clientY);
  const me = game.human;
  if (armed) {
    if (i >= 0 && me.alive) { if (touch) ghost = snapTile(armed, i); else buildAt(snapTile(armed, i)); }
    return;
  }
  if (touch && (i < 0 || !tapActs(i)) && !(i >= 0 && game.phase === 'play' && game.isLand(i))) {
    const a = assistTile(clientX, clientY);
    if (a >= 0) i = a;
  }
  if (i < 0) return;
  if (game.phase === 'start') {
    const x = i % game.w, y = (i - x) / game.w;
    if (!game.spawn(me, x, y)) showMsg(game.isLand(i) ? 'Too close to another start.' : 'Pick land, not water.', 2);
    return;
  }
  if (!me.alive || !game.isLand(i)) return;
  const target = game.owner[i];
  if (target === me.id) return;
  if (game.teamsOn && target !== NEUTRAL && game.ally(me.id, target)) { sendToMate(game.players[target]); return; } // never an attack
  const pact = target === NEUTRAL ? null : game.pactOf(me.id, target);
  if (pact) { // never an attack
    if (pact.ends === null) pactAsk = target;
    else showMsg(`Your alliance with ${game.players[target].name} ends in ${Math.ceil(pact.ends - game.time)} seconds.`, 2.5);
    return;
  }
  pactAsk = -1;
  const troops = me.troops * share;
  // Land on a landmass we already hold a piece of, and a player we touch, is attacked over land from
  // anywhere on it; otherwise land that connects to ours is attacked over land; anything else needs a boat.
  if ((game.ownsOnLandmass(me, game.map.landId[i]) && game.touches(me.id, target)) || game.reachableByLand(me, i)) {
    if (game.launchAttack(me, target, troops)) sound.play('attack');
    else showMsg(game.frontCount(me.id) >= game.rules.maxFronts ? `All ${game.rules.maxFronts} fronts are busy.` : tutorial && !game.touches(me.id, target) ? 'Grow until you touch that land first.' : 'Not enough troops to attack.', 2);
    return;
  }
  if (game.boats.filter(b => b.owner === me.id).length >= game.rules.maxBoats) {
    showMsg(`All ${game.rules.maxBoats} of your boats are at sea.`, 2);
  } else if (!game.hasCoast(me)) {
    showMsg('You need a coast to send boats.', 2);
  } else if (!game.sendBoat(me, target, game.map.landId[i], troops, i)) {
    showMsg('No way to reach that by land or sea.', 2);
  } else sound.play('attack');
}

// Pointer input: a tap or click acts on a tile, a drag pans, two fingers pinch to zoom.
// Touch gestures (one finger): a tap lifts within 450 ms and moves under 6 px; a long press holds 450 ms
// under 6 px and shows the tip with the finger still down; moving 6 px pans; a second finger pinches.
const pointers = new Map();
let dragged = false, pinchDist = 0, pressTimer = 0, touchOnRow = false;
const LONG_PRESS_MS = 450;
canvas.addEventListener('pointerdown', e => {
  if (touchOnRow) return; // that touch was a leaderboard row tap
  canvas.setPointerCapture(e.pointerId);
  const touch = e.pointerType === 'touch', pt = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, touch, hadTip: false, long: false };
  if (touch) {
    pt.hadTip = !el('tip').hidden || touchTip !== null || rowTip >= 0;
    touchTip = null; rowTip = -1; // any touch hides the tip first
  }
  pointers.set(e.pointerId, pt);
  clearTimeout(pressTimer);
  if (pointers.size === 1) {
    dragged = false;
    if (touch && mode === 'game') pressTimer = setTimeout(() => {
      if (pointers.size !== 1 || dragged || !pointers.has(e.pointerId) || mode !== 'game') return;
      pt.long = true;
      const i = renderer.tileAt(pt.x, pt.y);
      touchTip = i >= 0 ? { x: pt.x, y: pt.y, tile: i } : null;
    }, LONG_PRESS_MS);
  }
  if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinchDist = Math.hypot(a.x - b.x, a.y - b.y); dragged = true; }
});
canvas.addEventListener('pointermove', e => {
  const pt = pointers.get(e.pointerId);
  if (!pt || mode !== 'game') return;
  const dx = e.clientX - pt.x, dy = e.clientY - pt.y;
  pt.x = e.clientX; pt.y = e.clientY;
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchDist) renderer.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, d / pinchDist);
    pinchDist = d;
    return;
  }
  if (!dragged && Math.hypot(e.clientX - pt.x0, e.clientY - pt.y0) >= 6) dragged = true;
  if (dragged) renderer.panBy(dx, dy);
});
const pointerEnd = e => {
  if (!pointers.has(e.pointerId)) return;
  const pt = pointers.get(e.pointerId);
  pointers.delete(e.pointerId);
  clearTimeout(pressTimer);
  if (pt.touch) lastTouch = performance.now();
  if (pointers.size === 0 && !dragged && e.type === 'pointerup' && !(pt.touch && (pt.long || pt.hadTip))) {
    if (e.button === 2 && armed) setArmed(null);
    else clickTile(e.clientX, e.clientY, pt.touch);
  }
  if (pointers.size < 2) pinchDist = 0;
};
canvas.addEventListener('pointerup', pointerEnd);
canvas.addEventListener('pointercancel', pointerEnd);
canvas.addEventListener('contextmenu', e => { if (mode === 'game') e.preventDefault(); });
// A trackpad pinch arrives as ctrl + wheel: anywhere outside the map (panels, buttons, menus) it would zoom
// the whole page and leave the HUD cut off, so the page never zooms; over a panel in a match it zooms the map.
window.addEventListener('wheel', e => {
  if (!e.ctrlKey || e.target === canvas) return;
  e.preventDefault();
  if (mode === 'game') canvas.dispatchEvent(new WheelEvent('wheel', e));
}, { passive: false });
canvas.addEventListener('wheel', e => {
  if (mode !== 'game') { if (e.ctrlKey) e.preventDefault(); return; }
  e.preventDefault();
  // Wheel notches, trackpad swipes and pinch gestures (which arrive as ctrl + wheel) all ease in.
  const px = Math.max(-300, Math.min(300, e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY));
  renderer.zoomAt(e.clientX, e.clientY, Math.exp(-px * (e.ctrlKey ? 0.012 : 0.0022)), true);
}, { passive: false });

el('zoomIn').addEventListener('click', () => renderer.zoomCentre(1.5));
el('zoomOut').addEventListener('click', () => renderer.zoomCentre(1 / 1.5));
el('zoomFit').addEventListener('click', () => renderer.fitAll());

let mouse = { x: 0, y: 0, tile: -1 };
canvas.addEventListener('mouseleave', () => { mouse.tile = -1; });
canvas.addEventListener('mousemove', e => {
  if (mode !== 'game' || recentTouch()) return; // touch input ignores the browser's emulated mouse events
  ghost = -1; // a real mouse takes over from a touch ghost
  const i = renderer.tileAt(e.clientX, e.clientY);
  mouse = { x: e.clientX, y: e.clientY, tile: i };
  if (i < 0) { el('hover').textContent = ''; return; }
  const o = game.owner[i];
  const terr = TERRAIN[game.map.terrain[i]].name;
  el('hover').textContent = o === NEUTRAL ? terr : `${terr}, ${game.players[o].name}${game.freshness(i) < 1 ? ', fresh' : ''}`;
});

window.addEventListener('keydown', e => {
  if (!el('picker').hidden) { if (e.key === 'Escape') showScreen('menu'); return; }
  if (mode !== 'game') return;
  if (e.key === 'Escape') {
    if (!el('how').hidden) { showScreen(howFrom); return; }
    if (armed) { setArmed(null); return; }
    setPaused(!paused);
  } else if (paused && !el('pause').hidden) {
    return;
  } else if (e.key === '+' || e.key === '=') renderer.zoomCentre(1.4);
  else if (e.key === '-' || e.key === '_') renderer.zoomCentre(1 / 1.4);
  else if (e.key === '0') renderer.fitAll();
  else if (e.key.startsWith('Arrow')) {
    renderer.panBy(e.key === 'ArrowLeft' ? 80 : e.key === 'ArrowRight' ? -80 : 0, e.key === 'ArrowUp' ? 80 : e.key === 'ArrowDown' ? -80 : 0);
    e.preventDefault();
  }
  else if (BUILD_KEYS[e.key.toLowerCase()] && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (!ended) setArmed(BUILD_KEYS[e.key.toLowerCase()]);
  } else if (e.key >= '1' && e.key <= '5') setShare(SHARES[+e.key - 1]);
  else if (e.key === ' ' && !ended) { paused = !paused; e.preventDefault(); }
});

el('oppMode').addEventListener('click', e => { const b = e.target.closest('button'); if (b && (b.dataset.mode === 'teams') !== teamsMode()) { setup.mode = b.dataset.mode === 'teams' ? 'teams' : setup.ffa; setupChanged(); } });
el('lineup').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.size) setup.size = +b.dataset.size;
  else setup[b.dataset.key] += +b.dataset.d;
  setupChanged();
});
el('lineup').addEventListener('change', e => {
  if (e.target.id !== 'level') return;
  const v = e.target.value;
  if (teamsMode()) setup.tlevel = v;
  else if (v === 'mix' || v === 'custom') setup.mode = setup.ffa = v;
  else { setup.mode = setup.ffa = 'one'; setup.one = v; }
  setupChanged();
  el('level').focus();
});
el('diplomacy').addEventListener('click', () => { setup.diplomacy = !setup.diplomacy; setupChanged(); });
// Picking a map also swaps the match behind the menu, as a preview.
function pickMap(e) {
  const b = e.target.closest('[data-map]');
  if (!b) return;
  setup.map = b.dataset.map; setup.count = defaultBots(setup.map); setupChanged(); toMenu();
}
addEventListener('resize', () => { if (menuMapCount() !== mapRowCount) renderMapRow(botCount()); });
el('mapRow').addEventListener('click', e => { if (e.target.closest('#mapPick')) openPicker(); else pickMap(e); });
el('mapGrid').addEventListener('click', pickMap);
el('pickerBack').addEventListener('click', () => showScreen('menu'));
el('mapSearch').addEventListener('input', renderPicker);
el('regions').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { pickerRegion = b.dataset.region; renderPicker(); } });
el('build').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  setArmed(b.dataset.kind);
  if (armed && recentTouch() && el('msg').hidden !== undefined) {
    const n = BUILD_NAMES[armed];
    bannerMsg = `${n}: ${buildInfo(armed)}. Tap your land to place it, or ${n} again to cancel.`;
    showMsg(bannerMsg, 8);
  }
});
// Touch placing: the place bar under the ghost's tap. Place builds it; Cancel (or the armed button again) drops it.
el('placeOk').addEventListener('click', () => { if (armed && ghost >= 0) buildAt(ghost); });
el('placeCancel').addEventListener('click', () => setArmed(null));
el('pactYes').addEventListener('click', () => answerPact(true));
el('pactNo').addEventListener('click', () => answerPact(false));
el('shares').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setShare(+b.dataset.share); });
el('speeds').addEventListener('click', e => { if (e.target.dataset.speed) setSpeed(+e.target.dataset.speed); });
el('speedBtn').addEventListener('click', () => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]));
el('hud').addEventListener('click', () => { if (document.body.classList.contains('phone')) el('hud').classList.toggle('open'); });
el('play').addEventListener('click', startMatch);
el('continue').addEventListener('click', continueMatch);
el('tutBtn').addEventListener('click', startTutorial);
el('coachSkip').addEventListener('click', skipTutorial);
el('howBtn').addEventListener('click', () => { howFrom = 'menu'; showScreen('how'); });
for (const t of ['click', 'keydown']) addEventListener(t, () => sound.unlock(), true);
const showSound = () => { el('soundBtn').textContent = `Sound: ${sound.muted ? 'off' : 'on'}`; };
sound.muted = (store.get() || {}).muted === true;
showSound();
el('soundBtn').addEventListener('click', () => {
  sound.setMuted(!sound.muted);
  showSound();
  const o = store.get();
  if (o) { o.muted = sound.muted; store.set(o); }
});
el('pauseHow').addEventListener('click', () => { howFrom = 'pause'; showScreen('how'); });
el('statsBtn').addEventListener('click', () => { renderStats(); showScreen('statsScreen'); });
el('statsBack').addEventListener('click', () => showScreen('menu'));
el('statsReset').addEventListener('click', () => {
  if (!confirm('Clear all your stats?')) return;
  const o = store.get() || {};
  delete o.stats;
  store.set(o);
  renderStats();
});
el('howBack').addEventListener('click', () => showScreen(howFrom));
el('pauseBtn').addEventListener('click', () => setPaused(true));
// Leaving the page (tab switch, app switch, screen off) pauses a running match and opens the pause menu.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'hidden') return;
  if (mode === 'game' && !ended && !paused) setPaused(true);
  saveMatch();
});
addEventListener('pagehide', saveMatch);
el('moreBtn').addEventListener('click', () => { boardAll = !boardAll; el('moreBtn').blur(); });
el('relBtn').addEventListener('click', () => el('relBtn').classList.toggle('on', el('board').classList.toggle('show')));
// Hover a leaderboard row for the standing word and trade gold, in the #tip style.
let rowTip = -1, rowX = 0, rowY = 0;
// The board lets clicks through to the map (panels never block it), so the row under the pointer is found
// by position rather than by pointer events on the rows.
const rowAt = (x, y) => {
  let found = -1;
  for (const r of el('board').querySelectorAll('tr[data-p]')) {
    const b = r.getBoundingClientRect();
    if (b.width > 0 && x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) found = +r.dataset.p;
  }
  return found;
};
// Touch: any touch hides the tip; a tap on a leaderboard row shows that player's tip until the next touch.
window.addEventListener('pointerdown', e => {
  if (e.pointerType !== 'touch') return;
  lastTouch = performance.now();
  mouse.tile = -1; el('hover').textContent = '';
  touchOnRow = false;
  if (mode !== 'game') return;
  const p = rowAt(e.clientX, e.clientY);
  if (p >= 0 && !document.body.classList.contains('in-menu')) { touchOnRow = true; rowTip = p; rowX = e.clientX; rowY = e.clientY; touchTip = null; }
}, true);
window.addEventListener('pointerup', e => { if (e.pointerType === 'touch') { lastTouch = performance.now(); touchOnRow = false; } }, true);
window.addEventListener('pointercancel', e => { if (e.pointerType === 'touch') touchOnRow = false; }, true);
window.addEventListener('pointermove', e => {
  if (e.pointerType === 'touch') { lastTouch = performance.now(); return; }
  rowTip = -1;
  for (const r of el('board').querySelectorAll('tr[data-p]')) {
    const b = r.getBoundingClientRect(), on = e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom;
    r.classList.toggle('hov', on);
    if (on) { rowTip = +r.dataset.p; rowX = e.clientX; rowY = e.clientY; }
  }
});
let tradingNow = new Set();
el('pauseToggle').addEventListener('click', () => { if (!ended) paused = !paused; });
el('resume').addEventListener('click', () => setPaused(false));
el('restart').addEventListener('click', startMatch);
el('quit').addEventListener('click', toMenu);
el('again').addEventListener('click', startMatch);
el('toMenu').addEventListener('click', toMenu);
// Keep playing (or watching): the match runs on with no clock and no 80% rule until one player is left.
el('watch').addEventListener('click', () => {
  showScreen(null); ended = false;
  if (outCard) { outCard = false; return; } // out but the team plays on: just watch, the match rules stay as they were
  game.freeplay = true; watching = !game.human.alive;
});
// Phone flag: a narrow screen, or a touch screen that is short (a phone on its side). Sets body classes
// phone, touch (coarse pointer), portrait / landscape, and fold (landscape under 576 px: builds fold into one button).
function updatePhone() {
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  const phone = innerWidth <= 700 || (coarse && innerHeight <= 500);
  const portrait = innerHeight > innerWidth, c = document.body.classList;
  c.toggle('phone', phone); c.toggle('touch', coarse);
  c.toggle('portrait', portrait); c.toggle('landscape', !portrait);
  c.toggle('fold', phone && !portrait && innerWidth < 576);
  if (!c.contains('fold')) closeBuildFold();
  if (!phone) el('hud').classList.remove('open');
  measureFree();
}
// Phone: the map's free area sits between the top row (Menu button, compact HUD) and the bottom rows.
function measureFree() {
  if (!renderer || !document.body.classList.contains('phone')) return;
  const shown = n => {
    if (!n) return null;
    const cs = getComputedStyle(n);
    if (cs.display === 'none' || cs.visibility === 'hidden') return null;
    const r = n.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? r : null;
  };
  const hud = el('hud'), wasOpen = hud.classList.contains('open');
  if (wasOpen) hud.classList.remove('open'); // measured compact: opening the HUD must not move the map
  const tops = [shown(el('pauseBtn')), shown(hud)].filter(Boolean);
  if (wasOpen) hud.classList.add('open');
  const fold = document.body.classList.contains('fold');
  const bots = (fold ? ['bottom', 'buildToggle'] : ['build', 'bottom']).map(n => shown(el(n))).filter(Boolean);
  const c = canvas.getBoundingClientRect();
  let top = c.top, bottom = c.bottom;
  if (tops.length) top = Math.max(...tops.map(r => r.bottom)) + 4;
  if (bots.length) bottom = Math.min(...bots.map(r => r.top)) - 4;
  if (bottom - top < 50) { top = c.top; bottom = c.bottom; }
  renderer.setFree({ x: 0, y: top, w: c.width, h: bottom - top });
}
updatePhone();
window.addEventListener('resize', () => { updatePhone(); renderer.resize(); });
window.addEventListener('orientationchange', () => { updatePhone(); renderer.resize(); });

// ---- HUD and end screen ----

const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

let boardAll = false; // laptop leaderboard: every player is listed, not just the top 5 and you
// The rows are rewritten all the time; the row with the button between them is not, so a click on it always lands.
function setRows(top, below, more) { el('boardTop').innerHTML = top; el('boardMe').innerHTML = below; el('boardMore').hidden = !more; }

function updateHud() {
  const me = game.human, cap = game.capOf(me);
  el('troops').textContent = `${fmt(me.troops)} / ${fmt(cap)}`;
  el('fill').style.width = `${Math.min(100, me.troops / cap * 100)}%`;
  el('goldRow').hidden = !game.rules.buildings;
  el('build').hidden = !game.rules.buildings;
  if (game.rules.buildings) {
    el('gold').textContent = fmt(me.gold);
    el('goldRate').textContent = `+${fmt(me.goldRate)}/s`;
    document.querySelectorAll('#build button').forEach(b => {
      const price = game.price(me, b.dataset.kind), t = fmt(price);
      const pr = b.querySelector('.pr');
      if (pr.textContent !== t) pr.textContent = t;
      b.classList.toggle('poor', me.gold < price);
      // Gold fill: how close the gold is to the price (none once affordable).
      const frac = me.gold < price ? Math.max(0, me.gold / price) : 1, fs = `${(frac * 100).toFixed(1)}%`;
      if (b.style.getPropertyValue('--fill') !== fs) b.style.setProperty('--fill', fs);
      const mark = me.gold >= price ? '' : me.goldRate > 0 ? `${Math.ceil((price - me.gold) / me.goldRate)}s` : '-';
      const rd = b.querySelector('.rd');
      if (rd.textContent !== mark) rd.textContent = mark;
    });
  }
  el('growth').textContent = `+${fmt(growthPerSec(me.troops, cap))}/s`;
  el('fronts').textContent = `${game.frontCount(me.id)} / ${game.rules.maxFronts}`;
  el('teamRow').hidden = !game.teamsOn;
  if (game.teamsOn) {
    const share = t => game.teamLand(t) / game.landTiles * 100;
    let best = 0;
    for (let t = 0; t < game.teamCount; t++) if (t !== me.team) best = Math.max(best, share(t));
    el('teamLine').textContent = `Team ${Math.round(share(me.team))}% vs ${Math.round(best)}%`;
  }
  el('land').textContent = `${me.tiles} tiles (${(me.tiles / game.landTiles * 100).toFixed(1)}%)`;
  // Past the end (keep playing) the clock counts up instead.
  const left = Math.max(0, Math.ceil(game.rules.matchTime - game.time));
  el('clockLabel').textContent = game.freeplay ? 'Time' : 'Time left';
  el('clock').textContent = game.freeplay ? mmss(game.time) : mmss(left);
  el('clock').classList.toggle('low', !game.freeplay && left <= 60 && game.phase === 'play');
  el('density').textContent = (me.troops / Math.max(1, me.tiles)).toFixed(1);
  document.querySelectorAll('#shares b').forEach((b, k) => { const t = fmt(me.troops * SHARES[k]); if (b.textContent !== t) b.textContent = t; });
  const name = id => (id === NEUTRAL ? 'Open land' : game.players[id].name);
  const phoneUi = document.body.classList.contains('phone');
  const atkLines = [
    ...game.attacks.filter(a => a.target === me.id).map(a => `<div class="in">Defending vs ${name(a.attacker)}: ${fmt(a.troops)}</div>`),
    ...game.boats.filter(b => b.target === me.id).map(b => `<div class="in">${name(b.owner)} boat incoming: ${fmt(b.troops)}</div>`),
    ...game.attacks.filter(a => a.attacker === me.id).map(a => `<div class="out">Attacking ${name(a.target)}: ${fmt(a.troops)}</div>`),
    ...game.boats.filter(b => b.owner === me.id).map(b => `<div class="out">Boat to ${name(b.target)}: ${fmt(b.troops)}</div>`)];
  el('attacks').innerHTML = atkLines.slice(0, phoneUi ? 2 : atkLines.length).join('');
  el('feed').innerHTML = game.feed.filter(f => game.time - f.time < 8).slice(phoneUi ? -2 : 0).map(f =>
    `<div style="opacity:${Math.min(1, (8 - (game.time - f.time)) / 2).toFixed(2)}"><b>${f.victim}</b> was taken out${f.killer ? ` by ${f.killer}` : ''}</div>`).join('');
  // Top 8 by land with their rank; the human's own row is added below when outside the top 8.
  const alive = game.players.filter(p => p.alive && p.spawned).sort((a, b) => b.tiles - a.tiles);
  // Diplomacy: a small standing bar after each other player's name (red -100, grey 0, green +100);
  // the layout never changes; hovering a row shows the standing word and trade gold.
  const R = game.rules, dip = R.relations;
  const trading = new Set();
  if (dip && me.nbrs) {
    [...me.nbrs].filter(o => game.players[o].alive && game.standing(me.id, o) >= R.relFriend)
      .sort((a, b) => game.standing(me.id, b) - game.standing(me.id, a)).slice(0, R.relTradeMax).forEach(o => trading.add(o));
  }
  const mark = p => {
    if (p === me || !dip) return '';
    const s = game.standing(me.id, p.id), k = Math.abs(s) / 100, g = 150;
    const c = s < 0 ? [g + (224 - g) * k, g - (g - 83) * k, g - (g - 63) * k] : [g - (g - 76) * k, g + (196 - g) * k, g - (g - 106) * k];
    if (game.pactOf(me.id, p.id)) return '<span class="lvtag ally">Ally</span>';
    return `<span class="rm" title="${game.relLabel(s)}"><i style="background:rgb(${c.map(Math.round)})"></i></span>`;
  };
  tradingNow = trading;
  const level = p => (p.isBot ? `<span class="lvtag">${LEVELS.find(l => l[0] === p.botType)[1]}</span>` : '');
  const row = (p, r) => `<tr data-p="${p.id}"${p === me || game.teamsOn ? ` class="${p === me ? 'me ' : ''}${game.teamsOn ? 'mem' : ''}"` : ''}><td class="rank">${r}</td><td><span class="dot" style="background:rgb(${p.color})"></span>${p.name}${level(p)}${mark(p)}</td>` +
    `<td>${(p.tiles / game.landTiles * 100).toFixed(1)}%</td><td>${fmt(p.troops)}</td></tr>`;
  if (game.teamsOn) {
    // Each team's row first (land share, troops), then its living members; phones list only your own team's members.
    const teams = Array.from({ length: game.teamCount }, (_, t) => ({ t, land: game.teamLand(t), troops: alive.filter(p => p.team === t).reduce((a, p) => a + p.troops, 0) }))
      .sort((a, b) => b.land - a.land || a.t - b.t);
    el('board').classList.remove('rel');
    setRows(teams.map((T, k) => `<tr class="team${T.t === me.team ? ' mine' : ''}"><td class="rank">${k + 1}</td><td>${badgeHtml(T.t)}${TEAM_NAMES[T.t]} team</td>` +
      `<td>${(T.land / game.landTiles * 100).toFixed(1)}%</td><td>${fmt(T.troops)}</td></tr>` +
      (phoneUi && T.t !== me.team ? '' : alive.filter(p => p.team === T.t).map(p => row(p, '')).join(''))).join(''), '', false);
    return;
  }
  el('board').classList.toggle('rel', !!dip);
  // Laptop: the top 5 and you, with Show all on the "..." row (not worth it for one hidden player). Phones: the top 8 and you.
  const mine = alive.indexOf(me), fold = !phoneUi && alive.length > 6, top = phoneUi ? 8 : fold && !boardAll ? 5 : alive.length;
  const meRow = mine >= top ? row(me, mine + 1) : '', next = mine === top; // next: you are right below the top rows, so the "..." goes under you
  const dots = phoneUi && mine > top ? '<tr class="gap"><td></td><td>&middot;&middot;&middot;</td><td></td><td></td></tr>' : '';
  setRows(alive.slice(0, top).map((p, k) => row(p, k + 1)).join('') + (next ? meRow : ''), next ? '' : dots + meRow, fold);
  if (fold) { const t = boardAll ? 'Show top 5' : `Show all ${alive.length}`; if (el('moreBtn').textContent !== t) el('moreBtn').textContent = t; el('moreDots').hidden = boardAll; }
}

// Stats for the player under the mouse (a temporary aid): troops, cap, growth, land, fronts.
function buildingNear(tile) {
  if (tile < 0 || !game.rules.buildings) return null;
  const hit = game.buildingAt(tile);
  if (hit) return hit;
  // A marker can be bigger than its tile: accept the cursor anywhere over the drawn marker.
  const r = 0.62 * renderer.iconSize() / renderer.view.scale;
  if (r <= 0.5) return null;
  const x = tile % game.w, y = (tile - x) / game.w;
  let best = null, bd = r * r;
  for (const b of game.buildings) { const d = (b.x - x) ** 2 + (b.y - y) ** 2; if (d < bd) { bd = d; best = b; } }
  return best;
}

function buildingTip(b) {
  const R = game.rules, q = game.players[b.owner], pct = x => Math.round(x * 100);
  const left = b.done ? '' : `Building: ${Math.ceil(Math.max(0, b.doneAt - game.time))}s left. `;
  const effect = {
    city: `+${pct(R.cityCap)}% troop cap, +${R.cityGold} gold/s`,
    barracks: `+${+(R.barracksRate * 100).toFixed(2)}% of cap per second in troops`,
    fort: `Attackers pay ${1 + R.fortBoost} times more nearby and slow down; lost if taken`,
    mine: `+${R.mineGold} gold/s`,
    port: (n => `+${R.portGold + R.portTrade * n} gold/s (${n ? `trade with ${n} other port${n > 1 ? 's' : ''}` : 'more with other ports on this sea'}); its warship guards the coast near it and fights enemy warships; your boats sail from it`)(game.tradePartners(b)),
    capital: `+${pct(R.capitalCap)}% troop cap, +${R.capitalGold} gold/s, land within ${R.capitalGuard} defends like a Fort; lose it and you lose ${pct(R.capitalLoss)}% of troops and ${pct(R.capitalSteal) === 50 ? 'half' : pct(R.capitalSteal) + '%'} of your gold`,
    siege: `Enemy land nearby defends like fresh ground; ${Math.ceil(Math.max(0, (b.done ? b.until : b.doneAt + R.siegeTime) - game.time))}s left`,
  }[b.kind];
  return `<b>${BUILD_NAMES[b.kind]}</b> <span style="color:var(--dim)">${esc(q.name)}</span><div>${left}${effect}</div>`;
}

function updateTip() {
  const tip = el('tip');
  const over = buildTipKind && mode === 'game' && el('build').querySelector(`[data-kind=${buildTipKind}]`).getBoundingClientRect();
  if (over && over.width) { // over a build button: what it does, above the bar
    const price = game.price(game.human, buildTipKind), short = price - game.human.gold;
    tip.innerHTML = `<b>${BUILD_NAMES[buildTipKind]}</b> <span style="color:var(--dim)">key ${buildTipKind[0].toUpperCase()}</span><div class="what">${buildInfo(buildTipKind)}</div>` +
      `<div style="color:var(--gold)">${fmt(price)} gold${short <= 0 ? '' : game.human.goldRate > 0 ? `, ready in ${Math.ceil(short / game.human.goldRate)} s` : ', no income'}</div>`;
    tip.hidden = false;
    const w = tip.offsetWidth;
    tip.style.left = Math.max(8, Math.min(innerWidth - w - 8, over.left + over.width / 2 - w / 2)) + 'px';
    tip.style.top = over.top - tip.offsetHeight - 12 + 'px';
    return;
  }
  if (rowTip >= 0 && game.teamsOn && mode === 'game' && rowTip !== game.human.id && game.players[rowTip] && game.ally(game.human.id, rowTip)) {
    const q = game.players[rowTip], R = game.rules, net = q.net || 0;
    tip.innerHTML = `<b>${esc(q.name)}</b>${q.isBot ? ` <span style="color:var(--dim)">${LEVELS.find(l => l[0] === q.botType)[1]}</span>` : ''}` +
      `<div>Net ${net}${net ? ` <span style="color:var(--gold)">+${Math.round(net * R.teamNetGold * 100)}% gold, +${Math.round(net * R.teamNetCap * 100)}% troop cap</span>` : ''}</div>` +
      `<div style="color:var(--dim)">Tap or click its land to send troops</div>`;
    tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.max(8, rowX - w - 16) + 'px';
    tip.style.top = Math.min(innerHeight - h - 8, rowY + 8) + 'px';
    return;
  }
  if (rowTip >= 0 && game.rules.relations && mode === 'game' && rowTip !== game.human.id && game.players[rowTip]) {
    const q = game.players[rowTip], R = game.rules;
    tip.innerHTML = `<b>${esc(q.name)}</b><div>${game.relWord(game.human.id, rowTip)}${tradingNow.has(rowTip) ? ` <span style="color:var(--gold)">+${R.relTrade} gold/s, +${Math.round(R.relTradeCap * 100)}% troop cap</span>` : ''}</div>`;
    tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.max(8, rowX - w - 16) + 'px';
    tip.style.top = Math.min(innerHeight - h - 8, rowY + 8) + 'px';
    return;
  }
  return updateMapTip(tip);
}

// Diplomacy: your standing with a player, coloured like the leaderboard bar, and whether you trade.
function relRow(q) {
  const R = game.rules, h = game.human;
  if (!R.relations || !h || q === h) return '';
  const s = game.standing(h.id, q.id), k = Math.abs(s) / 100, g = 150;
  const c = s < 0 ? [g + (224 - g) * k, g - (g - 83) * k, g - (g - 63) * k] : [g - (g - 76) * k, g + (196 - g) * k, g - (g - 106) * k];
  return `<div class="r"><span>Relation</span><span style="color:rgb(${c.map(Math.round)})">${game.relWord(h.id, q.id)} (${Math.round(s)})</span></div>` +
    (tradingNow.has(q.id) ? `<div class="r"><span></span><span style="color:var(--gold)">trades +${R.relTrade} gold/s, +${Math.round(R.relTradeCap * 100)}% cap</span></div>` : '');
}

function updateMapTip(tip) {
  const m = touchTip || mouse; // a long press shows its tip like a hover does
  const o = m.tile >= 0 ? game.owner[m.tile] : NEUTRAL, bld = mode === 'game' ? buildingNear(m.tile) : null;
  if (bld) {
    tip.innerHTML = buildingTip(bld);
    tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.min(innerWidth - w - 8, m.x + 16) + 'px';
    tip.style.top = touchTip ? Math.max(8, m.y - h - 28) + 'px' : Math.min(innerHeight - h - 8, m.y + 16) + 'px'; // a finger covers what is below it
    return;
  }
  if (mode !== 'game' || o === NEUTRAL || !game.players[o].alive) {
    if (touchTip && mode === 'game' && m.tile >= 0) { // no mouse line for the terrain on touch, so the tip says it
      tip.innerHTML = `<b>${TERRAIN[game.map.terrain[m.tile]].name}</b>`;
      tip.hidden = false;
      const h = tip.offsetHeight;
      tip.style.left = Math.min(innerWidth - tip.offsetWidth - 8, m.x + 16) + 'px';
      tip.style.top = Math.max(8, m.y - h - 28) + 'px';
    } else tip.hidden = true;
    return;
  }
  const q = game.players[o], cap = game.capOf(q);
  const row = (k, v) => `<div class="r"><span>${k}</span><span>${v}</span></div>`;
  tip.innerHTML = `<b>${q.name}</b>` + (touchTip ? ` <span style="color:var(--dim)">${TERRAIN[game.map.terrain[m.tile]].name}</span>` : '') + (q.isBot ? ` <span style="color:var(--dim)">${LEVELS.find(l => l[0] === q.botType)[1]}</span>` : '') +
    row('Troops', `${fmt(q.troops)} / ${fmt(cap)}`) +
    row('Growth', `+${fmt(growthPerSec(q.troops, cap))}/s`) +
    row('Land', `${q.tiles} (${(q.tiles / game.landTiles * 100).toFixed(1)}%)`) +
    row('Troops per tile', (q.troops / Math.max(1, q.tiles)).toFixed(1)) +
    row('Fronts', `${game.frontCount(q.id)} / ${game.rules.maxFronts}`) + relRow(q) +
    (game.teamsOn ? row('Team', `${TEAM_NAMES[q.team]}${game.ally(game.human.id, q.id) && q !== game.human ? ` (net ${q.net || 0})` : ''}`) : '');
  tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = Math.min(innerWidth - w - 8, m.x + 16) + 'px';
  tip.style.top = touchTip ? Math.max(8, m.y - h - 28) + 'px' : Math.min(innerHeight - h - 8, m.y + 16) + 'px'; // a finger covers what is below it
}

// Rank among everyone: the living by land, then the fallen in reverse order of elimination.
function humanRank() {
  const me = game.human;
  const alive = game.players.filter(p => p.alive && p.spawned).sort((a, b) => b.tiles - a.tiles);
  if (me.alive) return alive.indexOf(me) + 1;
  const fallen = game.eliminated;
  return alive.length + (fallen.length - fallen.indexOf(me));
}

// Adds one finished match to the lifetime totals (aggregates only), once per match.
function recordMatch(result) {
  const o = store.get();
  if (!o) return;
  const st = o.stats = o.stats || {};
  if (game.teamsOn) { // team games are counted apart from free-for-all, per team size
    const n = game.players.filter(p => p.team === game.human.team).length;
    const g = ((st.teams = st.teams || {})[n] = st.teams[n] || { games: 0, wins: 0 });
    g.games++; if (result === 'win') g.wins++;
    store.set(o);
    return;
  }
  const tot = st.totals = st.totals || { games: 0, wins: 0, bestWinTime: null };
  const won = result === 'win';
  const level = LEVELS.map(l => l[0]).reverse().find(k => game.players.some(p => p.botType === k));
  const bump = (group, key) => {
    const g = (group[key] = group[key] || { games: 0, wins: 0 });
    g.games++; if (won) g.wins++;
  };
  tot.games++;
  if (won) {
    tot.wins++;
    const t = Math.round(Math.min(game.time, game.rules.matchTime));
    if (tot.bestWinTime == null || t < tot.bestWinTime) tot.bestWinTime = t;
  }
  if (level) bump(st.levels = st.levels || {}, level);
  bump(st.maps = st.maps || {}, game.mapName || 'Generated');
  store.set(o);
}

function renderStats() {
  const st = (store.get() || {}).stats, tot = st && st.totals;
  const teamSt = (st && st.teams) || {};
  const teamGames = TEAM_SIZES.reduce((a, n) => a + ((teamSt[n] && teamSt[n].games) || 0), 0);
  if ((!tot || !tot.games) && !teamGames) {
    el('statsBody').innerHTML = '<p class="none">No games yet.</p>';
    el('statsReset').disabled = true; // stays in the footer, greyed out
    return;
  }
  el('statsReset').disabled = false;
  const pct = g => (g.games ? Math.round(g.wins / g.games * 100) : 0) + '%';
  const rows = (list, head) => `<table class="stbl"><tr><th>${head}</th><th>Games</th><th>Wins</th><th>Win %</th></tr>` +
    list.map(([name, g]) => `<tr><td>${esc(name)}</td><td>${g.games}</td><td>${g.wins}</td><td>${pct(g)}</td></tr>`).join('') + '</table>';
  const teamHtml = teamGames ? '<h3>Team games</h3>' + rows(TEAM_SIZES.map(n => [`${n}v${n}`, teamSt[n] || { games: 0, wins: 0 }]), 'Size') : '';
  if (!tot || !tot.games) { el('statsBody').innerHTML = teamHtml; return; }
  const lv = st.levels || {}, maps = Object.entries(st.maps || {}).sort((a, b) => b[1].games - a[1].games).slice(0, 10);
  // Wide screens: totals across the top, then levels and team games beside the maps. Phones stack them.
  el('statsBody').innerHTML =
    '<div class="tot">' + [['Games', tot.games], ['Wins', tot.wins], ['Win rate', pct(tot)],
      ['Fastest win', tot.bestWinTime == null ? '—' : mmss(tot.bestWinTime)]].map(([k, v]) => `<div><b>${v}</b><span>${k}</span></div>`).join('') + '</div>' +
    '<div class="cols"><div><h3>By strongest opponent</h3>' + rows(LEVELS.map(([k, name]) => [name, lv[k] || { games: 0, wins: 0 }]), 'Level') + teamHtml +
    '</div><div><h3>By map</h3>' + rows(maps, 'Map') + '</div></div>';
}

// Team games: the card for a player who has fallen while their team still stands.
function showOut() {
  ended = true; outShown = true; outCard = true;
  sound.play('lose');
  endLayout(false);
  const me = game.human;
  el('endNote').hidden = true;
  el('result').textContent = `You're out. Your team holds ${Math.round(game.teamLand(me.team) / game.landTiles * 100)}%`;
  el('stats').innerHTML = ''; el('graph').hidden = true; el('takenBox').hidden = true;
  el('again').hidden = true;
  el('watch').hidden = false; el('watch').textContent = 'Keep watching'; el('watch').className = 'primary';
  showScreen('overlay');
  el('watch').focus();
}

// Rank inside your team: the living by land, then the fallen in reverse order of elimination.
function teamRank() {
  const me = game.human, mates = game.players.filter(p => p.team === me.team);
  const alive = mates.filter(p => p.alive && p.spawned).sort((a, b) => b.tiles - a.tiles);
  if (me.alive) return alive.indexOf(me) + 1;
  const fallen = game.eliminated.filter(p => p.team === me.team);
  return alive.length + (fallen.length - fallen.indexOf(me));
}

// The match result card has the reason line and is wide; the tutorial's end and "You're out" share the card without them.
function endLayout(on) { el('overlay').classList.toggle('end', on); el('why').hidden = !on; }

const ordinal = n => n + ((n % 100 > 10 && n % 100 < 14) ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');

// Why the match ended, in one sentence: wiped out, last one standing, enough land, or the clock.
function endReason() {
  const me = game.human, share = n => Math.round(n / game.landTiles * 100) + '%';
  if (!game.teamsOn && !me.alive && !watching) {
    const f = game.feed.find(f => f.victim === me.name);
    return f && f.killer ? `${f.killer} took the last of your land.` : 'You lost the last of your land.';
  }
  const team = game.teamsOn, t = team ? game.teamWinner() : -1, w = team ? null : game.winner(), mine = team ? t === me.team : w === me;
  const who = team ? (mine ? 'Your team' : 'The other team') : mine ? 'You' : w.name, land = team ? game.teamLand(t) : w.tiles;
  if (game.players.every(p => !p.alive || !p.spawned || (team ? p.team === t : p === w))) return `${who} ${who === 'You' ? 'are' : 'is'} the last one standing.`;
  if (land >= game.landTiles * game.rules.winShare) return `${who} reached ${share(game.rules.winShare * game.landTiles)} of the land.`;
  return `Time ran out and ${team || mine ? who[0].toLowerCase() + who.slice(1) : who} held the most land, ${share(land)}.`;
}

function showEnd(result) {
  sound.play(result === 'win' ? 'win' : 'lose');
  ended = true; outCard = false;
  matchSave.clear();
  endLayout(true);
  if (!game.recorded) { game.recorded = true; recordMatch(result); }
  const me = game.human, w = game.teamsOn ? null : game.winner();
  el('result').textContent = game.teamsOn ? (result === 'win' ? 'Your team wins' : 'Rivals win') : result === 'win' ? 'Victory' : !me.alive ? 'Wiped out' : `${w.name} wins`;
  // Keep playing is offered while more than one player (team) stands and the match has not already run on to the end.
  const standing = game.teamsOn ? new Set(game.players.filter(p => p.alive && p.spawned).map(p => p.team)).size : game.players.filter(p => p.alive && p.spawned).length;
  el('watch').hidden = standing < 2 || (game.freeplay && me.alive);
  el('watch').textContent = me.alive ? 'Keep playing' : 'Keep watching';
  el('watch').className = 'ghost';
  el('endNote').hidden = true;
  el('again').hidden = false; el('again').textContent = 'Play again'; el('graph').hidden = false;
  const rows = game.teamsOn ? [
    ['Team land', `${(game.teamLand(me.team) / game.landTiles * 100).toFixed(1)}%`],
    ['Your land', `${(me.tiles / game.landTiles * 100).toFixed(1)}%`],
    ['Peak land', `${(me.peak / game.landTiles * 100).toFixed(1)}%`],
    ['Rank in team', `${teamRank()} of ${game.players.filter(p => p.team === me.team).length}`],
    ['Kills', me.kills],
    ['Time', mmss(game.freeplay ? game.time : Math.min(game.time, game.rules.matchTime))],
  ] : [
    ['Land', `${(me.tiles / game.landTiles * 100).toFixed(1)}%`],
    ['Peak land', `${(me.peak / game.landTiles * 100).toFixed(1)}%`],
    ['Kills', me.kills],
    ['Time', mmss(game.freeplay ? game.time : Math.min(game.time, game.rules.matchTime))],
  ];
  el('why').innerHTML = esc(endReason()) + (game.teamsOn ? '' : `<b>You came ${ordinal(humanRank())} of ${game.players.filter(p => p.spawned).length}.</b>`);
  el('stats').innerHTML = rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
  showScreen('overlay');
  drawGraph();
  el('taken').innerHTML = game.feed.map(f =>
    `<li>${esc(f.victim)}${f.killer ? ' by ' + esc(f.killer) : ''}, ${mmss(f.time)}</li>`).join('');
  el('takenBox').hidden = !game.feed.length;
}

const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Land share over time, one line per player who spawned; the human's line is thicker.
function drawGraph() {
  const cv = el('graph'), ratio = window.devicePixelRatio || 1;
  const W = cv.clientWidth || 260, H = cv.clientHeight || 160;
  cv.width = Math.round(W * ratio); cv.height = Math.round(H * ratio);
  const c = cv.getContext('2d');
  c.setTransform(ratio, 0, 0, ratio, 0, 0);
  c.clearRect(0, 0, W, H);
  const hs = game.history, t = hs.t.slice(), tiles = hs.tiles.slice();
  const tt = game.teamsOn ? (hs.teamTiles || []).slice() : null;
  if (!t.length || t[t.length - 1] < game.time - 0.05) {
    t.push(game.time); tiles.push(game.players.map(p => p.tiles));
    if (tt) tt.push(Array.from({ length: game.teamCount }, (_, k) => game.teamLand(k)));
  }
  const L = 30, R = 6, T = 12, B = 16, pw = W - L - R, ph = H - T - B;
  const t1 = Math.max(t[t.length - 1], 1);
  let mx = 0.05;
  for (const row of tiles) for (const v of row) mx = Math.max(mx, v / game.landTiles);
  if (tt) for (const row of tt) for (const v of row) mx = Math.max(mx, v / game.landTiles);
  mx = Math.min(1, Math.ceil(mx * 20) / 20);
  const X = s => L + s / t1 * pw, Y = f => T + ph - f / mx * ph;
  c.strokeStyle = 'rgba(255,255,255,0.12)'; c.lineWidth = 1;
  c.beginPath(); c.moveTo(L, T + 0.5); c.lineTo(L + pw, T + 0.5); c.moveTo(L, T + ph + 0.5); c.lineTo(L + pw, T + ph + 0.5); c.stroke();
  c.fillStyle = '#9aabbf'; c.font = '10px system-ui, sans-serif';
  c.textAlign = 'right'; c.textBaseline = 'middle';
  c.fillText(`${Math.round(mx * 100)}%`, L - 4, T); c.fillText('0%', L - 4, T + ph);
  c.textBaseline = 'alphabetic';
  c.textAlign = 'left'; c.fillText(mmss(0), L, H - 3);
  c.textAlign = 'right'; c.fillText(mmss(t1), L + pw, H - 3);
  c.lineJoin = 'round';
  const order = game.players.filter(p => p.spawned && p !== game.human).concat(game.human.spawned ? [game.human] : []);
  for (const p of order) {
    c.strokeStyle = `rgb(${p.color.join()})`; c.lineWidth = p === game.human ? 2.5 : 1.25;
    // A fallen player's line stops at the first sample after it hit zero for good.
    let end = t.length;
    if (!p.alive) { while (end > 1 && tiles[end - 1][p.id] === 0 && tiles[end - 2][p.id] === 0) end--; }
    c.beginPath();
    for (let k = 0; k < end; k++) { const x = X(t[k]), y = Y(tiles[k][p.id] / game.landTiles); k ? c.lineTo(x, y) : c.moveTo(x, y); }
    c.stroke();
  }
  // Team games: one thick line per team on top of the player lines.
  if (tt) {
    c.lineWidth = 3.5;
    for (let k = 0; k < game.teamCount; k++) {
      c.strokeStyle = TEAM_COLORS[k];
      c.beginPath();
      for (let j = 0; j < Math.min(t.length, tt.length); j++) { const x = X(t[j]), y = Y(tt[j][k] / game.landTiles); j ? c.lineTo(x, y) : c.moveTo(x, y); }
      c.stroke();
    }
  }
}

// A warning the first time each attack or boat heads for the human: the red banner, and marks on the map
// (rings on it, or an arrow at the screen's edge when it is out of view). The camera is left alone.
function warnIncoming() {
  const me = game.human;
  if (!me.alive) return;
  for (const x of [...game.attacks.filter(a => a.target === me.id), ...game.boats.filter(b => b.target === me.id)]) {
    if (warned.has(x)) continue;
    warned.set(x, ALARM_TIME);
    alarmFor = x;
    sound.play('alarm');
    el('hud').classList.remove('hit'); void el('hud').offsetWidth; el('hud').classList.add('hit');
  }
}

function clearAlarm() {
  warned = new Map(); alarmFor = null;
  showAlarm();
}

function showAlarm() {
  const x = alarmFor, a = el('alarm'), t = x ? `${game.players[x.attacker ?? x.owner].name} ${x.path ? 'sends a boat at' : 'is attacking'} you: ${fmt(x.troops)} troops` : '';
  if (a.textContent !== t) {
    a.textContent = t; a.hidden = !t;
    document.body.style.setProperty('--alarm', t ? `${a.offsetHeight + 6}px` : '0px');
  }
}

// Counts the warnings down and hands the renderer what to mark: everything heading for you, with how long
// its rings still show.
function alarmTick(dt) {
  const live = new Set(game.human.alive ? [...game.attacks, ...game.boats].filter(x => x.target === game.human.id) : []);
  for (const [x, left] of warned) live.has(x) ? warned.set(x, Math.max(0, left - dt)) : warned.delete(x);
  if (!warned.get(alarmFor)) alarmFor = null;
  showAlarm();
  renderer.threats = [...warned].map(([x, left]) => ({ x, left }));
  if (renderer.threats.length) renderer.covered = COVER.map(id => el(id)).filter(n => n.offsetParent !== null || n.offsetWidth).map(n => n.getBoundingClientRect());
}
// What an arrow at the screen's edge must stay clear of.
const COVER = ['hud', 'side', 'board', 'bottom', 'build', 'buildToggle', 'zoomctl', 'pauseBtn', 'pauseToggle', 'speedBtn', 'relBtn', 'alarm', 'msg', 'pactBar'];
new ResizeObserver(() => document.body.style.setProperty('--side', `${el('side').offsetWidth}px`)).observe(el('side'));

// Says once when a player (or a team) nears the share of land that wins, and once when a minute is left.
const NEAR_WIN = 0.15; // this far below winShare counts as near
function warnGoal() {
  const R = game.rules, me = game.human;
  if (game.phase !== 'play' || game.freeplay) return;
  const sides = game.teamsOn
    ? Array.from({ length: game.teamCount }, (_, t) => ({ key: t, mine: t === me.team, name: `${TEAM_NAMES[t]} team`, you: 'Your team', verb: 'holds', land: game.teamLand(t) }))
    : game.players.filter(p => p.alive && p.spawned).map(p => ({ key: p.id, mine: p === me, name: p.name, you: 'You', verb: 'hold', land: p.tiles }));
  const pct = s => Math.floor(s.land / game.landTiles * 100);
  const who = s => (s.mine ? `${s.you} ${s.verb}` : `${s.name} holds`);
  for (const s of sides) {
    if (s.land < game.landTiles * (R.winShare - NEAR_WIN) || goalSaid.has(s.key)) continue;
    goalSaid.add(s.key);
    showMsg(`${who(s)} ${pct(s)}% of the land. ${Math.round(R.winShare * 100)}% wins the match.`, 5);
  }
  if (R.matchTime - game.time <= 60 && !goalSaid.has('time')) {
    goalSaid.add('time');
    const top = sides.reduce((a, b) => (b.land > a.land ? b : a));
    showMsg(`One minute left, most land wins. ${who(top)} the most, ${pct(top)}%.`, 5);
  }
}

// Team games: a short toast when a teammate's send reaches you.
function watchSends() {
  const me = game.human;
  for (const t of game.transfers) if (t.to === me.id && t.from !== me.id) sendsSeen.add(t);
  for (const t of sendsSeen) {
    if (game.transfers.includes(t)) continue;
    sendsSeen.delete(t);
    showMsg(`${game.players[t.from].name} sent you ${fmt(t.troops)} troops`, 2.5);
  }
}

// Team games: the team result ends the match; a fallen player whose team plays on gets the "You're out" card once.
function teamTick() {
  const result = game.outcome();
  if (result) {
    if (!teamRecorded) { teamRecorded = true; showEnd(result); }
    else if (!teamOver) { teamOver = true; showMsg('One team is left standing.', 6); } // after Keep playing: no second card
    return;
  }
  if (game.human.spawned && !game.human.alive && !outShown) showOut();
}

// ---- loop ----

function frame(now) {
  const dt = Math.min(0.25, (now - last) / 1000 || 0);
  last = now;
  if (!paused && !ended) {
    // The tutorial's arrows step runs slowly: a first attack can be over in a second.
    acc += dt * (mode === 'menu' ? 2 : tutorial && tutorial.step === 4 ? 0.2 : speed);
    while (acc >= TICK) { game.step(); acc -= TICK; }
    game.human.peak = Math.max(game.human.peak, game.human.tiles);
    if (mode === 'menu') {
      if (game.winner()) load(game.players.filter(p => p.isBot).map(p => p.botType), false);
    } else {
      if (!tutorial) warnGoal();
      warnIncoming();
      if (game.teamsOn) watchSends();
    }
    if (tutorial) tutorialTick(dt);
    if ((saveIn -= dt) <= 0) saveMatch();
    if (mode === 'game' && !tutorial) {
      // While watching after being wiped out, only the final winner ends the match.
      if (game.teamsOn) teamTick();
      else {
        const result = watching ? (game.winner() ? 'lose' : null) : game.outcome();
        if (result) showEnd(result);
      }
    }
  }
  if (msgTimer > 0) { msgTimer -= dt; if (msgTimer <= 0) showMsg('', 0); }
  const inGame = mode === 'game';
  el('paused').hidden = !(inGame && paused && el('pause').hidden && el('how').hidden);
  el('pauseToggle').textContent = paused ? 'Resume' : 'Pause';
  el('pauseToggle').classList.toggle('on', paused);
  el('start').hidden = !(inGame && !tutorial && game.phase === 'start');
  if (inGame && game.phase === 'start') {
    el('start').textContent = `${document.body.classList.contains('touch') ? 'Tap' : 'Click'} ${game.human.spawned ? 'to move your start' : 'open land to place your start'}: ${Math.ceil(game.startLeft)}s`;
  }
  if (inGame && !tutorial) {
    // Phone: once play begins, ease to your start unless the player moved the camera during the start window.
    if (lastPhase === 'start' && game.phase === 'play' && document.body.classList.contains('phone') &&
        game.human.spawned && game.human.alive && !renderer.touched) renderer.easeToStart(game.human.spawnX, game.human.spawnY);
    lastPhase = game.phase;
  }
  renderer.armed = mode === 'game' ? armed : null;
  if (mode !== 'game' || !inGame || !armed) ghost = -1;
  if (mode !== 'game' || !inGame) touchTip = null;
  const ht = touchTip ? touchTip.tile : mouse.tile; // the tile under the mouse or a long press
  renderer.hoverTile = ghost >= 0 ? ghost : armed && mode === 'game' ? (mouse.tile >= 0 ? snapTile(armed, mouse.tile) : -1) : ht;
  renderer.hoverBld = mode === 'game' && inGame ? buildingNear(ht) : null;
  const placing = armed !== null && ghost >= 0 && mode === 'game' && inGame;
  document.body.classList.toggle('placing', placing);
  el('placeBar').hidden = !placing;
  if (placing) {
    const t = `Place ${BUILD_NAMES[armed]} ${fmt(game.price(game.human, armed))}`;
    if (el('placeOk').textContent !== t) el('placeOk').textContent = t;
  }
  if (inGame) { alarmTick(dt); pactTick(); } else el('pactBar').hidden = true;
  renderer.draw(dt);
  if (inGame) {
    updateHud(); updateTip();
    el('relBtn').hidden = !(game.rules.relations || game.teamsOn);
  } else { el('tip').hidden = true; }
  requestAnimationFrame(frame);
}

setShare(0.4);
setSpeed(1);
loadSetup();
renderSetup();
toMenu();
// First visit: show the tutorial, but only when storage works (and has no record of finishing it).
// Browsers under automation (navigator.webdriver) skip it so scripted tests find the menu.
{ const o = store.get(); if (o && !o.tutorialDone && !navigator.webdriver && store.set(o)) startTutorial(); }
requestAnimationFrame(frame);
