// Keeps an unfinished match in the browser's localStorage, so closing the tab does not lose it.
// The terrain is made again from the map id and seed; everything else in the Game is written out as it is.

const SAVE_KEY = 'outgrow.save';
const SAVE_VERSION = 2; // raise it when Game or its players, attacks, boats or buildings change shape: older saves are then dropped
// Made again on load: the terrain, the random source (its state is kept) and the scratch space of the searches.
const SAVE_SKIP = ['map', 'rand', 'seaId', 'seaSize', 'bfsPrev', 'bfsMark', 'bfsStamp'];
const SAVE_ARRAYS = { Int16Array, Float32Array, Float64Array, Int32Array, Uint8Array };

// Turns an object graph into JSON-safe data. Shared objects stay shared and keep their order. A value is itself when JSON can
// hold it, ['undefined'], ['NaN'], ['Infinity'] or ['-Infinity'], or [n], the nth object in the table.
function packGraph(root) {
  const ids = new Map(), table = [];
  const val = v => {
    if (v === undefined) return ['undefined'];
    if (typeof v === 'number') return Number.isFinite(v) ? v : [String(v)];
    if (v === null || typeof v !== 'object') { if (typeof v === 'function') throw new Error('cannot save a function'); return v; }
    if (ids.has(v)) return [ids.get(v)];
    const n = table.length, kind = Object.prototype.toString.call(v).slice(8, -1);
    ids.set(v, n); table.push(null);
    if (SAVE_ARRAYS[kind]) {
      const b = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      let s = '';
      for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192));
      table[n] = [kind, btoa(s)];
    } else if (kind === 'Array') table[n] = [kind, v.map(val)];
    else if (kind === 'Set') table[n] = [kind, [...v].map(val)];
    else if (kind === 'Map') table[n] = [kind, [...v].flat().map(val)];
    else if (kind === 'Object') table[n] = [kind, Object.keys(v), Object.values(v).map(val)];
    else throw new Error('cannot save a ' + kind);
    return [n];
  };
  val(root);
  return table;
}

function unpackGraph(table) {
  const made = table.map(([kind, data]) => {
    if (kind === 'Array') return [];
    if (kind === 'Set') return new Set();
    if (kind === 'Map') return new Map();
    if (kind === 'Object') return {};
    const s = atob(data), b = new Uint8Array(s.length);
    for (let i = 0; i < b.length; i++) b[i] = s.charCodeAt(i);
    return new SAVE_ARRAYS[kind](b.buffer);
  });
  const val = v => (!Array.isArray(v) ? v : typeof v[0] === 'number' ? made[v[0]] : v[0] === 'undefined' ? undefined : Number(v[0]));
  table.forEach(([kind, a, b], n) => {
    const o = made[n];
    if (kind === 'Array') for (const v of a) o.push(val(v));
    else if (kind === 'Set') for (const v of a) o.add(val(v));
    else if (kind === 'Map') for (let i = 0; i < a.length; i += 2) o.set(val(a[i]), val(a[i + 1]));
    else if (kind === 'Object') a.forEach((k, i) => { o[k] = val(b[i]); });
  });
  return made[0];
}

// page: what the page itself remembers about the match (speed, camera, warnings already given).
function packGame(game, page = {}) {
  const fields = {};
  for (const k of Object.keys(game)) if (!SAVE_SKIP.includes(k)) fields[k] = game[k];
  return { v: SAVE_VERSION, mapId: game.mapId, seed: game.seed, name: game.mapName, time: game.time, rand: game.rand.state(), data: packGraph({ fields, page }) };
}

// Returns { game, page }; throws when the save does not fit this version of the game.
function unpackGame(s) {
  if (!s || s.v !== SAVE_VERSION) throw new Error('save from another version');
  const { fields, page } = unpackGraph(s.data);
  const map = s.mapId === 'generated' ? generateMap(fields.w, fields.h, s.seed) : loadWorldMap(s.mapId);
  let land = 0;
  for (const t of map.terrain) if (t !== WATER) land++;
  if (map.w !== fields.w || map.h !== fields.h || land !== fields.landTiles) throw new Error('the map has changed');
  const game = Object.assign(Object.create(Game.prototype), fields), n = map.w * map.h;
  game.rules = Object.assign({}, ECON, fields.rules);
  Object.assign(game, { map, rand: mulberry32(s.rand), seaId: null, seaSize: [], bfsPrev: new Int32Array(n), bfsMark: new Int32Array(n), bfsStamp: 0 });
  return { game, page };
}

const matchSave = {
  read() { try { const s = JSON.parse(localStorage.getItem(SAVE_KEY)); return s && s.v === SAVE_VERSION ? s : null; } catch (e) { return null; } },
  write(game, page) { try { localStorage.setItem(SAVE_KEY, JSON.stringify(packGame(game, page))); return true; } catch (e) { return false; } },
  clear() { try { localStorage.removeItem(SAVE_KEY); } catch (e) { /* no storage */ } },
};
