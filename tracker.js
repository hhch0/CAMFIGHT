/* 사람 인식. 카메라 영상에서 한 사람의 자세를 찾아 머리·몸통·팔다리 판정 영역을 만든다.
   영상은 기기 안에서만 처리하고 어디에도 보내지 않는다. 사람이 있는지만 보며 누구인지는 구분하지 않는다. */
(() => {
  'use strict';
  const BASE = 'vendor/pose/';
  const LONG_SIDE = 480; // 모델에 넣는 영상의 긴 변(px). 모델이 내부에서 더 줄이므로 이보다 커도 이득이 없다.
  let pose = null,
    loading = null,
    video = null,
    running = false,
    busy = false,
    timer = 0;
  let rot = 0,
    sent = 0,
    last = null,
    rate = 0,
    count = 0,
    stamp = 0,
    failure = null,
    frame = null,
    fctx = null;

  function script(src) {
    return new Promise((done, fail) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = done;
      s.onerror = () => fail(Error('사람 인식 모듈을 불러오지 못했습니다: ' + src));
      document.head.appendChild(s);
    });
  }
  // 모델 파일(약 12MB)은 이 모드를 처음 켤 때만 내려받는다.
  function load() {
    if (!loading)
      loading = (async () => {
        if (!window.Pose) await script(BASE + 'pose.js');
        const p = new window.Pose({ locateFile: (f) => BASE + f });
        p.setOptions({
          modelComplexity: 0,
          smoothLandmarks: true,
          enableSegmentation: false,
          minDetectionConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });
        p.onResults(onResults);
        await p.initialize();
        pose = p;
      })().catch((e) => {
        loading = null;
        throw e;
      });
    return loading;
  }
  function onResults(r) {
    const now = performance.now();
    count++;
    if (now - stamp > 1000) {
      rate = (count * 1000) / (now - stamp);
      count = 0;
      stamp = now;
    }
    const L = r.poseLandmarks;
    if (!L) {
      last = null;
      return;
    }
    // 모델에는 사람이 똑바로 서 보이도록 돌린 영상을 넣었다. 좌표를 원래 영상 기준(0~1)으로 되돌린다.
    last = {
      t: now,
      lm: L.map((p) => {
        const v = p.visibility || 0;
        return sent === 90 ? { x: 1 - p.y, y: p.x, v } : sent === -90 ? { x: p.y, y: 1 - p.x, v } : { x: p.x, y: p.y, v };
      }),
    };
  }
  function grab() {
    const vw = video.videoWidth,
      vh = video.videoHeight,
      k = Math.min(1, LONG_SIDE / Math.max(vw, vh)),
      w = Math.round(vw * k),
      h = Math.round(vh * k),
      side = rot === 90 || rot === -90;
    if (!frame) {
      frame = document.createElement('canvas');
      fctx = frame.getContext('2d', { alpha: false });
    }
    const cw = side ? h : w,
      ch = side ? w : h;
    if (frame.width !== cw || frame.height !== ch) {
      frame.width = cw;
      frame.height = ch;
    }
    fctx.setTransform(1, 0, 0, 1, 0, 0);
    if (rot === 90) {
      fctx.translate(0, ch);
      fctx.rotate(-Math.PI / 2);
    } else if (rot === -90) {
      fctx.translate(cw, 0);
      fctx.rotate(Math.PI / 2);
    }
    fctx.drawImage(video, 0, 0, w, h);
    sent = side ? rot : 0;
  }
  async function step() {
    timer = 0;
    if (!running) return;
    if (!busy && pose && video && video.readyState >= 2 && video.videoWidth) {
      busy = true;
      try {
        grab();
        await pose.send({ image: frame });
        failure = null;
      } catch (e) {
        failure = e;
      }
      busy = false;
    }
    if (running) timer = setTimeout(step, 30);
  }
  async function start(v) {
    await load();
    video = v;
    running = true;
    stamp = performance.now();
    count = 0;
    if (!timer) step();
  }
  function stop() {
    running = false;
    clearTimeout(timer);
    timer = 0;
    last = null;
    rate = 0;
  }

  /* ---------- 판정 영역 (순수 계산) ---------- */
  // pts: 화면 픽셀 좌표의 관절 33개 [{x, y, v}]. v는 보이는 정도(0~1).
  // 11·12 어깨, 23·24 골반, 0 코, 7·8 귀, 13~16 팔, 25~28 다리.
  function shapes(pts) {
    const ok = (i) => !!pts[i] && pts[i].v > 0.5;
    if (!ok(11) || !ok(12)) return null; // 두 어깨가 보여야 사람으로 친다
    const mid = (a, b) => ({ x: (pts[a].x + pts[b].x) / 2, y: (pts[a].y + pts[b].y) / 2 });
    const sh = mid(11, 12),
      shW = Math.hypot(pts[11].x - pts[12].x, pts[11].y - pts[12].y);
    let hip = ok(23) && ok(24) ? mid(23, 24) : null,
      L = hip ? Math.hypot(hip.x - sh.x, hip.y - sh.y) : 0;
    if (!hip || L < shW * 0.5) {
      // 골반이 화면 밖이면 머리→어깨 방향과 어깨 폭으로 몸통을 어림한다
      const top = ok(0) ? pts[0] : { x: sh.x, y: sh.y - shW };
      const n = Math.hypot(sh.x - top.x, sh.y - top.y) || 1;
      L = Math.max(1.35 * shW, 2.2 * n);
      hip = { x: sh.x + ((sh.x - top.x) / n) * L, y: sh.y + ((sh.y - top.y) / n) * L };
    }
    if (L < 4) return null;
    const dx = (hip.x - sh.x) / L,
      dy = (hip.y - sh.y) / L;
    // 머리: 귀 가운데가 가장 정확하다. 없으면 코에서 조금 위, 그것도 없으면 어깨 위로 어림.
    const c =
      ok(7) && ok(8)
        ? mid(7, 8)
        : ok(0)
          ? { x: pts[0].x - dx * 0.05 * L, y: pts[0].y - dy * 0.05 * L }
          : { x: sh.x - dx * 0.42 * L, y: sh.y - dy * 0.42 * L };
    const head = { x: c.x, y: c.y, r: 0.22 * L };
    const torso = { ax: sh.x, ay: sh.y, bx: hip.x, by: hip.y, r: Math.min(0.5 * L, Math.max(0.55 * shW, 0.26 * L)) };
    const limbs = [];
    for (const [a, b, r] of [
      [11, 13, 0.1],
      [12, 14, 0.1],
      [13, 15, 0.08],
      [14, 16, 0.08],
      [23, 25, 0.13],
      [24, 26, 0.13],
      [25, 27, 0.1],
      [26, 28, 0.1],
    ])
      if (ok(a) && ok(b)) limbs.push({ ax: pts[a].x, ay: pts[a].y, bx: pts[b].x, by: pts[b].y, r: r * L });
    const box = { x0: head.x - head.r, y0: head.y - head.r, x1: head.x + head.r, y1: head.y + head.r };
    for (const s of [torso, ...limbs]) {
      box.x0 = Math.min(box.x0, s.ax - s.r, s.bx - s.r);
      box.y0 = Math.min(box.y0, s.ay - s.r, s.by - s.r);
      box.x1 = Math.max(box.x1, s.ax + s.r, s.bx + s.r);
      box.y1 = Math.max(box.y1, s.ay + s.r, s.by + s.r);
    }
    return { L, head, torso, limbs, box };
  }
  function segment(s, x, y) {
    const vx = s.bx - s.ax,
      vy = s.by - s.ay,
      t = Math.max(0, Math.min(1, ((x - s.ax) * vx + (y - s.ay) * vy) / (vx * vx + vy * vy || 1)));
    return Math.hypot(x - s.ax - vx * t, y - s.ay - vy * t);
  }
  // 점 (x, y)가 어느 부위에 닿는지. pad는 판정에 주는 여유(px).
  function zone(sp, x, y, pad = 0) {
    if (!sp) return null;
    if (Math.hypot(x - sp.head.x, y - sp.head.y) <= sp.head.r + pad) return 'head';
    if (segment(sp.torso, x, y) <= sp.torso.r + pad) return 'body';
    for (const s of sp.limbs) if (segment(s, x, y) <= s.r + pad) return 'limb';
    return null;
  }

  (typeof window !== 'undefined' ? window : globalThis).FieldTracker = {
    load,
    start,
    stop,
    shapes,
    zone,
    setRotation(r) {
      rot = r === 90 || r === -90 ? r : 0;
    },
    // 최근 결과. maxAge(ms)보다 오래됐으면 없는 것으로 본다.
    person(maxAge = 400) {
      return last && performance.now() - last.t < maxAge ? last : null;
    },
    get rate() {
      return rate;
    },
    get running() {
      return running;
    },
    get error() {
      return failure;
    },
  };
})();
