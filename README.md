# Outgrow

A territory-control strategy game in your browser. Start from a small patch of land, send troops to claim more,
and outgrow rival bots on a generated or real-world map. Plain HTML and JavaScript on a canvas, no build step,
no dependencies.

![A match on the Europe map: bots of every level spreading out from their starts](docs/screenshot.png)

## Play

**[Play in your browser](https://cubicobelus.github.io/outgrow/)**: nothing to download or install.

To run it offline, download the repo and open `index.html` in a browser.

The game keeps your lifetime stats and whether you finished the tutorial in your browser's local storage. Nothing is sent anywhere, and **Reset stats** (on the Stats screen) clears it.

## How it works

- **Troops** grow over time, but only up to your **cap**, which rises with the land you hold. Growth is fastest
  around 40% of your cap and stops at the cap, so sitting full wastes time.
- **Click** open land or a neighbour's land to send the chosen share of your troops (**1** to **5**, or the buttons
  at the bottom). An attack spreads along your shared border until its troops run out; its troops show on the map.
- **Boats:** click land you can only reach across water to send your troops by boat. Up to 3 at sea at once.
- Open plains and desert are cheapest and fastest. Forest and tundra, then hills, then mountains cost more, slow attacks down and help defenders.
  Open land next to a rival costs extra, and land someone owns costs more the more troops they hold per tile.
- **Gold and buildings:** your land earns gold. Spend it on a **City** (more troop cap and gold), **Fort** (your land nearby costs attackers more),
  **Mine** (gold, only on ore gems), **Port** (gold, more with other ports on the same sea; its ship wears down enemy boats) or **Siege** camp (enemy land nearby defends weakly for a while), or **Barracks** (**B**) to add troops every second, never past your cap.
- **Capital:** every player gets a free **Capital** (a star) on their start: +10% troop cap, +5 gold/s, and land within 3 tiles defends like a Fort. If it is taken the owner loses 25% of their troops and half their gold goes to the taker; a new one is founded after a minute.
- **Diplomacy (optional rule, off by default):** you have a standing from -100 to 100 with every player, shown as a bar on the leaderboard. It grows on a quiet shared border, drops when either side attacks, and friends of someone you attack think less of you. Friendly neighbours trade you gold and bots mostly leave them alone (hover a player on the board or the map to see your relation; other players' trade routes are drawn faintly).
  Pick one in the build bar (**C F M P S**), then click your own land; land you took in the last 20 seconds is too fresh.
  Each copy of a building costs more than the last. A Fort or Siege camp is lost if its tile is taken; the others change hands with it.
  **Esc** or a right click cancels.
- **Scroll** or pinch to zoom and drag to move the map. **Space** pauses, **Esc** opens the menu. 1x, 2x and 4x change the speed.
- From the main menu you pick how many bots of each level to face (up to 19), and a map. A match lasts 15 minutes.

You win by holding 80% of the land or outlasting every rival. Otherwise, when the clock runs out,
whoever holds the most land wins.

Each match opens with an 8 second starting window: click to place your start (click again to move it) while
the bots drop in theirs. Starts must be at least 14 tiles apart.

The rivals (about 7 to 19, more on bigger maps) come in four levels: **Easy**, **Medium**, **Hard** and **Expert**. They all play by the same rules
as you. Easy blunders often, Medium picks on weaker neighbours, Hard plays patiently, and Expert grabs land fast and
only attacks when it pays.

## Maps

- **Generated**: new terrain every match.
- **Random**: one of the real maps, picked when you press Play.
- **50 real-world maps** built from Natural Earth data: the World and every continent, regions such as Scandinavia,
  the Caucasus, the Andes or the Gulf of Mexico, and island maps such as Hawaii, Japan and New Zealand.
  Terrain follows the real land: mountain ranges, deserts, tundra in the far north and south, rainforest in the
  Amazon and Congo, and green river valleys through the deserts.

Bigger maps bring more rivals: about one player per 1,650 land tiles, from 2 to 20. Search and region filters in the
map picker help find one.

## Tests

Run `node test/smoke.js` before pushing. It needs only Node (no install step) and takes a few seconds:
it checks that every script loads, bots-only games run and finish, results are repeatable, every real-world map plays, and a human attack works.

## Credits

Real-world maps are made with [Natural Earth](https://www.naturalearthdata.com/) data, which is in the public domain.

## License

MIT, see [LICENSE](LICENSE).
