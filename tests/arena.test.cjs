const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../arena.js');
const { validCode, createSimulation, obstructed, cover, safeName } = globalThis.FieldArena;
const roster = Array.from({ length: 6 }, (_, id) => ({ id, name: '대원' + id }));
const start = (n = 2) => createSimulation(roster.slice(0, n), 0);
const fired = { az: 0, el: -0.025, ads: true, fire: true };

test('Room codes exclude visually ambiguous characters', () => {
  assert.equal(validCode('KF9UX4'), true);
  for (const invalid of ['KF9UX40', '0O1I22', '', '123', null]) assert.equal(validCode(invalid), false);
  assert.equal(safeName(' 대원\n\u202E '), '대원');
});
test('Countdown cannot consume ammunition, shots apply host damage, lethal result is final', () => {
  const g = start();
  g.input(0, fired, 2900);
  assert.equal(g.step(2990).players[0].shots, 0);
  let frame;
  for (let i = 0; i < 6; i++) {
    const t = 3000 + 150 * i;
    g.input(0, fired, t);
    frame = g.step(t);
    assert.equal(frame.players[1].hp, Math.max(0, 100 - 17 * (i + 1)));
  }
  assert.equal(frame.winner, 0);
  assert.equal(frame.players[1].rank, 2);
  assert.equal(frame.players[0].kills, 1);
  assert.equal(frame.players[0].ammo, 24);
  assert.deepEqual(g.step(120000).players, frame.players);
});
test('A reload locks shots, then replenishes the magazine', () => {
  const g = start();
  g.input(1, { ...fired, az: 1 }, 3000);
  g.step(3000);
  g.input(1, { ...fired, reload: true }, 3100);
  assert.equal(g.step(3100).players[1].reload, 1800);
  g.input(1, fired, 4650);
  assert.equal(g.step(4650).players[1].shots, 1);
  g.input(1, {}, 4900);
  assert.equal(g.step(4900).players[1].ammo, 30);
});
test('Cover blocks sight and shots', () => {
  const c = cover[0];
  assert.equal(obstructed({ x: c.x, z: c.z - 2 }, { x: c.x, z: c.z + 3 }), true);
  assert.equal(obstructed({ x: 0, z: 8 }, { x: 0, z: -8 }), false);
  const g = start(6),
    p = g.step(3000).players;
  const q = p.find((e) => e.id && obstructed(p[0], e));
  assert.ok(q);
  g.input(0, { ...fired, az: Math.atan2(q.x - p[0].x, p[0].z - q.z) }, 3050);
  assert.equal(g.step(3050).players[q.id].hp, 100);
});
test('Guest movement is bounded and stops when no new commands arrive', () => {
  const g = start(6);
  g.input(0, { az: 0, x: 999, y: Infinity, hp: 200, xPosition: 500 }, 3000);
  let s = g.step(3100);
  assert.ok(Math.abs(s.players[0].x - 0.42) < 1e-6);
  assert.equal(s.players[0].hp, 100);
  assert.equal(s.players[0].z, 8);
  assert.equal(g.step(3900).players[0].x, s.players[0].x);
  for (let i = 1; i < 6; i++) g.remove(i);
  assert.equal(g.step(4000).winner, 0);
});
test('Zone contracts, damages stationary players and ends even a stalemate', () => {
  const g = start();
  let s = g.step(3000);
  assert.equal(s.radius, 15);
  for (let t = 3500; t < 80000 && !s.finished; t += 500) s = g.step(t);
  assert.ok(s.finished);
  assert.equal(s.winner, null);
  assert.ok(s.radius < 8);
});

test('Repeated signaling and data-channel open events only create one seat', () => {
  const { EventEmitter } = require('node:events');
  const peers = [];
  globalThis.Peer = class extends EventEmitter {
    constructor() {
      super();
      peers.push(this);
    }
    destroy() {}
    connect() {
      this.count = (this.count || 0) + 1;
      return new EventEmitter();
    }
  };
  const packets = [];
  const events = {
    room() {},
    error(message) {
      assert.fail(message);
    },
  };
  const host = FieldArena.connect({ name: 'HOST', events });
  const guest = FieldArena.connect({ name: 'GUEST', code: 'KF9UX4', events });
  try {
    const client = new EventEmitter();
    Object.assign(client, {
      metadata: { nickname: 'GUEST' },
      label: 'camfight-v4',
      send: (p) => packets.push(p),
    });
    for (const peer of peers) {
      peer.emit('open');
      peer.emit('open');
    }
    assert.equal(peers[1].count, 1);
    peers[0].emit('connection', client);
    peers[0].emit('connection', client);
    client.open = true;
    client.emit('open');
    client.emit('open');
    assert.equal(packets.length, 1);
    assert.equal(packets[0].roster.length, 2);
    assert.equal(packets[0].type, 'roster');
  } finally {
    host.close();
    guest.close();
    delete globalThis.Peer;
  }
});

test('Low ready and reflex sight use the same centre ray, including near the silhouette edge', () => {
  const { intersect } = globalThis.FieldArena;
  for (const az of [0, 0.013, -0.013, 0.041, -0.041]) {
    const hit = intersect(0, -16, az, -0.025);
    assert.equal(Boolean(hit), Math.abs(az) < 0.02);
    for (const ads of [false, true]) {
      const g = start();
      for (let i = 0; i < 5; i++) {
        const t = 3000 + 160 * i;
        g.input(0, { ...fired, az, ads }, t);
        const frame = g.step(t);
        assert.equal(frame.players[0].hits, hit ? i + 1 : 0);
      }
    }
  }
});

test('Tilted views project the impact on the same ray in all quadrants', () => {
  const { intersect, eye } = globalThis.FieldArena;
  for (const az of [0, Math.PI / 2, -Math.PI / 2, Math.PI, -Math.PI + 0.005, 0.625]) {
    for (const height of [0.36, 1.2, 1.63]) {
      const x = 14 * Math.sin(az),
        z = -14 * Math.cos(az),
        el = Math.atan2(height - eye, 14);
      const hit = intersect(x, z, az, el);
      assert.equal(hit.head, height > 1.51);
      assert.ok(Math.hypot(hit.x - x, hit.y - (height - eye), hit.z - z) < 1e-9);
      assert.equal(intersect(x, z, az + Math.PI, el), null);
      assert.equal(intersect(x, z, az, 0.2), null);
    }
  }
});

test('A tap keeps its original yaw and pitch until the host processes that frame', () => {
  const g = start();
  g.input(0, { az: 0, el: -0.025, tap: true }, 3001);
  g.input(0, { az: 0.24, el: 0.55 }, 3020);
  let frame = g.step(3050);
  assert.equal(frame.players[1].hp, 83);
  assert.equal(frame.players[0].az, 0.24);
  g.input(0, { az: 0.15, el: -0.025, tap: true }, 3200);
  g.input(0, { az: 0, el: 0 }, 3210);
  frame = g.step(3250);
  assert.equal(frame.players[0].shots, 2);
  assert.equal(frame.players[0].hits, 1);
});
