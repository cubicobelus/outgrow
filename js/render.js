// Drawing: the map is painted one pixel per tile into a small canvas, then scaled up.

// Team games: each team's colour (the leaderboard square and the end graph) and name. Team 0 is always yours.
const TEAM_COLORS = ['#4da3ff', '#ff5c5c', '#4cd07d', '#ffc94d'];
const TEAM_NAMES = ['Blue', 'Red', 'Green', 'Gold'];
const phoneStartTiles = 60; // phone: tiles across the free area's shorter side after the ease to your start

class Renderer {
  constructor(canvas, game) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.game = game;
    this.tileCanvas = document.createElement('canvas');
    this.tileCanvas.width = game.w;
    this.tileCanvas.height = game.h;
    this.tctx = this.tileCanvas.getContext('2d');
    this.image = this.tctx.createImageData(game.w, game.h);
    this.fading = new Set();        // fresh tiles still filling in (fresh ground rule), repainted as they fade
    this.fadeAt = 0;
    for (let i = 0; i < game.w * game.h; i++) this.paintTile(i);
    this.view = { x: 0, y: 0, scale: 1 };
    this.cam = { zoom: 1, cx: game.w / 2, cy: game.h / 2 }; // zoom 1 = whole map fits
    this.goal = null;               // zoom the wheel is easing towards: { zoom, sx, sy }
    this.free = null;               // phone: the part of the screen not under the HUD or bottom bars (CSS px, viewport)
    this.touched = false;           // the player has zoomed or panned this match
    this.ease = null;               // the one-off camera ease to the start (phone)
    this.sized = false;
    this.threats = [];              // attacks and boats heading for the human: { x, left: seconds its rings still show }
    this.covered = [];              // screen boxes of the panels, which the edge arrows stay clear of
    this.arrows = new WeakMap();    // attack -> its front arrows, refreshed a few times a second
  }

  paintTile(i) {
    const g = this.game, d = this.image.data, o = g.owner[i];
    let c = TERRAIN[g.map.terrain[i]].color;
    if (o !== NEUTRAL) {
      // Land is mostly its owner's colour with a little terrain showing through; borders are darker.
      const pc = g.players[o].color;
      if (g.teamsOn ? this.teamEdge(i, o) : g.isBorder(i)) c = [pc[0] * 0.5, pc[1] * 0.5, pc[2] * 0.5];
      else {
        c = [pc[0] * 0.72 + c[0] * 0.28, pc[1] * 0.72 + c[1] * 0.28, pc[2] * 0.72 + c[2] * 0.28];
        // Team games: a softer seam where teammates' land meets, so each player's land still shows.
        if (g.teamsOn && g.isBorder(i)) c = [c[0] * 0.72, c[1] * 0.72, c[2] * 0.72];
      }
      // Fresh ground shows a little paler and fills in to full colour as it firms up.
      const f = g.freshness(i);
      if (f < 1) {
        const a = 0.2 * (1 - f) / (1 - g.rules.freshWeak);
        c = [c[0] + (235 - c[0]) * a, c[1] + (235 - c[1]) * a, c[2] + (235 - c[2]) * a];
        this.fading.add(i);
      }
    }
    d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2]; d[i * 4 + 3] = 255;
  }

  // Team games: a tile is on the edge of its team's land when a 4-neighbour is not its own team's land.
  teamEdge(i, o) {
    const g = this.game, n = g.neighbors(i);
    if (n.length < 4) return true;
    const t = g.players[o].team;
    for (const j of n) { const q = g.owner[j]; if (q === NEUTRAL || g.players[q].team !== t) return true; }
    return false;
  }

  isPhone() { return document.body.classList.contains('phone'); }

  setFree(rect) { this.free = rect; }

  // The part of the screen the map should fit in, in CSS pixels (viewport coordinates): the whole canvas on a
  // desktop, the gap between the top row and the bottom rows on a phone.
  freeArea() {
    if (this.isPhone() && this.free) return this.free;
    const r = this.canvas.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  // Centre of the free area in canvas pixels.
  centrePx() {
    if (!this.isPhone() || !this.free) return { x: this.canvas.width / 2, y: this.canvas.height / 2 };
    const r = this.canvas.getBoundingClientRect(), f = this.free;
    return { x: (f.x - r.left + f.w / 2) * this.dpr, y: (f.y - r.top + f.h / 2) * this.dpr };
  }

  resize() {
    // On a phone a resize or rotation keeps the CSS pixels per tile and the map point at the free area's centre.
    const keep = this.isPhone() && this.sized && this.fit ? this.view.scale / this.dpr : 0;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
    if (this.isPhone() && this.free) {
      this.fit = Math.min(this.free.w * this.dpr / this.game.w, this.free.h * this.dpr / this.game.h);
    } else {
      this.fit = Math.min(this.canvas.width / this.game.w, this.canvas.height / this.game.h);
    }
    if (keep) this.cam.zoom = keep * this.dpr / this.fit;
    this.sized = true;
    this.updateView();
  }

  // Zoom 1 fits the whole map. A little further out leaves room around it; the closest view puts
  // one tile at about 64 CSS pixels.
  clampZoom(z) { return Math.max(0.7, Math.min(64 * this.dpr / this.fit, z)); }

  updateView() {
    const c = this.cam, g = this.game;
    c.zoom = this.clampZoom(c.zoom);
    const scale = this.fit * c.zoom;
    // The view's centre may go anywhere on the map, so any tile can be dragged out from under the panels.
    c.cx = Math.max(0, Math.min(g.w, c.cx));
    c.cy = Math.max(0, Math.min(g.h, c.cy));
    const m = this.centrePx();
    this.view = { scale, x: m.x - c.cx * scale, y: m.y - c.cy * scale };
  }

  // Sets the zoom, keeping the map point under screen position (sx, sy) in canvas pixels in place.
  applyZoom(sx, sy, zoom) {
    const tx = (sx - this.view.x) / this.view.scale, ty = (sy - this.view.y) / this.view.scale;
    this.cam.zoom = zoom;
    this.updateView();
    this.cam.cx += tx - (sx - this.view.x) / this.view.scale;
    this.cam.cy += ty - (sy - this.view.y) / this.view.scale;
    this.updateView();
  }

  // Zooms by `factor` about the cursor. A wheel or button eases there (`smooth`); a pinch follows the fingers.
  zoomAt(clientX, clientY, factor, smooth) {
    const r = this.canvas.getBoundingClientRect();
    const sx = (clientX - r.left) * this.dpr, sy = (clientY - r.top) * this.dpr;
    this.userCam();
    if (!smooth) { this.goal = null; this.applyZoom(sx, sy, this.clampZoom(this.cam.zoom * factor)); return; }
    this.goal = { zoom: this.clampZoom((this.goal ? this.goal.zoom : this.cam.zoom) * factor), sx, sy };
  }

  zoomCentre(factor) {
    const f = this.freeArea();
    this.zoomAt(f.x + f.w / 2, f.y + f.h / 2, factor, true);
  }

  // Whole map back in view.
  fitAll() {
    this.userCam();
    this.goal = null;
    this.cam.zoom = 1; this.cam.cx = this.game.w / 2; this.cam.cy = this.game.h / 2;
    this.updateView();
  }

  // The player moved the camera: a pending start ease is dropped, and none will run later this match.
  userCam() { this.touched = true; this.ease = null; }

  // Phone: eases once to the start tile with phoneStartTiles tiles across the free area's shorter side.
  easeToStart(x, y) {
    const f = this.freeArea(), css = Math.min(f.w, f.h) / phoneStartTiles;
    this.goal = null;
    this.ease = { t: 0, cx0: this.cam.cx, cy0: this.cam.cy, z0: this.cam.zoom, cx1: x + 0.5, cy1: y + 0.5,
      z1: this.clampZoom(css * this.dpr / this.fit) };
  }

  stepEase(dt) {
    const e = this.ease;
    if (!e) return;
    e.t = Math.min(1, e.t + dt / 0.6);
    const k = e.t * e.t * (3 - 2 * e.t);
    this.cam.cx = e.cx0 + (e.cx1 - e.cx0) * k;
    this.cam.cy = e.cy0 + (e.cy1 - e.cy0) * k;
    this.cam.zoom = e.z0 * Math.pow(e.z1 / e.z0, k);
    this.updateView();
    if (e.t >= 1) this.ease = null;
  }

  stepZoom(dt) {
    this.stepEase(dt);
    const gl = this.goal;
    if (!gl) return;
    const z = this.cam.zoom, k = 1 - Math.exp(-dt * 14);
    if (Math.abs(gl.zoom - z) < z * 0.004) { this.applyZoom(gl.sx, gl.sy, gl.zoom); this.goal = null; return; }
    this.applyZoom(gl.sx, gl.sy, z + (gl.zoom - z) * k);
  }

  panBy(dx, dy) {
    this.userCam();
    this.cam.cx -= dx * this.dpr / this.view.scale;
    this.cam.cy -= dy * this.dpr / this.view.scale;
    this.updateView();
  }

  // Screen (CSS pixels) to tile index, or -1 outside the map.
  tileAt(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect(), dpr = this.canvas.width / r.width;
    const x = Math.floor(((clientX - r.left) * dpr - this.view.x) / this.view.scale);
    const y = Math.floor(((clientY - r.top) * dpr - this.view.y) / this.view.scale);
    if (x < 0 || y < 0 || x >= this.game.w || y >= this.game.h) return -1;
    return y * this.game.w + x;
  }

  draw(dt = 0.016) {
    this.stepZoom(dt);
    const g = this.game, ctx = this.ctx, v = this.view;
    // Fresh tiles fade back to full colour; repainted a few times a second.
    if (this.fading.size && performance.now() - this.fadeAt > 200) {
      this.fadeAt = performance.now();
      const list = [...this.fading];
      this.fading.clear();
      for (const i of list) g.dirty.add(i);
    }
    if (g.dirty.size) {
      for (const i of g.dirty) this.paintTile(i);
      g.dirty.clear();
      this.tctx.putImageData(this.image, 0, 0);
    } else if (!this.painted) {
      this.tctx.putImageData(this.image, 0, 0);
    }
    this.painted = true;
    ctx.fillStyle = '#1d3350';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.tileCanvas, v.x, v.y, g.w * v.scale, g.h * v.scale);
    this.drawLabels();
  }

  drawLabels() {
    const g = this.game, ctx = this.ctx, v = this.view;
    // Building markers first, so player names and troop counts always read on top of them.
    this.drawBuildings();
    if (g.phase === 'start') {
      // Show the no-go zone around other starts while everyone is placing.
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 6]);
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      for (const p of g.players) {
        if (!p.spawned || p === g.human) continue;
        ctx.beginPath();
        ctx.arc(v.x + (p.spawnX + 0.5) * v.scale, v.y + (p.spawnY + 0.5) * v.scale, g.rules.spawnGap * v.scale, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const l of this.labels()) {
      const p = g.players[l.owner];
      const size = Math.max(10, Math.min(36, Math.sqrt(l.size) * v.scale * 0.35)) * (l.main ? 1 : 0.8);
      const x = v.x + (l.x + 0.5) * v.scale, y = v.y + (l.y + 0.5) * v.scale;
      ctx.font = `600 ${size}px system-ui, sans-serif`;
      ctx.lineWidth = size / 4;
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.fillStyle = '#fff';
      if (!l.main) { this.nameLabel(p, x, y); continue; }
      this.nameLabel(p, x, y - size * 0.55);
      ctx.font = `${size * 0.8}px system-ui, sans-serif`;
      ctx.strokeText(fmt(p.troops), x, y + size * 0.45);
      ctx.fillText(fmt(p.troops), x, y + size * 0.45);
    }
    this.drawClashes();
    this.drawAttacks();
    this.drawTransfers();
    this.drawBoats();
    this.drawBuildOverlay();
    this.drawThreats();
  }

  // A player's name centred at (x, y).
  nameLabel(p, x, y) {
    this.ctx.strokeText(p.name, x, y); this.ctx.fillText(p.name, x, y);
  }

  // Troop sends between teammates in flight: an arrow from the sender's border toward the receiver's land,
  // with a pill of the troops moving along it over the send delay.
  drawTransfers() {
    const g = this.game, ctx = this.ctx, v = this.view, k = this.dpr;
    if (!g.teamsOn || !g.transfers.length) return;
    const px = x => v.x + (x + 0.5) * v.scale, py = y => v.y + (y + 0.5) * v.scale;
    for (const t of g.transfers) {
      const mine = t.from === g.human.id, f = Math.max(0, Math.min(1, 1 - (t.at - g.time) / g.rules.sendDelay));
      const ax = px(t.x), ay = py(t.y), bx = px(t.tx), by = py(t.ty);
      const ang = Math.atan2(by - ay, bx - ax), c = g.players[t.from].color;
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = 5 * k;
      const head = (x, y) => { ctx.moveTo(x - Math.cos(ang - 0.5) * 9 * k, y - Math.sin(ang - 0.5) * 9 * k); ctx.lineTo(x, y); ctx.lineTo(x - Math.cos(ang + 0.5) * 9 * k, y - Math.sin(ang + 0.5) * 9 * k); };
      for (const [col, w] of [['rgba(0,0,0,0.55)', 5 * k], [mine ? '#ffd54a' : `rgb(${c})`, 2.5 * k]]) {
        ctx.strokeStyle = col; ctx.lineWidth = w;
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); head(bx, by); ctx.stroke();
      }
      ctx.lineCap = 'butt';
      this.pill(ax + (bx - ax) * f, ay + (by - ay) * f, fmt(t.troops), c, false, mine);
    }
  }

  // Everything the buildings add to the map: ore gems, siege rings, icons with build rings, port ships, splashes.
  // Building marker size in canvas pixels: readable at every zoom, never bigger than ~30 px.
  iconSize() {
    const small = document.body.classList.contains('phone') ? 11 : 16; // phones: a small map, so smaller markers
    return Math.max(small * this.dpr, Math.min(30 * this.dpr, this.view.scale * 1.2));
  }

  drawBuildings() {
    const g = this.game, ctx = this.ctx, v = this.view, k = this.dpr;
    if (!g.rules.buildings) return;
    const W = this.canvas.width, H = this.canvas.height, pulse = 0.5 + 0.5 * Math.sin(performance.now() / 350);
    const sx = t => v.x + (t % g.w + 0.5) * v.scale, sy = t => v.y + (Math.floor(t / g.w) + 0.5) * v.scale;
    const on = (x, y, m) => x > -m && y > -m && x < W + m && y < H + m;
    // Ore spots with no mine: a small gold-grey gem, subtle at every zoom.
    const gem = Math.max(6 * k, Math.min(13 * k, v.scale * 0.6));
    for (const t of g.ores) {
      if (g.buildingAt(t)) continue;
      const x = sx(t), y = sy(t);
      if (on(x, y, 20)) drawBuildingIcon(ctx, 'mine', x, y, gem, [200, 186, 120], 0.8, true);
    }
    // Active siege camps: a softly pulsing ring of their radius in the owner's colour.
    for (const b of g.buildings) {
      if (b.kind !== 'siege' || !b.done || b.until <= g.time) continue;
      const x = sx(b.tile), y = sy(b.tile), r = g.rules.siegeRadius * v.scale, c = g.players[b.owner].color;
      if (!on(x, y, r)) continue;
      // A dark ring under a dashed light one reads on every colour; the dashes creep round slowly.
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 255, 255, ${0.05 + 0.04 * pulse})`; ctx.fill();
      ctx.strokeStyle = 'rgba(10, 14, 22, 0.55)'; ctx.lineWidth = 4 * k; ctx.stroke();
      ctx.setLineDash([7 * k, 5 * k]); ctx.lineDashOffset = -performance.now() / 60;
      ctx.strokeStyle = `rgba(255, 245, 220, ${0.6 + 0.35 * pulse})`; ctx.lineWidth = 2 * k; ctx.stroke();
      ctx.setLineDash([]); ctx.lineDashOffset = 0;
    }
    this.drawTrade();
    this.drawHoverRange();
    const size = this.iconSize();
    for (const b of g.buildings) {
      const x = sx(b.tile), y = sy(b.tile);
      if (!on(x, y, 40)) continue;
      const c = g.players[b.owner].color;
      // While it goes up: dimmer, and the rim fills clockwise.
      const f = b.done ? undefined : Math.max(0, Math.min(1, 1 - (b.doneAt - g.time) / g.rules.buildTime));
      // A Capital is at most half as wide as its nation on screen (a fresh start seen from far out), down to 7 px.
      let bs = size;
      if (b.kind === 'capital') {
        const t = g.players[b.owner].tiles;
        bs = Math.min(size * capScale(t), Math.max(7 * k, Math.sqrt(t) * v.scale * 0.5));
      }
      drawBuildingIcon(ctx, b.kind, x, y, bs, c, b.done ? 1 : 0.75, false, f);
    }
    this.drawIncome();
    // Port ships: an owner-coloured hull with a dark outline, facing the way they last moved, with a short fading
    // wake while moving. A ship wearing down a boat fires small tracers at it, and the boat shows hit puffs.
    this.shipDir = this.shipDir || new WeakMap();
    const tnow = performance.now();
    for (const b of g.buildings) {
      const s = b.ship;
      if (!s) continue;
      if (s.downUntil !== undefined && s.downUntil !== null) {
        // Ship down: no hull, a small dim ring round the Port that fills as it comes back.
        const px = sx(b.tile), py = sy(b.tile);
        if (on(px, py, 30)) {
          // Outside the Port marker (whose half-diagonal is about 0.75 of its size), so the ring is not hidden behind it.
          const f = Math.max(0, Math.min(1, 1 - (s.downUntil - g.time) / g.rules.shipRespawn)), rr = this.iconSize() * 0.75 + 3 * k;
          ctx.lineWidth = 2.5 * k;
          ctx.strokeStyle = 'rgba(14, 18, 26, 0.45)'; ctx.beginPath(); ctx.arc(px, py, rr, 0, Math.PI * 2); ctx.stroke();
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)'; ctx.beginPath(); ctx.arc(px, py, rr, -Math.PI / 2, -Math.PI / 2 + f * Math.PI * 2); ctx.stroke();
        }
        continue;
      }
      const last = this.shipDir.get(s) || { x: s.x, y: s.y, a: 0, trail: [] };
      if (Math.hypot(s.x - last.x, s.y - last.y) > 0.01) {
        last.a = Math.atan2(s.y - last.y, s.x - last.x); last.x = s.x; last.y = s.y;
        last.trail.push({ x: s.x, y: s.y, t: tnow });
      }
      while (last.trail.length && tnow - last.trail[0].t > 700) last.trail.shift();
      this.shipDir.set(s, last);
      const x = v.x + (s.x + 0.5) * v.scale, y = v.y + (s.y + 0.5) * v.scale;
      if (!on(x, y, 30)) continue;
      const col = g.players[b.owner].color, L = Math.max(5 * k, Math.min(12 * k, v.scale * 0.55));
      // Wake: a thin white trail behind, fading over 0.7 s.
      ctx.lineCap = 'round'; ctx.lineWidth = Math.max(1.5 * k, L * 0.25);
      for (let q = 1; q < last.trail.length; q++) {
        const p0 = last.trail[q - 1], p1 = last.trail[q], al = 0.45 * (1 - (tnow - p1.t) / 700);
        if (al <= 0) continue;
        ctx.strokeStyle = `rgba(235, 245, 255, ${al})`;
        ctx.beginPath(); ctx.moveTo(v.x + (p0.x + 0.5) * v.scale, v.y + (p0.y + 0.5) * v.scale); ctx.lineTo(v.x + (p1.x + 0.5) * v.scale, v.y + (p1.y + 0.5) * v.scale); ctx.stroke();
      }
      ctx.lineCap = 'butt';
      ctx.save();
      ctx.translate(x, y); ctx.rotate(last.a); ctx.scale(L, L);
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(-1, -0.45); ctx.lineTo(0.6, -0.45); ctx.lineTo(1.1, 0); ctx.lineTo(0.6, 0.45); ctx.lineTo(-1, 0.45); ctx.closePath();
      ctx.fillStyle = `rgb(${col.map(Math.round)})`; ctx.strokeStyle = 'rgba(14, 18, 26, 0.95)'; ctx.lineWidth = 0.2;
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = 'rgba(14, 18, 26, 0.75)';
      ctx.fillRect(-0.45, -0.14, 0.9, 0.28);
      ctx.restore();
      // A damaged ship: a thin health bar above it (hidden at full health).
      if (s.hp !== undefined && s.hp < g.rules.shipHp) {
        const bw = Math.max(14 * k, v.scale * 1.2), bh = 2 * k, bx0 = x - bw / 2, by0 = y - L * 1.1 - 3 * k;
        ctx.fillStyle = 'rgba(14, 18, 26, 0.6)'; ctx.fillRect(bx0 - k * 0.5, by0 - k * 0.5, bw + k, bh + k);
        ctx.fillStyle = s.hp / g.rules.shipHp > 0.35 ? 'rgba(120, 220, 140, 0.9)' : 'rgba(235, 90, 80, 0.9)';
        ctx.fillRect(bx0, by0, bw * Math.max(0, s.hp) / g.rules.shipHp, bh);
      }
      // Shots: while the ship has a boat in reach (the same test the damage uses), or an enemy ship within shipFight,
      // a few tracers a second.
      const tg = s.target, fo = s.foe;
      let bx = 0, by = 0, hit = false;
      if (b.done && tg && tg.path) {
        const bt = tg.path[Math.min(tg.path.length - 1, Math.floor(tg.pos))];
        bx = bt % g.w; by = Math.floor(bt / g.w);
        hit = (bx - s.x) ** 2 + (by - s.y) ** 2 <= g.rules.shipReach ** 2;
      } else if (b.done && fo && fo.downUntil === null) {
        bx = fo.x; by = fo.y;
        hit = (bx - s.x) ** 2 + (by - s.y) ** 2 <= g.rules.shipFight ** 2;
      }
      {
        if (hit) {
          const tx = v.x + (bx + 0.5) * v.scale, ty = v.y + (by + 0.5) * v.scale;
          const ph = g.time * 4, n = Math.floor(ph), f = ph - n; // a new volley four times a second
          const len = Math.hypot(tx - x, ty - y) || 1, ux = (tx - x) / len, uy = (ty - y) / len;
          for (let m = 0; m < 2; m++) {
            const e = Math.min(1, f * 1.6 - m * 0.25);
            if (e <= 0) continue;
            const d = len * e, tail = Math.min(d, 12 * k);
            const ox = -uy * (m ? 2 : -2) * k, oy = ux * (m ? 2 : -2) * k;
            ctx.lineCap = 'round';
            ctx.beginPath(); ctx.moveTo(x + ux * (d - tail) + ox, y + uy * (d - tail) + oy); ctx.lineTo(x + ux * d + ox, y + uy * d + oy);
            ctx.strokeStyle = 'rgba(14, 18, 26, 0.55)'; ctx.lineWidth = 4 * k; ctx.stroke();
            ctx.strokeStyle = `rgba(255, 232, 150, ${0.95 * (1 - e * 0.3)})`; ctx.lineWidth = 2 * k; ctx.stroke();
            ctx.lineCap = 'butt';
          }
          // Hit puff on the boat: a tiny burst that grows and fades each volley.
          const hx = tx + ((n * 37) % 7 - 3) * k * 1.2, hy = ty + ((n * 53) % 7 - 3) * k * 1.2, pf = Math.min(1, f * 1.3);
          ctx.fillStyle = `rgba(255, ${200 - 80 * pf}, 90, ${0.9 * (1 - pf)})`;
          ctx.beginPath(); ctx.arc(hx, hy, (2.5 + 5 * pf) * k, 0, Math.PI * 2); ctx.fill();
        }
      }
    }
    // A boat sunk by a port ship: a white ring that widens and fades in a second.
    for (const sp of g.splashes) {
      const t = 1 - Math.max(0, sp.until - g.time);
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.9 * (1 - t)})`;
      ctx.lineWidth = 2.5 * k;
      ctx.beginPath(); ctx.arc(v.x + (sp.x + 0.5) * v.scale, v.y + (sp.y + 0.5) * v.scale, (6 + 26 * t) * k, 0, Math.PI * 2); ctx.stroke();
    }
  }

  // A building's range at screen point (x, y): Fort and Capital a soft disc, Siege and Port faint dashed rings.
  // tint is an optional 'r, g, b' override (the build preview uses green or red).
  drawRange(kind, x, y, color, tint) {
    const g = this.game, ctx = this.ctx, v = this.view, k = this.dpr, R = g.rules;
    if (kind === 'fort' || kind === 'capital') {
      const r = (kind === 'capital' ? R.capitalGuard + 0.5 : R.fortRadius) * v.scale, c = tint || color.map(n => Math.round(n + (255 - n) * 0.6)).join(', ');
      const gr = ctx.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, `rgba(${c}, 0.45)`); gr.addColorStop(1, `rgba(${c}, ${kind === 'fort' ? 0.25 : 0})`);
      ctx.fillStyle = gr;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      // A solid edge so the range's end is clear (the fade alone vanished on the owner's own land).
      ctx.strokeStyle = 'rgba(10, 14, 22, 0.35)'; ctx.lineWidth = 2.5 * k; ctx.stroke();
      ctx.strokeStyle = tint ? `rgba(${tint}, 0.85)` : 'rgba(255, 255, 255, 0.6)'; ctx.lineWidth = 1.5 * k; ctx.stroke();
    } else if (kind === 'siege' || kind === 'port') {
      const r = (kind === 'siege' ? R.siegeRadius : R.portRange) * v.scale;
      ctx.setLineDash([6 * k, 6 * k]);
      ctx.strokeStyle = 'rgba(10, 14, 22, 0.35)'; ctx.lineWidth = 2.5 * k;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = tint ? `rgba(${tint}, 0.8)` : `rgba(255, 255, 255, ${kind === 'port' ? 0.4 : 0.55})`; ctx.lineWidth = 1.5 * k;
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  drawHoverRange() {
    const b = this.hoverBld, g = this.game, v = this.view;
    if (!b || this.armed) return;
    this.drawRange(b.kind, v.x + (b.x + 0.5) * v.scale, v.y + (b.y + 0.5) * v.scale, g.players[b.owner].color);
  }

  // Port partners of b, in the same order and with the same cap as the gold calculation.
  portPartners(b, out) {
    const g = this.game, sea = g.seaOf(g.portHome(b.tile));
    out.length = 0;
    for (const c of g.buildings) {
      if (c !== b && c.kind === 'port' && c.done && g.seaOf(g.portHome(c.tile)) === sea && out.push(c) >= g.rules.portTradeMax) break;
    }
    return out;
  }

  // All trade lines as map-tile segments, recomputed ~3x a second: supply lines from each finished City, Mine
  // and Port to its owner's Capital, friend trade Capital to Capital (the nearest City stands in for a lost
  // Capital), and Port trade. A Port pair is a line only where the straight run stays mostly over water;
  // otherwise each port gets a short dashed stub heading out to sea toward its partner.
  tradeLinks() {
    const g = this.game, now = performance.now(), c = this._tl;
    if (c && c.game === g && now - c.t < 330) return c;
    const R = g.rules, hid = g.human ? g.human.id : -1, w = g.w;
    const out = { game: g, t: now, inner: [], friends: [], ports: [], stubs: [] };
    this._tl = out;
    const bs = g.buildings, caps = {}, cities = {};
    for (const b of bs) {
      if (!b.done) continue;
      if (b.kind === 'capital') caps[b.owner] = b;
      else if (b.kind === 'city') (cities[b.owner] = cities[b.owner] || []).push(b);
    }
    if (R.buildings) {
      for (const b of bs) {
        if (!b.done || (b.kind !== 'city' && b.kind !== 'mine' && b.kind !== 'port')) continue;
        const cap = caps[b.owner];
        if (cap) out.inner.push([b.x, b.y, cap.x, cap.y, b.owner === hid]);
      }
      const buf = [], seen = new Set(), wet = (x0, y0, x1, y1) => {
        const n = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
        let water = 0;
        for (let s = 0; s <= n; s++) {
          const x = Math.round(x0 + (x1 - x0) * s / n), y = Math.round(y0 + (y1 - y0) * s / n);
          if (g.isWater(y * w + x) || (s === 0 || s === n)) water++;
        }
        return water / (n + 1) >= 0.7;
      };
      const stub = (b, o) => {
        const dx = o.x - b.x, dy = o.y - b.y, d = Math.hypot(dx, dy) || 1, L = Math.min(4, d * 0.4);
        let ux = dx / d, uy = dy / d;
        const ex = Math.round(b.x + ux * L), ey = Math.round(b.y + uy * L);
        if (!g.isWater(ey * w + ex)) { // the partner lies inland of this port: head for its own sea tile instead
          const hm = g.portHome(b.tile);
          if (hm >= 0) { const hx = hm % w - b.x, hy = Math.floor(hm / w) - b.y, hl = Math.hypot(hx, hy) || 1; ux = hx / hl; uy = hy / hl; }
        }
        out.stubs.push([b.x, b.y, b.x + ux * L, b.y + uy * L, b.owner === hid || o.owner === hid, b]);
      };
      for (const b of bs) {
        if (b.kind !== 'port' || !b.done) continue;
        for (const o of this.portPartners(b, buf)) {
          const key = Math.min(b.id, o.id) * 100000 + Math.max(b.id, o.id);
          if (seen.has(key)) continue;
          seen.add(key);
          if (wet(b.x, b.y, o.x, o.y)) out.ports.push([b.x, b.y, o.x, o.y, b.owner === hid || o.owner === hid, b, o]);
          else { stub(b, o); stub(o, b); }
        }
      }
    }
    if (g.teamsOn) {
      // Network trade: a line between the Capitals (the nearest City stands in for a lost one) of each pair of
      // teammates whose land touches. Yours: the pairs inside your own touching group.
      const anchor = (p, toward) => {
        if (caps[p]) return caps[p];
        let best = null, bd = Infinity;
        for (const cb of cities[p] || []) { const d = toward ? (cb.x - toward.x) ** 2 + (cb.y - toward.y) ** 2 : 0; if (d < bd) { bd = d; best = cb; } }
        return best;
      };
      const live = g.players.filter(p => p.alive && p.spawned), pairs = [], grp = new Map(live.map(p => [p.id, p.id]));
      const find = a => { while (grp.get(a) !== a) a = grp.get(a); return a; };
      for (const p of live) for (const q of live) {
        if (q.id <= p.id || p.team !== q.team || !g.touchesLand(p, q)) continue;
        pairs.push([p, q]); grp.set(find(p.id), find(q.id));
      }
      for (const [p, q] of pairs) {
        const a0 = anchor(p.id, null), b0 = anchor(q.id, null);
        const a = a0 && anchor(p.id, b0), b = b0 && anchor(q.id, a0);
        if (a && b) out.friends.push([a.x, a.y, b.x, b.y, hid >= 0 && g.players[hid].alive && find(p.id) === find(hid)]);
      }
    }
    if (R.relations) {
      const anchor = (p, toward) => {
        if (caps[p]) return caps[p];
        let best = null, bd = Infinity;
        for (const cb of cities[p] || []) { const d = toward ? (cb.x - toward.x) ** 2 + (cb.y - toward.y) ** 2 : 0; if (d < bd) { bd = d; best = cb; } }
        return best;
      };
      const done = new Set();
      for (const p of g.players) {
        if (!p.alive || !p.spawned || !p.nbrs) continue;
        const fr = [...p.nbrs].filter(o => g.players[o].alive && g.standing(p.id, o) >= R.relFriend)
          .sort((a, b) => g.standing(p.id, b) - g.standing(p.id, a)).slice(0, R.relTradeMax);
        for (const o of fr) {
          const key = Math.min(p.id, o) * 1000 + Math.max(p.id, o);
          if (done.has(key)) continue;
          done.add(key);
          const a0 = anchor(p.id, null), b0 = anchor(o, null);
          const a = a0 && anchor(p.id, b0), b = b0 && anchor(o, a0);
          if (a && b) out.friends.push([a.x, a.y, b.x, b.y, p.id === hid || o === hid]);
        }
      }
    }
    return out;
  }

  // Trade lines, faint by design: yours a little stronger, everyone else's much fainter.
  drawTrade() {
    const g = this.game, ctx = this.ctx, v = this.view, k = this.dpr, h = g.human;
    if (!h || !h.alive || !g.rules.buildings && !g.rules.relations && !g.teamsOn) return;
    const W = this.canvas.width, H = this.canvas.height, now = performance.now();
    const t = this.tradeLinks();
    const px = x => v.x + (x + 0.5) * v.scale, py = y => v.y + (y + 0.5) * v.scale;
    const draw = l => {
      const ax = px(l[0]), ay = py(l[1]), bx = px(l[2]), by = py(l[3]);
      if (Math.max(ax, bx) < 0 || Math.min(ax, bx) > W || Math.max(ay, by) < 0 || Math.min(ay, by) > H) return false;
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      return true;
    };
    ctx.lineCap = 'round';
    // Supply lines to the Capital.
    for (const mine of [false, true]) {
      ctx.strokeStyle = mine ? 'rgba(255, 213, 74, 0.34)' : 'rgba(255, 213, 74, 0.09)';
      ctx.lineWidth = (mine ? 1.6 : 1.1) * k;
      for (const l of t.inner) if (l[4] === mine) draw(l);
    }
    // Port trade: water lines, and stubs out to sea where the way is over land.
    const hov = this.hoverBld && this.hoverBld.kind === 'port' ? this.hoverBld : null;
    for (const mine of [false, true]) {
      ctx.lineWidth = (mine ? 1.5 : 1.2) * k;
      ctx.setLineDash([5 * k, 6 * k]);
      ctx.lineDashOffset = -(mine ? now / 250 : now / 250) * k;
      for (const l of t.ports) {
        if (l[4] !== mine) continue;
        const a = hov && (l[5] === hov || l[6] === hov);
        ctx.strokeStyle = mine ? `rgba(255, 213, 74, ${a ? 0.9 : 0.4})` : 'rgba(255, 213, 74, 0.17)';
        draw(l);
      }
      for (const l of t.stubs) {
        if (l[4] !== mine) continue;
        const a = hov && l[5] === hov;
        ctx.strokeStyle = mine ? `rgba(255, 213, 74, ${a ? 0.9 : 0.45})` : 'rgba(255, 213, 74, 0.2)';
        draw(l);
      }
    }
    ctx.setLineDash([]); ctx.lineDashOffset = 0;
    // Friend trade, Capital to Capital: yours with slow dots in both directions, others' a calm faint line.
    ctx.strokeStyle = 'rgba(255, 213, 74, 0.1)'; ctx.lineWidth = 1.2 * k;
    for (const l of t.friends) if (!l[4]) draw(l);
    ctx.strokeStyle = 'rgba(255, 213, 74, 0.26)'; ctx.lineWidth = 1.6 * k;
    ctx.fillStyle = 'rgba(255, 224, 110, 0.75)';
    const cyc = (now / 6000) % 1;
    for (const l of t.friends) {
      if (!l[4] || !draw(l)) continue;
      const ax = px(l[0]), ay = py(l[1]), bx = px(l[2]), by = py(l[3]);
      for (let d = 0; d < 4; d++) {
        let f = (cyc + (d >> 1) * 0.5) % 1;
        if (d & 1) f = 1 - f;
        ctx.globalAlpha = 0.25 + 0.6 * Math.sin(f * Math.PI); // fades in and out at the ends
        ctx.beginPath(); ctx.arc(ax + (bx - ax) * f, ay + (by - ay) * f, 2.2 * k, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    ctx.lineCap = 'butt';
  }

  // Every 3 s each of the human's finished City, Mine and Port floats a small +N (its gold for that span).
  drawIncome() {
    const g = this.game, ctx = this.ctx, v = this.view, k = this.dpr, h = g.human, R = g.rules;
    if (!h || v.scale < 6 || !R.buildings) return;
    const T = 3, ph = (g.time % T) / 1;
    if (ph >= 1) return;
    const W = this.canvas.width, H = this.canvas.height;
    ctx.font = `700 ${12 * k}px system-ui, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    ctx.lineWidth = 3 * k; ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.fillStyle = '#ffd54a';
    ctx.globalAlpha = 1 - ph;
    const y0 = this.iconSize() * 0.6;
    for (const b of g.buildings) {
      if (b.owner !== h.id || !b.done) continue;
      const x = v.x + (b.x + 0.5) * v.scale, y = v.y + (b.y + 0.5) * v.scale - y0 - 10 * k * ph;
      if (x < -20 || y < -20 || x > W + 20 || y > H + 20) continue;
      let n;
      if (b.kind === 'city') n = R.cityGold; else if (b.kind === 'mine') n = R.mineGold;
      else if (b.kind === 'port') n = R.portGold + R.portTrade * g.tradePartners(b);
      else if (b.kind === 'capital') n = R.capitalGold;
      else continue;
      const txt = '+' + Math.round(n * T);
      ctx.strokeText(txt, x, y); ctx.fillText(txt, x, y);
    }
    ctx.globalAlpha = 1;
  }

  // While a kind is armed: the hovered tile in green or red, the fort or siege radius, ore spots stressed.
  drawBuildOverlay() {
    const g = this.game, ctx = this.ctx, v = this.view, k = this.dpr, kind = this.armed;
    if (!kind || !g.rules.buildings) return;
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 250);
    if (kind === 'mine') {
      for (const t of g.ores) {
        if (g.buildingAt(t)) continue;
        const x = v.x + (t % g.w + 0.5) * v.scale, y = v.y + (Math.floor(t / g.w) + 0.5) * v.scale;
        const r = Math.max(9 * k, Math.min(16 * k, v.scale * 0.8));
        ctx.strokeStyle = `rgba(255, 213, 74, ${0.6 + 0.4 * pulse})`;
        ctx.fillStyle = 'rgba(255, 213, 74, 0.2)';
        ctx.lineWidth = 2 * k;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
    }
    const t = this.hoverTile;
    if (t === undefined || t < 0) return;
    const ok = !g.canBuild(g.human, kind, t), col = ok ? '80, 220, 110' : '255, 80, 60';
    const x = v.x + (t % g.w) * v.scale, y = v.y + Math.floor(t / g.w) * v.scale;
    if (kind === 'fort' || kind === 'siege' || kind === 'port') this.drawRange(kind, x + v.scale / 2, y + v.scale / 2, null, col);
    ctx.strokeStyle = 'rgba(0,0,0,0.7)'; ctx.lineWidth = 4 * k;
    ctx.strokeRect(x, y, v.scale, v.scale);
    ctx.strokeStyle = `rgb(${col})`; ctx.lineWidth = 2 * k;
    ctx.strokeRect(x, y, v.scale, v.scale);
  }

  // One label per separate piece of territory, at the tile deepest inside it, so a name always
  // sits on its own land even with colonies across the map. The biggest piece also shows troops;
  // pieces under 12 tiles get none. Recomputed at most every half second.
  labels() {
    const g = this.game, now = performance.now();
    if (this.labelCache && now - this.labelTime < 500) return this.labelCache;
    const n = g.w * g.h, comp = new Int32Array(n).fill(-1), dist = new Int32Array(n).fill(-1);
    const pieces = [], stack = [], queue = [];
    for (let s = 0; s < n; s++) {
      const o = g.owner[s];
      if (o === NEUTRAL || comp[s] >= 0) continue;
      const id = pieces.length, piece = { owner: o, size: 0, best: s, depth: 0 };
      pieces.push(piece);
      comp[s] = id; stack.push(s);
      while (stack.length) {
        const i = stack.pop();
        piece.size++;
        if (g.isBorder(i)) { dist[i] = 0; queue.push(i); }
        for (const j of g.neighbors(i)) if (comp[j] < 0 && g.owner[j] === o) { comp[j] = id; stack.push(j); }
      }
    }
    // Distance inward from each piece's edge; the deepest tile is where its label goes.
    for (let q = 0; q < queue.length; q++) {
      const i = queue[q], piece = pieces[comp[i]];
      if (dist[i] > piece.depth) { piece.depth = dist[i]; piece.best = i; }
      for (const j of g.neighbors(i)) if (dist[j] < 0 && comp[j] === comp[i]) { dist[j] = dist[i] + 1; queue.push(j); }
    }
    const biggest = {};
    for (const pc of pieces) if (!biggest[pc.owner] || pc.size > biggest[pc.owner].size) biggest[pc.owner] = pc;
    this.labelCache = pieces.filter(pc => pc.size >= 12 && g.players[pc.owner].alive)
      .map(pc => ({ owner: pc.owner, size: pc.size, x: pc.best % g.w, y: Math.floor(pc.best / g.w), main: biggest[pc.owner] === pc }));
    this.labelTime = now;
    return this.labelCache;
  }

  // Sparks where an attack is taking a player's tiles: a bright flash that fades out.
  drawClashes() {
    const g = this.game, ctx = this.ctx, v = this.view;
    const r = Math.max(2 * this.dpr, v.scale * 0.5);
    for (const c of g.clashes) {
      const t = (c.until - g.time) / 0.6;
      const x = v.x + (c.i % g.w + 0.5) * v.scale, y = v.y + (Math.floor(c.i / g.w) + 0.5) * v.scale;
      ctx.fillStyle = `rgba(255, ${170 + 85 * t}, ${90 + 120 * t}, ${0.7 * t})`;
      ctx.beginPath();
      ctx.arc(x, y, r * (1.6 - 0.6 * t), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // A pill with the attack's troops where its front is moving. Attacks on the human pulse red.
  drawAttacks() {
    const g = this.game, ctx = this.ctx, v = this.view, k = this.dpr;
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 120);
    for (const a of g.attacks) this.drawArrows(a);
    for (const a of g.attacks) {
      if (a.fx === undefined) continue;
      const x = v.x + (a.fx + 0.5) * v.scale, y = v.y + (a.fy + 0.5) * v.scale;
      if (a.target === g.human.id) {
        ctx.strokeStyle = `rgba(255, 70, 50, ${0.4 + 0.6 * pulse})`;
        ctx.lineWidth = 3 * k;
        ctx.beginPath();
        ctx.arc(x, y, (14 + 6 * pulse) * k, 0, Math.PI * 2);
        ctx.stroke();
      }
      this.pill(x, y, fmt(a.troops), g.players[a.attacker].color, a.target === g.human.id, a.attacker === g.human.id);
    }
  }

  // Where a threat is, in canvas pixels: a boat on its route, or the middle of an attack's front.
  threatAt(x) {
    const g = this.game, v = this.view;
    let tx, ty;
    if (x.path) { const i = x.path[Math.min(x.path.length - 1, Math.floor(x.pos))]; tx = i % g.w; ty = Math.floor(i / g.w); }
    else if (x.fx !== undefined) { tx = x.fx; ty = x.fy; }
    else { const s = this.arrowSpots(x); if (!s.length) return null; [tx, ty] = s[s.length >> 1]; }
    return { x: v.x + (tx + 0.5) * v.scale, y: v.y + (ty + 0.5) * v.scale };
  }

  // Everything heading for you: pulsing rings on it while its warning shows, or, for as long as it is out of view,
  // an arrow at the screen's edge pointing to it. Red with a white edge, since your own land may be red.
  drawThreats() {
    const ctx = this.ctx, k = this.dpr, W = this.canvas.width, H = this.canvas.height, drawn = this.edgeArrows = [];
    for (const { x, left } of [...this.threats].sort((a, b) => b.x.troops - a.x.troops)) {
      const p = this.threatAt(x);
      if (!p) continue;
      if (p.x >= 0 && p.y >= 0 && p.x <= W && p.y <= H) {
        if (left <= 0) continue;
        const beat = 0.5 + 0.5 * Math.sin(performance.now() / 160), fade = Math.min(1, left);
        for (const [r, a] of [[28 + 4 * beat, 1], [44 + 10 * beat, 0.6]]) for (const [col, w] of [['255, 255, 255', 8], ['214, 30, 20', 4]]) {
          ctx.strokeStyle = `rgba(${col}, ${a * fade})`; ctx.lineWidth = w * k;
          ctx.beginPath(); ctx.arc(p.x, p.y, r * k, 0, Math.PI * 2); ctx.stroke();
        }
        continue;
      }
      const at = this.edgeSpot(p);
      if (drawn.some(d => Math.hypot(d.x - at.x, d.y - at.y) < 48 * k)) continue; // the bigger one already points there
      drawn.push(at);
      ctx.save();
      ctx.translate(at.x, at.y);
      ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 10 * k;
      ctx.fillStyle = '#d61e14'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 3 * k;
      ctx.beginPath(); ctx.arc(0, 0, 19 * k, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.rotate(at.ang);
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.moveTo(12 * k, 0); ctx.lineTo(-7 * k, -10 * k); ctx.lineTo(-3 * k, 0); ctx.lineTo(-7 * k, 10 * k); ctx.closePath(); ctx.fill();
      ctx.restore();
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      this.pill(at.x, at.y + 31 * k, fmt(x.troops), [255, 70, 50], true);
    }
  }

  // The spot for an arrow to p: on the line from the middle of the screen, as far out as the screen's edge and
  // the panels allow.
  edgeSpot(p) {
    const k = this.dpr, W = this.canvas.width, H = this.canvas.height, r = this.canvas.getBoundingClientRect();
    const cx = W / 2, cy = H / 2, ang = Math.atan2(p.y - cy, p.x - cx), dx = Math.cos(ang), dy = Math.sin(ang);
    const free = (x, y) => { // the arrow and the troops under it
      const l = (x / k) - 24, t = (y / k) - 24, rt = (x / k) + 24, b = (y / k) + 42;
      return l >= 4 && t >= 4 && rt <= W / k - 4 && b <= H / k - 4 &&
        !this.covered.some(c => l < c.right - r.left + 2 && rt > c.left - r.left - 2 && t < c.bottom - r.top + 2 && b > c.top - r.top - 2);
    };
    let d = Math.hypot(W, H) / 2;
    while (d > 0 && !free(cx + dx * d, cy + dy * d)) d -= 4 * k;
    return { x: cx + dx * Math.max(0, d), y: cy + dy * Math.max(0, d), ang };
  }

  // Where an attack meets its target: for sampled front tiles, the tile and the direction the front
  // pushes (from the attacker's land into it). Refreshed four times a second.
  arrowSpots(a) {
    const g = this.game, now = performance.now(), c = this.arrows.get(a);
    if (c && now - c.t < 250) return c.list;
    const counts = a.edge ? g.frontOf(a) : g.front(a.attacker, a.target);
    const keys = [...counts.keys()], stride = Math.max(1, Math.ceil(keys.length / 80)), list = [];
    for (let n = 0; n < keys.length; n += stride) {
      const j = keys[n], jx = j % g.w, jy = (j - jx) / g.w;
      let dx = 0, dy = 0;
      for (const m of g.neighbors(j)) if (g.owner[m] === a.attacker) { dx += jx - (m % g.w); dy += jy - Math.floor(m / g.w); }
      const len = Math.hypot(dx, dy);
      if (len) list.push([jx, jy, dx / len, dy / len]);
    }
    this.arrows.set(a, { t: now, list });
    return list;
  }

  // Arrowheads flowing across every front against a player, from the attacker's land into the
  // defender's. Your attacks are gold, attacks on you red, the rest in the attacker's colour.
  drawArrows(a) {
    const g = this.game, ctx = this.ctx, v = this.view, k = this.dpr;
    if (a.target === NEUTRAL) return;
    const me = g.human.id;
    const col = a.attacker === me ? '255, 213, 74' : a.target === me ? '255, 70, 50'
      : g.players[a.attacker].color.map(x => Math.round(x * 0.6 + 255 * 0.4)).join(', ');
    const s = Math.max(3.5 * k, 0.75 * v.scale), now = performance.now();
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    for (const [jx, jy, dx, dy] of this.arrowSpots(a)) {
      const ph = (now / 1000 + ((jx * 7 + jy * 13) % 10) / 10) % 1;
      const along = (ph - 0.5) * 1.8;
      const x = v.x + (jx + 0.5 + dx * along) * v.scale, y = v.y + (jy + 0.5 + dy * along) * v.scale;
      const alpha = Math.sin(Math.PI * ph);
      ctx.beginPath();
      ctx.moveTo(x - dx * s * 0.5 - dy * s * 0.6, y - dy * s * 0.5 + dx * s * 0.6);
      ctx.lineTo(x + dx * s * 0.5, y + dy * s * 0.5);
      ctx.lineTo(x - dx * s * 0.5 + dy * s * 0.6, y - dy * s * 0.5 - dx * s * 0.6);
      ctx.strokeStyle = `rgba(0, 0, 0, ${0.7 * alpha})`;
      ctx.lineWidth = Math.max(3 * k, 0.32 * v.scale);
      ctx.stroke();
      ctx.strokeStyle = `rgba(${col}, ${alpha})`;
      ctx.lineWidth = Math.max(1.6 * k, 0.17 * v.scale);
      ctx.stroke();
    }
  }

  // A boat's route: solid where it has been, faint dashes where it is going.
  drawRoute(path, from, to, color, alpha, dashed) {
    const g = this.game, ctx = this.ctx, v = this.view;
    if (to - from < 1) return;
    ctx.strokeStyle = `rgba(${color}, ${alpha})`;
    ctx.lineWidth = 2 * this.dpr;
    ctx.setLineDash(dashed ? [4 * this.dpr, 5 * this.dpr] : []);
    ctx.beginPath();
    for (let i = Math.floor(from); i <= Math.min(path.length - 1, Math.ceil(to)); i++) {
      const x = v.x + (path[i] % g.w + 0.5) * v.scale, y = v.y + (Math.floor(path[i] / g.w) + 0.5) * v.scale;
      if (i === Math.floor(from)) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  drawBoats() {
    const g = this.game, ctx = this.ctx, v = this.view, k = this.dpr;
    for (const t of g.wakes) this.drawRoute(t.path, 0, t.path.length - 1, g.players[t.owner].color, 0.6 * (t.until - g.time) / 3, false);
    for (const b of g.boats) {
      const c0 = g.players[b.owner].color;
      this.drawRoute(b.path, 0, b.pos, c0, 0.75, false);
      this.drawRoute(b.path, b.pos, b.path.length - 1, c0, 0.35, true);
    }
    // A boat launched from a Port: a short ring at its first tile for half a second.
    for (const b of g.boats) {
      const age = g.time - (b.launched === undefined ? -1e9 : b.launched);
      if (b.fromPort === undefined || age < 0 || age > 0.5) continue;
      const px = v.x + (b.path[0] % g.w + 0.5) * v.scale, py = v.y + (Math.floor(b.path[0] / g.w) + 0.5) * v.scale, f = age / 0.5;
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.6 * (1 - f)})`; ctx.lineWidth = 2 * k;
      ctx.beginPath(); ctx.arc(px, py, (4 + 12 * f) * k, 0, Math.PI * 2); ctx.stroke();
    }
    for (const b of g.boats) {
      const i = Math.min(b.path.length - 1, Math.floor(b.pos)), j = Math.min(b.path.length - 1, i + 1), f = b.pos - i;
      const x0 = b.path[i] % g.w, y0 = Math.floor(b.path[i] / g.w), x1 = b.path[j] % g.w, y1 = Math.floor(b.path[j] / g.w);
      const x = v.x + (x0 + (x1 - x0) * f + 0.5) * v.scale, y = v.y + (y0 + (y1 - y0) * f + 0.5) * v.scale;
      const c = g.players[b.owner].color;
      this.boatIcon(x, y, x1 >= x0 ? 1 : -1, c);
      this.pill(x, y - 20 * k, fmt(b.troops), c, b.target === g.human.id);
    }
  }

  // A small sailing boat: dark hull, mast, and a sail in the owner's colour, facing its heading.
  boatIcon(x, y, dir, color) {
    const ctx = this.ctx, k = this.dpr;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(dir * k, k);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.fillStyle = '#3b2a1e';
    ctx.beginPath();
    ctx.moveTo(-9, 2); ctx.lineTo(9, 2); ctx.lineTo(6, 6); ctx.lineTo(-6, 6); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, 2); ctx.lineTo(0, -10); ctx.stroke();
    ctx.fillStyle = `rgb(${color})`;
    ctx.beginPath(); ctx.moveTo(1, -10); ctx.lineTo(8, 0); ctx.lineTo(1, 0); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  pill(x, y, text, color, danger, mine) {
    const ctx = this.ctx, k = this.dpr;
    ctx.font = `700 ${12 * k}px system-ui, sans-serif`;
    const w = ctx.measureText(text).width + 10 * k, h = 16 * k;
    ctx.fillStyle = 'rgba(10, 14, 22, 0.85)';
    ctx.strokeStyle = danger ? '#ff4632' : mine ? '#ffd54a' : `rgb(${color})`;
    ctx.lineWidth = 2 * k;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.fillText(text, x, y + k * 0.5);
  }
}

function fmt(n) {
  n = Math.max(0, n);
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e4) return (n / 1e3).toFixed(0) + 'k';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
  return Math.floor(n).toString();
}

// ---- building icons: one set of paths on a 24 x 24 grid, drawn on the map and as SVG in the page ----

const BUILD_KINDS = ['city', 'barracks', 'fort', 'mine', 'port', 'siege'];
const BUILD_NAMES = { city: 'City', fort: 'Fort', mine: 'Mine', port: 'Port', siege: 'Siege', barracks: 'Barracks', capital: 'Capital' };
// fill: a solid shape in the owner's colour; otherwise strokes (a thick dark line under a thinner coloured one).
const BUILD_ICONS = {
  city: { fill: true, d: 'M3 12 L12 3.5 L21 12 L18.5 12 L18.5 20.5 L5.5 20.5 L5.5 12 Z' },
  fort: { fill: true, d: 'M12 2.5 L20 5.5 L20 12 C20 17 16.5 20 12 22 C7.5 20 4 17 4 12 L4 5.5 Z' },
  mine: { fill: true, d: 'M7 4 L17 4 L22 10 L12 21 L2 10 Z', detail: 'M2 10 L22 10 M9 4 L12 10 L15 4 M12 10 L12 21' },
  port: { fill: false, d: 'M12 7 L12 21 M7.5 10.5 L16.5 10.5 M4.5 14.5 C5 18.5 8 21 12 21 C16 21 19 18.5 19.5 14.5 M12 3.2 m-2.3 0 a2.3 2.3 0 1 0 4.6 0 a2.3 2.3 0 1 0 -4.6 0' },
  siege: { fill: false, d: 'M4 4 L19 19 M20 4 L5 19 M13.5 18.5 L18.5 13.5 M10.5 18.5 L5.5 13.5' },
  barracks: { fill: true, d: 'M12 3 L22 19.5 L2 19.5 Z M9.5 19.5 L12 13 L14.5 19.5 Z' },
  // A five-point star (not in BUILD_KINDS: the Capital is never built).
  capital: { fill: true, d: 'M12 2 L14.9 8.6 L22 9.3 L16.6 14 L18.2 21 L12 17.4 L5.8 21 L7.4 14 L2 9.3 L9.1 8.6 Z' },
};
const ICON_PATHS = {};
for (const kind of [...BUILD_KINDS, 'capital']) {
  ICON_PATHS[kind] = { d: new Path2D(BUILD_ICONS[kind].d), detail: BUILD_ICONS[kind].detail ? new Path2D(BUILD_ICONS[kind].detail) : null };
}

// A marker centred at (x, y), `size` canvas pixels across: a dark rounded plate with a rim in the owner's
// colour and a light glyph, readable on every terrain and owner colour. progress (0..1, optional): the rim
// fills clockwise while the building goes up. plain: just the glyph in `color` (the small ore gems).
// A Capital marker grows with its nation: 0.8x the other markers for a fresh start (under ~60 tiles), up to
// 1.3x for an empire of ~3000+ tiles (log scale), so it never hides a small starting patch.
function capScale(tiles) { return 0.8 + 0.5 * Math.max(0, Math.min(1, Math.log10(Math.max(1, tiles) / 60) / Math.log10(50))); }

function drawBuildingIcon(ctx, kind, x, y, size, color, alpha, plain, progress) {
  const ic = BUILD_ICONS[kind], pa = ICON_PATHS[kind], col = `rgb(${color.map(Math.round)})`;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  // Owner shown by the plate's own colour (a solid fill, ringed dark then light so it stands off any
  // territory, even its owner's); the glyph goes dark on light colours and light on dark ones.
  const lum = (0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2]) / 255;
  if (!plain) {
    const r = size * 0.62, rim = Math.max(1.5, size * 0.09);
    ctx.shadowColor = 'rgba(0, 0, 0, 0.45)'; ctx.shadowBlur = size * 0.25; ctx.shadowOffsetY = size * 0.06;
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.roundRect(-r, -r, 2 * r, 2 * r, r * 0.38); ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = rim * 2.2; ctx.strokeStyle = 'rgba(12, 16, 24, 0.95)'; ctx.stroke();
    ctx.lineWidth = rim;
    // The Capital is told apart by a gold rim (not by size: a bigger plate hid small starting land and names).
    if (progress === undefined) { ctx.strokeStyle = kind === 'capital' ? 'rgba(240, 192, 64, 1)' : 'rgba(255, 255, 255, 0.85)'; ctx.stroke(); }
    else {
      // Still going up: the plate is shaded and a white rim fills clockwise.
      ctx.fillStyle = 'rgba(12, 16, 24, 0.45)'; ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)'; ctx.stroke();
      // The rim path starts at the top-left corner's end; trace it from the top middle with a dash.
      const side = 2 * r, per = 4 * side - (8 - 2 * Math.PI) * r * 0.38;
      ctx.beginPath(); ctx.moveTo(0, -r);
      ctx.roundRect(-r, -r, 2 * r, 2 * r, r * 0.38);
      ctx.setLineDash([per * progress, per]); ctx.lineDashOffset = -r + r * 0.38;
      ctx.strokeStyle = '#ffffff'; ctx.stroke(); ctx.setLineDash([]);
    }
  }
  const gs = plain ? size : size * 0.84;
  ctx.scale(gs / 24, gs / 24);
  ctx.translate(-12, -12);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  const fill = plain ? col : lum > 0.62 ? '#10161f' : '#f6f4ee';
  if (ic.fill) {
    ctx.fillStyle = fill;
    if (plain) { ctx.strokeStyle = '#10161f'; ctx.lineWidth = 2; ctx.stroke(pa.d); }
    ctx.fill(pa.d);
    if (pa.detail) { ctx.strokeStyle = 'rgba(16, 22, 31, 0.55)'; ctx.lineWidth = 1.2; ctx.stroke(pa.detail); }
  } else {
    if (plain) { ctx.strokeStyle = '#10161f'; ctx.lineWidth = 5; ctx.stroke(pa.d); }
    ctx.strokeStyle = fill; ctx.lineWidth = 2.6; ctx.stroke(pa.d);
  }
  ctx.restore();
}

// The same icon as inline SVG for buttons and the help screen (stroke-based ones get an outline path under).
function buildIconSvg(kind, px, color) {
  const ic = BUILD_ICONS[kind], c = color || '#e0ab34';
  const body = ic.fill
    ? `<path d="${ic.d}" fill="${c}" stroke="#10161f" stroke-width="2" stroke-linejoin="round"/>` + (ic.detail ? `<path d="${ic.detail}" fill="none" stroke="rgba(16,22,31,.7)" stroke-width="1.2" stroke-linejoin="round"/>` : '')
    : `<path d="${ic.d}" fill="none" stroke="#10161f" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><path d="${ic.d}" fill="none" stroke="${c}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`;
  return `<svg class="bi" width="${px}" height="${px}" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
}
