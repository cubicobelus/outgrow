// Every tunable number lives here. The constants are guesses meant to be refit
// as sims and play show what works.
const ECON = {
  capBase: 2000,       // max troops with no land
  capPerTile: 400,     // cap = capBase + capPerTile * tiles^capExp
  capExp: 0.75,        // below 1, so each extra tile adds less cap
  growthRate: 0.18,    // overall speed of troop growth
  growthShape: 1.5,    // growth peaks at troops = cap / (1 + growthShape), about 40% of cap
  growthSteep: 1.3,    // 1 = the plain hump; higher keeps the same peak but narrows it, so being off the sweet spot costs more
  tileCost: 20,        // troops spent to take one open plains tile
  defenseMult: 0.8,   // extra cost per owned tile = defenseMult * defender troops per tile * terrain mult
  sizePenalty: 0,      // attacking players costs x(1 + sizePenalty * attacker's share of all land)
  spreadFrac: 0.15,    // share of an attack's front taken each tick
  startTroopsFrac: 0.3,
  matchTime: 900,      // seconds; when time runs out the most land wins
  winShare: 0.8,       // or hold this share of the land to win early
  spawnRadius: 3,
  spawnTime: 8,        // seconds of starting window where everyone places a start
  spawnGap: 14,        // starts must be at least this many tiles apart
  contested: 1.3,      // open land touching a rival's border costs this many times more
  minIsland: 40,       // smaller islands are sunk when the map is made
  boatSpeed: 12,       // tiles per second
  maxBoats: 3,         // boats at sea per player
  maxFronts: 4,        // attacks (fronts) one player can have running at once
  // Standard rules since 2026-11-07, permanent since 2026-11-17 (the flags stay for test tools).
  freshGround: true,  // land just taken is thinly held: it defends weaker and fills in over freshTime
  freshTime: 20,       // seconds until a taken tile defends at full strength
  freshWeak: 0.3,      // a tile taken this instant defends with this share of the owner's troops per tile
  battleLuck: true,    // attacks on players roll luck every luckRound seconds: cost per tile x the roll
  luckRound: 2,        // seconds per battle round
  luckSpread: 0.35,    // how wild a roll can be (log-normal spread); the same for every fight
  // Gold and buildings (see notes/buildings-spec.md). With buildings false there is no gold, no ores and no buildings.
  buildings: true,     // master switch for gold, ores and the five buildings
  goldBase: 2,         // gold per second for every living player
  goldPerTile: 0.1,    // plus this x tiles^goldExp per second
  goldExp: 0.75,       // land income grows slower than land
  cityGold: 3,         // gold per second from each finished City
  mineGold: 10,        // gold per second from each finished Mine
  portGold: 4,         // gold per second from each finished Port
  portTrade: 1,        // plus this per second for every other finished port (anyone's) on the same sea...
  portTradeMax: 6,     // ...counting at most this many
  priceCity: 500,      // base price of a City
  priceFort: 400,      // base price of a Fort
  priceMine: 400,      // base price of a Mine
  pricePort: 600,      // base price of a Port
  priceSiege: 500,     // base price of a Siege camp (800 until 2026-11-25: too dear to count)
  priceGrowth: 1.5,    // each copy of a kind you own makes the next one cost x this
  siegeGrowth: 1.25,   // Siege camps are used up, so their price grows per camp bought this match
  gapAny: 3,           // minimum tiles between any two buildings, any kind or owner (markers merged when touching)
  gapBarracks: 6,      // minimum tiles between two Barracks (any owner)
  gapCity: 8,          // minimum tiles between two Cities (any owner)
  gapFort: 10,         // minimum tiles between two Forts
  gapMine: 0,          // Mines go on ore, which is spread already
  gapPort: 8,          // minimum tiles between two Ports
  gapSiege: 6,         // minimum tiles between two Siege camps
  siegeNear: 3,        // a Siege camp must be within this many tiles of enemy land
  seaMin: 30,          // water bodies smaller than this many tiles are lakes: no Port, no ship
  buildTime: 5,        // seconds to finish any building
  freshBuild: 2,       // a building on land taken in the last freshTime seconds takes this many times longer (was: not allowed)
  priceBarracks: 500,  // gold for the first Barracks
  barracksRate: 0.003, // each finished Barracks adds this share of the owner's cap in troops per second (never past the cap)
  cityCap: 0.06,       // each finished City raises the owner's troop cap by this share
  fortRadius: 5,       // tiles around a Fort whose owner's land is a wall: all of it costs attackers...
  fortBoost: 4,        // ...x (1 + this)...
  fortHold: true,      // ...and falls that many times slower, so an attack bends round it instead of rolling through (false = cost only)
  // Capital (see outgrow-context/notes/capital-design.md): one free building per player, placed when the start window ends. Only with buildings on.
  capital: true,       // Capital rule: set false to switch every capital effect off
  capitalCap: 0.10,    // the held Capital raises the owner's troop cap by this share (adds to cityCap)
  capitalGold: 5,      // gold per second from the held Capital
  capitalGuard: 3,     // owned tiles this close to the Capital cost attackers more...
  capitalBoost: 0.6,   // ...x (1 + this)
  capitalLoss: 0.25,   // share of the owner's troops lost when the Capital is taken
  capitalSteal: 0.5,   // share of the old owner's gold the taker steals
  capitalRefound: 60,  // seconds after a loss until a new Capital is founded (on a City if any)
  siegeTime: 30,       // seconds a Siege camp stays active once built (20 until 2026-11-25)
  siegeRadius: 6,      // enemy tiles this close to a Siege camp defend as fresh ground against its owner
  siegeFort: 2,        // Forts within siegeRadius + this give no boost against an active siege's owner
  portRange: 35,       // a Port ship hunts boats this many tiles from its Port
  shipSpeed: 16,       // tiles per second
  portDps: 0.06,       // troops per second taken from a boat, as a share of the Port owner's cap
  shipReach: 2,        // a ship damages a boat within this many tiles
  portGuard: true,     // P53: warships guard nearby coast and fight each other (false = old behaviour, for sims)
  guardReach: 6,       // an enemy boat landing within this many tiles of an afloat hostile warship is sunk
  shipHp: 100,         // warship health
  shipDps: 12,         // health per second one warship takes off another within shipFight
  shipFight: 3,        // tiles: warships this close fight
  shipHome: 1.5,       // damage multiplier for a warship within portRange of its own Port (defenders favoured)
  shipHeal: 5,         // health per second regained while at its home tile with no target
  shipRespawn: 30,     // seconds until a sunk warship is back at its Port with full health
  orePerLand: 450,     // one ore spot per this many land tiles (hills and mountains only)
  oreGap: 12,          // ore spots are at least this many tiles apart
  // Relations (see notes/relations-design.md). Standing between two players runs -100..100; with relations false it never moves.
  relations: false,    // Diplomacy rule (off by default; the setup card sets it): standing, friend trade, bots sparing friends
  relBase: 10,         // every pair starts here
  relDrift: 0.2,       // per second, a pair that shares no border moves toward relBase by this much
  relRipple: 0.33,     // share of relHit passed on to third parties (friends of the victim, enemies of the victim)
  relQuiet: 15,        // seconds without troops sent between two neighbours before their standing starts to grow
  relPeace: 1,       // standing gained per second on a quiet shared border (half of this below 0)
  relHit: 15,          // standing lost when one side opens an attack on the other
  relFight: 1,         // standing lost per second while an attack between them runs
  relTrade: 1,         // gold per second for each Friendly neighbour...
  relTradeMax: 3,      // ...counting at most this many
  relTradeCap: 0.04,   // and this share more troop cap for each of them (P49: gold alone changed no bot wins)
  relFriend: 40,       // standing of Friendly (friends trade and bots spare them)
  relClose: 75,        // standing of Close
  relWar: -50,         // standing of War or worse
  // Alliances (Diplomacy only, between the human and bots): a friendly neighbour offers one, and neither can attack the other while it lasts.
  alliances: true,
  allyMax: 2,          // alliances you can hold at once
  allyOffer: 15,       // seconds an offer stays open
  allyAgain: 120,      // seconds before the same bot asks again after a no, no answer or a break
  allyNotice: 10,      // a broken alliance still holds for this many seconds, whoever broke it
  allyBig: 0.35,       // with this share of the land or more you get no new offers...
  allyFear: 0.5,       // ...and with this much your allies leave
  allyCost: 3,         // breaking one yourself costs standing like this many attacks, with the ripple to its friends
  teamNetGold: 0.10,   // team games: share more gold for each teammate in your touching group (see teamNetMax)
  teamNetCap: 0.04,    // ...and this share more troop cap for each of them
  teamNetMax: 3,       // ...counting at most this many teammates (a group is teammates whose land touches in a chain)
  teamNear: 1,         // team games, start score: points per tile closer to the nearest teammate's start (out of 40)
  teamFar: 0.5,        // ...and per tile farther from the nearest enemy start (up to 40)
  sendDelay: 2,        // seconds a troop send to a teammate takes to arrive
  maxSends: 2,         // sends one player may have in flight at once
};

// Terrain ids index this table. Water cannot be taken. mult raises the cost of a tile and
// slows attacks through it, so armies flow through plains and grind through mountains.
const TERRAIN = [
  { name: 'Water',     mult: Infinity, color: [38, 70, 110] },
  { name: 'Plains',    mult: 1,        color: [150, 178, 104] },
  { name: 'Forest',    mult: 1.5,      color: [92, 132, 78] },
  { name: 'Hills',     mult: 2,        color: [146, 120, 86] },
  { name: 'Mountains', mult: 3,        color: [140, 136, 132] },
  { name: 'Desert',    mult: 1,        color: [214, 192, 134] },  // plays like plains (for now)
  { name: 'Tundra',    mult: 1.5,      color: [184, 196, 190] },  // plays like forest (for now)
];
const WATER = 0, PLAINS = 1, FOREST = 2, HILLS = 3, MOUNTAINS = 4, DESERT = 5, TUNDRA = 6;

function maxTroops(tiles) {
  return ECON.capBase + ECON.capPerTile * Math.pow(tiles, ECON.capExp);
}

// Hump shaped: slow when nearly empty, fastest around 40% of cap, zero at cap. growthSteep raises the
// hump to a power relative to its peak, so the peak keeps its place and height and only the sides drop.
function growthPerSec(troops, cap) {
  if (troops >= cap) return 0;
  const t = Math.max(troops, cap * 0.01);
  const plain = ECON.growthRate * t * Math.pow(1 - troops / cap, ECON.growthShape);
  if (ECON.growthSteep === 1) return plain;
  const at = 1 / (1 + ECON.growthShape);
  const peak = ECON.growthRate * at * cap * Math.pow(1 - at, ECON.growthShape);
  return peak * Math.pow(plain / peak, ECON.growthSteep);
}
