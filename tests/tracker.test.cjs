const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../tracker.js');
const { shapes, zone } = globalThis.FieldTracker;

// 화면 400x800에 정면으로 선 사람. 어깨~골반 100px.
function standing() {
  const p = Array.from({ length: 33 }, () => ({ x: 0, y: 0, v: 0 }));
  const set = (i, x, y) => (p[i] = { x, y, v: 0.95 });
  set(0, 200, 250);
  set(7, 215, 245);
  set(8, 185, 245);
  set(11, 238, 300);
  set(12, 162, 300);
  set(13, 250, 355);
  set(14, 150, 355);
  set(15, 255, 405);
  set(16, 145, 405);
  set(23, 222, 400);
  set(24, 178, 400);
  set(25, 224, 480);
  set(26, 176, 480);
  set(27, 226, 560);
  set(28, 174, 560);
  return p;
}

test('Head, torso and limbs are separate hit zones; empty space is a miss', () => {
  const sp = shapes(standing());
  assert.equal(Math.round(sp.L), 100);
  assert.equal(zone(sp, 200, 245), 'head');
  assert.equal(zone(sp, 200, 350), 'body');
  assert.equal(zone(sp, 225, 520), 'limb');
  assert.equal(zone(sp, 200, 520), null); // 두 다리 사이
  assert.equal(zone(sp, 320, 350), null);
  assert.equal(zone(sp, 200, 180), null); // 머리 위
});
test('The head wins where it overlaps the torso, and padding widens every zone', () => {
  const sp = shapes(standing());
  assert.equal(zone(sp, 200, 266), 'head');
  assert.equal(zone(sp, 224, 245), null); // 머리 반지름 22px 바로 바깥
  assert.equal(zone(sp, 224, 245, 8), 'head');
});
test('No shoulders means no person; a missing pelvis is estimated from the shoulders', () => {
  const none = standing();
  none[11].v = 0.2;
  assert.equal(shapes(none), null);
  const bust = standing();
  for (const i of [23, 24, 25, 26, 27, 28]) bust[i].v = 0;
  const sp = shapes(bust);
  assert.ok(sp.L > 90 && sp.L < 125);
  assert.equal(zone(sp, 200, 350), 'body');
  assert.equal(zone(sp, 200, 245), 'head');
  assert.equal(sp.limbs.length, 4); // 팔만 남는다
});
test('The outline box contains every zone', () => {
  const sp = shapes(standing());
  assert.ok(sp.box.x0 < 150 && sp.box.x1 > 250 && sp.box.y0 < 225 && sp.box.y1 > 560);
});
