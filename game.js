(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const video = $('cam'),
    cv = $('view'),
    ctx = cv.getContext('2d'),
    uiEl = $('ui');
  const TAU = Math.PI * 2,
    rad = (d) => (d * Math.PI) / 180;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const rand = (a, b) => a + Math.random() * (b - a);
  const wrap = (a) => {
    a = (a + Math.PI) % TAU;
    if (a < 0) a += TAU;
    return a - Math.PI;
  };
  const LONG_FOV = rad(64); // 폰 메인 카메라의 긴 변 화각 근사값
  const EYE = FieldArena.eye; // 폰(눈) 높이에서 가상 바닥까지 거리(m)
  const AMBER = '#ff6836',
    HOSTILE = '#ff4b39',
    BONE = '239,233,220';
  // tracker.js가 빠져도 게임은 돌아가야 한다.
  const Tracker = window.FieldTracker || {
    start: () => Promise.reject(Error('tracker.js가 없습니다')),
    stop() {},
    setRotation() {},
    person: () => null,
    shapes: () => null,
    zone: () => null,
    rate: 0,
    running: false,
  };

  /* ---------- 회전 수학: 쿼터니언 [x,y,z,w] ---------- */
  const qmul = (a, b) => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
  const qconj = (q) => [-q[0], -q[1], -q[2], q[3]];
  function qrot(q, v) {
    const x = q[0],
      y = q[1],
      z = q[2],
      w = q[3];
    const tx = 2 * (y * v[2] - z * v[1]),
      ty = 2 * (z * v[0] - x * v[2]),
      tz = 2 * (x * v[1] - y * v[0]);
    return [
      v[0] + w * tx + (y * tz - z * ty),
      v[1] + w * ty + (z * tx - x * tz),
      v[2] + w * tz + (x * ty - y * tx),
    ];
  }
  function qEulerYXZ(x, y, z) {
    const c1 = Math.cos(x / 2),
      c2 = Math.cos(y / 2),
      c3 = Math.cos(z / 2);
    const s1 = Math.sin(x / 2),
      s2 = Math.sin(y / 2),
      s3 = Math.sin(z / 2);
    return [
      s1 * c2 * c3 + c1 * s2 * s3,
      c1 * s2 * c3 - s1 * c2 * s3,
      c1 * c2 * s3 - s1 * s2 * c3,
      c1 * c2 * c3 + s1 * s2 * s3,
    ];
  }
  const Q_BACK = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]; // 후면 카메라가 정면이 되도록 -90도
  // 방위 az(오른쪽이 +), 고도 el → 월드 단위벡터. 정면은 -Z, 위는 +Y
  const dirv = (az, el) => [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)];
  function deviceQuat(alpha, beta, gamma, screenDeg) {
    const qe = qEulerYXZ(rad(beta), rad(alpha), -rad(gamma));
    const h = -rad(screenDeg) / 2;
    return qmul(qmul(qe, Q_BACK), [0, 0, Math.sin(h), Math.cos(h)]);
  }

  /* ---------- 시점과 UI 방향 ---------- */
  const view = { q: [0, 0, 0, 1], mode: 'drag', cam: false, az: 0, pitch: 0, gyroSeen: false, gq: null };
  const ui = { rot: 0, W: 0, H: 0, land: false }; // rot: 페이지 기준으로 UI를 돌린 각도(0, 90, -90)
  let qInv = [0, 0, 0, 1],
    W = 0,
    H = 0,
    DPR = 1,
    F = 600,
    radar = null;
  const setDragQ = () => {
    view.q = qEulerYXZ(view.pitch, -view.az, rad(ui.rot));
  }; // 드래그 모드에서는 UI 방향만큼 화면을 기울여 준다
  // Rotate only the AR heading into the shared field. Keep pitch and roll
  // relative to gravity, including in landscape and after changing orientation.
  let heading = [0, 0, 0, 1];
  function updateGyro() {
    if (view.mode !== 'gyro' || !view.gq) return;
    view.q = qmul(heading, view.gq);
    const dir = viewDir();
    view.az = dir.az;
    view.pitch = dir.el;
  }
  function viewDir() {
    const f = qrot(view.q, [0, 0, -1]);
    return { az: Math.atan2(f[0], -f[2]), el: Math.asin(clamp(f[1], -1, 1)) };
  }
  function proj(v) {
    const c = qrot(qInv, v);
    if (c[2] > -1e-3) return null;
    const k = F / -c[2];
    return { x: W / 2 + c[0] * k, y: H / 2 - c[1] * k, c };
  }
  function layoutUi() {
    const side = ui.rot === 90 || ui.rot === -90;
    ui.W = side ? H : W;
    ui.H = side ? W : H;
    ui.land = ui.W > ui.H;
    uiEl.style.setProperty('--uw', ui.W + 'px');
    uiEl.style.setProperty('--uh', ui.H + 'px');
    uiEl.style.setProperty('--rot', ui.rot + 'deg');
    uiEl.classList.toggle('land', ui.land);
    uiEl.classList.toggle('short', ui.H < 560);
    // 노치 여백: 페이지의 위·오른쪽·아래·왼쪽 값을 UI가 돌아간 만큼 옮겨 준다
    const cs = getComputedStyle($('probe')),
      p = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map((v) => parseFloat(v) || 0);
    const k = (((ui.rot / 90) % 4) + 4) % 4;
    ['--it', '--ir', '--ib', '--il'].forEach((n, i) => uiEl.style.setProperty(n, p[(i + k) % 4] + 'px'));
    const r = $('radarSlot').getBoundingClientRect();
    radar = r.width
      ? { x: r.left + r.width / 2, y: r.top + r.height / 2, r: Math.min(r.width, r.height) / 2 - 2 }
      : null;
    if (view.mode === 'drag') setDragQ();
    // 회전·크기 변경 직후의 끊김은 기기 성능 탓이 아니므로 느린 프레임으로 세지 않는다.
    settleUntil = performance.now() + 2500;
    slowFrames = 0;
  }
  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = cv.clientWidth || window.innerWidth;
    H = cv.clientHeight || window.innerHeight;
    cv.width = Math.round(W * DPR);
    cv.height = Math.round(H * DPR);
    F = Math.max(W, H) / 2 / Math.tan(LONG_FOV / 2);
    layoutUi();
  }
  // 폰을 실제로 어떻게 쥐고 있는지: 중력 방향이 페이지의 어느 쪽인지로 판단 (자이로 모드에서만)
  function heldRot() {
    if (view.mode !== 'gyro') return null;
    const u = qrot(qInv, [0, 1, 0]);
    if (Math.hypot(u[0], u[1]) < 0.5) return null; // 하늘이나 바닥을 볼 때는 판단하지 않는다
    const a = (Math.atan2(u[0], u[1]) * 180) / Math.PI,
      snap = Math.round(a / 90) * 90;
    return Math.abs(a - snap) < 28 ? snap : null;
  }
  function wantRot() {
    if (S.phase === 'menu') return 0;
    const pageLand = W > H,
      g = heldRot();
    if (S.orient === 'land') return pageLand ? 0 : g === -90 || (g == null && ui.rot === -90) ? -90 : 90;
    if (S.orient === 'port') return pageLand ? (g === 90 || (g == null && ui.rot === 90) ? 90 : -90) : 0;
    if (view.mode !== 'gyro') return 0;
    return g == null || Math.abs(g) === 180 ? ui.rot : g;
  }
  const screenAngle = () =>
    screen.orientation && typeof screen.orientation.angle === 'number'
      ? screen.orientation.angle
      : window.orientation || 0;
  function onOrient(e) {
    if (e.alpha == null || e.beta == null || e.gamma == null) return;
    const qn = deviceQuat(e.alpha, e.beta, e.gamma, screenAngle());
    if (!view.gyroSeen || !view.gq) {
      view.gyroSeen = true;
      view.gq = qn;
      return;
    }
    // 떨림을 줄이는 가벼운 보간
    const p = view.gq,
      d = p[0] * qn[0] + p[1] * qn[1] + p[2] * qn[2] + p[3] * qn[3],
      s = d < 0 ? -1 : 1;
    const m = [
      p[0] + (qn[0] * s - p[0]) * 0.6,
      p[1] + (qn[1] * s - p[1]) * 0.6,
      p[2] + (qn[2] * s - p[2]) * 0.6,
      p[3] + (qn[3] * s - p[3]) * 0.6,
    ];
    const n = Math.hypot(m[0], m[1], m[2], m[3]) || 1;
    view.gq = [m[0] / n, m[1] / n, m[2] / n, m[3] / n];
  }

  /* ---------- 소리와 진동 ---------- */
  const sfx = (() => {
    let ac = null,
      master = null,
      nbuf = null,
      muted = false;
    function init() {
      if (ac) {
        try {
          ac.resume();
        } catch (e) {}
        return;
      }
      try {
        const C = window.AudioContext || window.webkitAudioContext;
        if (!C) return;
        ac = new C();
        master = ac.createGain();
        master.gain.value = muted ? 0 : 0.5;
        master.connect(ac.destination);
        const len = Math.floor(ac.sampleRate * 0.5);
        nbuf = ac.createBuffer(1, len, ac.sampleRate);
        const d = nbuf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      } catch (e) {
        ac = null;
      }
    }
    function tone(type, f0, f1, dur, vol, delay) {
      if (!ac) return;
      const t = ac.currentTime + (delay || 0),
        o = ac.createOscillator(),
        g = ac.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      o.connect(g);
      g.connect(master);
      o.start(t);
      o.stop(t + dur + 0.02);
    }
    function noise(dur, vol, f0, f1) {
      if (!ac) return;
      const t = ac.currentTime,
        s = ac.createBufferSource(),
        f = ac.createBiquadFilter(),
        g = ac.createGain();
      s.buffer = nbuf;
      f.type = 'lowpass';
      f.frequency.setValueAtTime(f0, t);
      f.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t + dur);
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      s.connect(f);
      f.connect(g);
      g.connect(master);
      s.start(t);
      s.stop(t + dur + 0.02);
    }
    return {
      init,
      setMuted(m) {
        muted = m;
        if (master) master.gain.value = m ? 0 : 0.5;
      },
      shoot() {
        noise(0.08, 0.34, 2600, 260);
        tone('sine', 170, 60, 0.07, 0.3);
      }, // 소음기 달린 둔탁한 소리
      hit() {
        tone('triangle', 1300, 700, 0.04, 0.22);
      },
      head() {
        tone('triangle', 1900, 900, 0.07, 0.3);
      },
      kill() {
        noise(0.28, 0.4, 2400, 140);
        tone('sine', 200, 50, 0.26, 0.34);
      },
      hurt() {
        tone('sawtooth', 140, 50, 0.28, 0.4);
        noise(0.15, 0.3, 900, 150);
      },
      warn() {
        tone('square', 660, 660, 0.07, 0.09);
        tone('square', 880, 880, 0.07, 0.09, 0.1);
      },
      empty() {
        tone('square', 160, 120, 0.04, 0.15);
      },
      reload() {
        tone('square', 240, 180, 0.05, 0.14);
        tone('square', 300, 520, 0.05, 0.14, 0.7);
        tone('square', 520, 820, 0.06, 0.14, 1.35);
      },
      wave() {
        [392, 523, 659].forEach((f, i) => tone('triangle', f, f, 0.14, 0.2, i * 0.1));
      },
      over() {
        [392, 330, 262, 196].forEach((f, i) => tone('sawtooth', f, f * 0.97, 0.22, 0.18, i * 0.16));
      },
    };
  })();
  const vib = (p) => {
    try {
      if (navigator.vibrate) navigator.vibrate(p);
    } catch (e) {}
  };

  /* ---------- 게임 상태 ---------- */
  // h: 키(m), bulk: 체격 폭 배율. 적은 눈높이보다 1.6m 아래의 가상 바닥을 걸어온다
  const TYPES = {
    rusher: {
      h: 1.7,
      bulk: 0.9,
      hp: 2,
      speed: 4.2,
      hold: 5.5,
      every: 1.9,
      chargeT: 0.9,
      dmg: 5,
      score: 150,
      col: '255,122,69',
    },
    rifle: {
      h: 1.76,
      bulk: 1,
      hp: 3,
      speed: 2.4,
      hold: 9,
      every: 2.8,
      chargeT: 1.2,
      dmg: 8,
      score: 200,
      col: '255,59,92',
    },
    heavy: {
      h: 1.92,
      bulk: 1.32,
      hp: 9,
      speed: 1.3,
      hold: 13,
      every: 3.6,
      chargeT: 1.5,
      dmg: 16,
      score: 600,
      col: '186,120,255',
    },
  };
  const MAG = 30,
    RELOAD_MS = 1800,
    FIRE_GAP = 100,
    DRAG_SENS = 2.2;
  const S = {
    phase: 'menu',
    t: 0,
    hp: 100,
    ammo: MAG,
    reloading: false,
    reloadEnd: 0,
    lastShot: 0,
    score: 0,
    kills: 0,
    shots: 0,
    hits: 0,
    wave: 0,
    queue: [],
    spawnT: 0,
    breakT: 0,
    enemies: [],
    parts: [],
    pops: [],
    bolts: [],
    hurt: 0,
    hurtV: null,
    kick: 0,
    beam: 0,
    combo: 0,
    comboT: 0,
    holding: false,
    best: 0,
    muted: false,
    orient: 'auto',
    pausedAt: 0,
    ads: false,
    adsA: 0,
    track: false,
    dummy: 100,
    downT: 0,
    tags: [],
    person: null,
    aimZone: null,
    tagFlash: 0,
    tag: false,
    rival: '',
  };
  let sensitivity = 100,
    soloCamera = false,
    soloTrack = false,
    partyCamera = true,
    bestWave = 0,
    games = 0,
    wins = 0;
  let connection = null,
    online = false,
    localId = null,
    match = null,
    roomInfo = null;
  let session = 0,
    savedName = '',
    openPanel = '',
    startFocus = null,
    lastCountdown = 0,
    tagLoad = null,
    sway = 0,
    prevAz = 0;
  const keys = new Set(),
    stick = { x: 0, y: 0, id: null };
  const STORE = 'ar-drone-intercept:v1';
  try {
    const d = JSON.parse(localStorage.getItem(STORE) || '{}');
    if (typeof d.best === 'number') S.best = d.best;
    S.muted = !!d.muted;
    savedName = FieldArena.safeName(d.name);
    sensitivity = clamp(Number(d.sensitivity) || 100, 30, 180);
    bestWave = Number(d.wave) || 0;
    games = Number(d.games) || 0;
    wins = Number(d.wins) || 0;
    if (['auto', 'land', 'port'].includes(d.orient)) S.orient = d.orient;
  } catch (e) {}
  const save = () => {
    try {
      localStorage.setItem(
        STORE,
        JSON.stringify({
          best: S.best,
          muted: S.muted,
          orient: S.orient,
          name: savedName,
          sensitivity,
          wave: bestWave,
          games,
          wins,
        })
      );
    } catch (e) {}
  };

  function addEnemy(type, o) {
    const T = TYPES[type],
      vd = viewDir(),
      spread = rad(Math.min(180, 50 + S.wave * 22));
    const e = Object.assign(
      {
        type,
        T,
        az: wrap(vd.az + rand(-spread, spread)),
        dist: rand(20, 28),
        hp: T.hp,
        state: 'approach',
        atkT: 0,
        charge: 0,
        walk: rand(0, TAU),
        drift: rad(rand(3, 6)) * (Math.random() < 0.5 ? -1 : 1),
        driftT: rand(2, 4),
        flash: 0,
        shot: 0,
        c: [0, 0, -1],
        on: false,
        vis: false,
      },
      o || {}
    );
    S.enemies.push(e);
    return e;
  }
  const wpos = (e, h) => [Math.sin(e.az) * e.dist, -EYE + h, -Math.cos(e.az) * e.dist];
  // 발과 머리 꼭대기를 화면에 투영해 두면, 폰을 기울여도 사람이 중력 방향으로 똑바로 서 보인다
  function place(e) {
    const pf = proj(wpos(e, 0)),
      ph = proj(wpos(e, e.T.h));
    e.c = qrot(qInv, wpos(e, e.T.h * 0.68));
    e.vis = !!(pf && ph);
    e.on = false;
    if (!e.vis) return;
    const dx = ph.x - pf.x,
      dy = ph.y - pf.y,
      len = Math.hypot(dx, dy);
    e.fx = pf.x;
    e.fy = pf.y;
    e.s = len / e.T.h;
    e.ang = Math.atan2(dx, -dy);
    const mx = (pf.x + ph.x) / 2,
      my = (pf.y + ph.y) / 2,
      r = len * 0.7;
    e.on = len > 2 && mx > -r && mx < W + r && my > -r && my < H + r;
  }

  function nextWave() {
    S.wave++;
    S.queue = [];
    const n = 3 + Math.floor(S.wave * 1.5),
      heavyP = S.wave >= 3 ? Math.min(0.22, (S.wave - 2) * 0.06) : 0,
      rushP = Math.min(0.45, 0.15 + S.wave * 0.06);
    for (let i = 0; i < n; i++) {
      const r = Math.random();
      S.queue.push(r < heavyP ? 'heavy' : r < heavyP + rushP ? 'rusher' : 'rifle');
    }
    S.spawnT = S.wave === 1 ? 0.65 : 1.2;
    banner('WAVE ' + S.wave, '적 ' + n + '명 접근');
    sfx.wave();
  }
  function show(id) {
    for (const s of ['start', 'over', 'pause', 'hud']) $(s).hidden = s !== id;
  }
  function startGame(pvp = false) {
    const track = !pvp && soloTrack && view.cam && Tracker.running;
    online = pvp;
    resetControls();
    $('againBtn').hidden = false;
    document.querySelector('.bottom').hidden = false;
    $('hud').classList.toggle('online', pvp);
    $('stick').hidden = !pvp;
    $('zone').hidden = !pvp;
    $('modeChip').hidden = pvp;
    $('waveLabel').textContent = pvp ? 'ALIVE' : track ? 'TARGET' : 'WAVE';
    $('scoreTitle').textContent = pvp ? 'KILLS' : track ? 'HITS' : 'SCORE';
    hudCache.modeChip = '';
    $('pauseTitle').textContent = pvp ? '대전 메뉴' : '일시정지';
    $('pauseNote').textContent = pvp
      ? '메뉴를 열어도 대전은 계속됩니다. 나가면 탈락합니다.'
      : '대기실로 나가면 카메라도 꺼집니다.';
    $('toast').classList.remove('show');
    $('banner').classList.remove('show');
    S.lastShot = -Infinity;
    S.pausedAt = 0;
    S.reloadEnd = 0;
    S.t = 0;
    ensureWeapon();

    Object.assign(S, {
      phase: 'play',
      hp: 100,
      ammo: MAG,
      reloading: false,
      score: 0,
      kills: 0,
      shots: 0,
      hits: 0,
      wave: 0,
      queue: [],
      breakT: 0,
      enemies: [],
      parts: [],
      pops: [],
      bolts: [],
      hurt: 0,
      kick: 0,
      beam: 0,
      combo: 0,
      comboT: 0,
      holding: false,
      ads: false,
      adsA: 0,
      track,
      dummy: 100,
      downT: 0,
      tags: [],
      person: null,
      aimZone: null,
      tagFlash: 0,
      tag: false,
      rival: '',
    });
    $('adsBtn').classList.remove('on');
    $('adsBtn').setAttribute('aria-pressed', 'false');
    if (view.mode === 'drag') {
      view.az = 0;
      view.pitch = rad(-2.5);
      setDragQ();
    }
    updateGyro();
    qInv = qconj(view.q);
    prevAz = viewDir().az;
    sway = 0;
    ui.rot = wantRot();
    show('hud');
    resize();
    if (track) banner('사람 인식 테스트', '사람을 화면 가운데에 두고 쏘세요');
    else if (!pvp) nextWave();
  }
  function gameOver() {
    S.phase = 'over';
    S.holding = false;
    sfx.over();
    vib([120, 60, 200]);
    S.best = Math.max(S.score, S.best);
    bestWave = Math.max(bestWave, S.wave);
    save();
    $('scoreLabel').textContent = '점수';
    $('bestLabel').textContent = '최고 기록';
    $('overNote').hidden = true;
    $('againBtn').textContent = '다시 시작';

    $('overTitle').textContent = '웨이브 ' + S.wave + '에서 쓰러졌습니다';
    $('oScore').textContent = S.score.toLocaleString('ko-KR');
    $('oKills').textContent = S.kills;
    $('oAcc').textContent = (S.shots ? Math.round((S.hits / S.shots) * 100) : 0) + '%';
    $('oBest').textContent = S.best.toLocaleString('ko-KR');
    show('over');
    $('againBtn').focus();
  }
  function pause() {
    if (S.phase !== 'play') return;
    S.phase = 'pause';
    resetControls();
    if (online) sendControl();
    S.pausedAt = performance.now();
    if (S.track) Tracker.stop();
    show('pause');
    $('resumeBtn').focus();
  }
  function resume() {
    if (S.phase !== 'pause') return;
    const d = online ? 0 : performance.now() - S.pausedAt;
    S.reloadEnd += d;
    S.lastShot += d;
    S.phase = 'play';
    if (S.track) Tracker.start(video).catch(() => {});
    show('hud');
    layoutUi();
    sfx.init();
  }
  let wake = null,
    sensorsTried = false;
  function stopSensors() {
    heading = [0, 0, 0, 1];
    Tracker.stop();
    try {
      const s = video.srcObject;
      if (s) s.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
    } catch (e) {}
    try {
      window.removeEventListener('deviceorientation', onOrient, true);
    } catch (e) {}
    try {
      if (wake) wake.release();
    } catch (e) {}
    wake = null;
    view.mode = 'drag';
    view.cam = false;
    view.gyroSeen = false;
    view.gq = null;
    sensorsTried = false;
    document.body.classList.remove('cam-on');
  }
  function exitToMenu(keep = false) {
    if (keep !== true) {
      connection?.close();
      connection = null;
      match = null;
      roomInfo = null;
    }
    session++;
    online = false;
    tagLoad = null;
    Tracker.stop();
    resetControls();
    S.phase = 'menu';
    S.holding = false;
    if (keep !== true) {
      stopSensors();
      setBusy(false);
    }
    S.ads = false;
    S.adsA = 0;
    S.parts = [];
    S.pops = [];
    S.bolts = [];
    S.hurt = 0;
    $('startBtn').disabled = false;
    $('startBtn').querySelector('span').textContent = '작전 시작';
    S.enemies = [];
    ui.rot = 0;
    show('start');
    layoutUi();
    closePanel();
    ctx.clearRect(0, 0, W, H);
  }
  /* ---------- 사격 ---------- */
  function pickTarget() {
    const { az, el } = viewDir();
    let best = null;
    for (const e of S.enemies) {
      const [dx, , dz] = wpos(e, 0);
      const hit = FieldArena.intersect(dx, dz, az, el, e.T.h, e.T.bulk);
      if (hit && (!best || hit.d < best.d)) best = { e, ...hit };
    }
    return best;
  }
  function toggleAds(on) {
    if (S.phase !== 'play' || (online && !S.hp)) return;
    S.ads = typeof on === 'boolean' ? on : !S.ads;
    $('adsBtn').classList.toggle('on', S.ads);
    $('adsBtn').setAttribute('aria-pressed', String(S.ads));
  }
  function reload() {
    if (S.phase !== 'play' || S.reloading || S.ammo === MAG || !S.hp) return;
    if (online) {
      sendControl(false, true);
      return;
    }
    S.reloading = true;
    S.reloadEnd = performance.now() + RELOAD_MS;
    sfx.reload();
  }
  function burst(p, col, n, speed) {
    for (let i = 0; i < n; i++) {
      const d = dirv(rand(-Math.PI, Math.PI), rand(-1.2, 1.2)),
        s = rand(speed * 0.3, speed),
        life = rand(0.35, 0.8);
      S.parts.push({ p: p.slice(), v: [d[0] * s, d[1] * s + 1, d[2] * s], life, max: life, col });
    }
  }
  function fire() {
    if (online) {
      if (S.phase === 'play' && S.hp > 0) sendControl(true);
      return;
    }
    const now = performance.now();
    if (S.phase !== 'play' || S.reloading || now - S.lastShot < FIRE_GAP) return;
    if (S.ammo <= 0) {
      sfx.empty();
      reload();
      return;
    }
    S.ammo--;
    S.shots++;
    S.lastShot = now;
    S.kick = 1;
    S.beam = 1;
    sfx.shoot();
    vib(10);
    const t = pickTarget();
    if (t) {
      const e = t.e;
      S.hits++;
      e.hp -= t.head ? 3 : 1;
      e.flash = 1;
      const p = [t.x, t.y, t.z];
      if (e.hp <= 0) {
        S.enemies.splice(S.enemies.indexOf(e), 1);
        S.kills++;
        S.combo = S.comboT > 0 ? Math.min(5, S.combo + 1) : 1;
        S.comboT = 3;
        const far = e.dist > 15 ? 1.5 : 1,
          pts = Math.round(e.T.score * S.combo * far * (t.head ? 1.5 : 1));
        S.score += pts;
        for (const h of [0.25, 0.68, 0.92]) burst(wpos(e, e.T.h * h), e.T.col, 8, 5); // 쓰러지는 대신 빛 조각으로 흩어진다
        burst(p, BONE, 8, 4);
        S.pops.push({
          p,
          text:
            '+' +
            pts +
            (t.head ? '  헤드샷' : '') +
            (S.combo > 1 ? '  x' + S.combo : '') +
            (far > 1 ? '  원거리' : ''),
          life: 1.2,
        });
        sfx.kill();
        vib(30);
      } else {
        burst(p, BONE, 5, 3);
        if (t.head) sfx.head();
        else sfx.hit();
      }
    }
    if (S.track) tagShot();
    if (S.ammo === 0) reload();
  }
  function enemyFire(e) {
    e.shot = 1;
    S.bolts.push({ p: wpos(e, e.T.h * 0.68), t: 0 });
    S.hp = Math.max(0, S.hp - e.T.dmg);
    S.hurt = 1;
    S.hurtV = wpos(e, e.T.h * 0.68);
    S.combo = 0;
    S.comboT = 0;
    sfx.hurt();
    vib([50, 40, 50]);
    if (S.hp <= 0) gameOver();
  }

  /* ---------- 사람 인식 테스트 ---------- */
  // 인식 결과(영상 기준 0~1 좌표)를 화면 픽셀로 옮긴다. 영상은 화면을 꽉 채우도록(cover) 깔려 있다.
  function personShapes() {
    const p = Tracker.person();
    if (!p || !video.videoWidth) return null;
    const s = Math.max(W / video.videoWidth, H / video.videoHeight),
      dw = video.videoWidth * s,
      dh = video.videoHeight * s,
      ox = (W - dw) / 2,
      oy = (H - dh) / 2;
    return Tracker.shapes(p.lm.map((q) => ({ x: ox + q.x * dw, y: oy + q.y * dh, v: q.v })));
  }
  // 대전과 같은 피해량. 총알은 항상 화면 중앙으로 나간다.
  const TAG_DMG = { head: 38, body: 17, limb: 11 },
    TAG_NAME = { head: '머리', body: '몸통', limb: '팔다리' };
  const aimPad = (sp) => Math.max(3, sp.L * 0.04);
  function tagShot() {
    const sp = personShapes(),
      z = sp ? Tracker.zone(sp, W / 2, H / 2, aimPad(sp)) : null;
    if (S.tags.length > 5) S.tags.shift();
    if (!z) {
      S.tags.push({ text: sp ? '빗나감' : '사람 없음', life: 0.7, miss: true });
      return;
    }
    S.hits++;
    S.tagFlash = 1;
    vib(20);
    if (z === 'head') sfx.head();
    else sfx.hit();
    if (S.downT > 0) {
      S.tags.push({ text: '명중', life: 0.9 });
      return;
    }
    const d = TAG_DMG[z];
    S.dummy = Math.max(0, S.dummy - d);
    S.tags.push({ text: (z === 'head' ? '헤드샷' : TAG_NAME[z]) + '  -' + d, life: 0.9 });
    if (!S.dummy) {
      S.kills++;
      S.downT = 2;
      sfx.kill();
      vib(40);
      banner('제압', '표적 체력을 다시 채웁니다');
    }
  }
  function aimZoneNow() {
    const sp = personShapes();
    return sp ? Tracker.zone(sp, W / 2, H / 2, aimPad(sp)) : null;
  }
  function trackUpdate(dt) {
    Tracker.setRotation(ui.rot);
    S.person = personShapes();
    S.aimZone = S.person ? Tracker.zone(S.person, W / 2, H / 2, aimPad(S.person)) : null;
    S.tagFlash = Math.max(0, S.tagFlash - dt * 6);
    for (const t of S.tags) t.life -= dt;
    S.tags = S.tags.filter((t) => t.life > 0);
    if (S.downT > 0) {
      S.downT -= dt;
      if (S.downT <= 0) S.dummy = 100;
    }
  }
  // 인식한 사람의 판정 영역과 이름표. 영상과 같은 화면 좌표에 그린다.
  function drawTrack() {
    const sp = S.person;
    if (!sp) return;
    const hot = !!S.aimZone,
      line = hot ? '#ff4b39' : 'rgba(239,233,220,.92)',
      fill = hot ? 'rgba(255,75,57,.12)' : 'rgba(239,233,220,.08)';
    ctx.save();
    if (!S.tag) {
      ctx.lineCap = 'round';
      ctx.strokeStyle = fill;
      for (const s of [sp.torso, ...sp.limbs]) {
        ctx.lineWidth = s.r * 2;
        ctx.beginPath();
        ctx.moveTo(s.ax, s.ay);
        ctx.lineTo(s.bx, s.by);
        ctx.stroke();
      }
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(sp.head.x, sp.head.y, sp.head.r, 0, TAU);
      ctx.fill();
    }
    ctx.lineCap = 'butt';
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = line;
    const m = 6,
      x0 = sp.box.x0 - m,
      y0 = sp.box.y0 - m,
      x1 = sp.box.x1 + m,
      y1 = sp.box.y1 + m,
      c = Math.max(10, Math.min(x1 - x0, y1 - y0) * 0.18);
    ctx.beginPath();
    ctx.moveTo(x0, y0 + c);
    ctx.lineTo(x0, y0);
    ctx.lineTo(x0 + c, y0);
    ctx.moveTo(x1 - c, y0);
    ctx.lineTo(x1, y0);
    ctx.lineTo(x1, y0 + c);
    ctx.moveTo(x1, y1 - c);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x1 - c, y1);
    ctx.moveTo(x0 + c, y1);
    ctx.lineTo(x0, y1);
    ctx.lineTo(x0, y1 - c);
    ctx.stroke();
    // 이름표는 사용자가 보는 방향 기준으로 머리 위에 둔다. 거리는 어깨~골반을 0.5m로 본 어림값.
    const off = sp.head.r + 20,
      dist = (0.5 * F) / sp.L;
    ctx.translate(sp.head.x + Math.sin(rad(ui.rot)) * off, sp.head.y - Math.cos(rad(ui.rot)) * off);
    ctx.rotate(rad(ui.rot));
    ctx.font = '700 14px Barlow,"Arial Narrow","Malgun Gothic",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const text =
      (S.tag ? S.rival || '상대' : '사람') +
      ' · 약 ' +
      (dist < 10 ? dist.toFixed(1) : Math.round(dist)) +
      ' m' +
      (hot ? ' · ' + TAG_NAME[S.aimZone] : '');
    const w = ctx.measureText(text).width + 14;
    ctx.fillStyle = 'rgba(8,12,16,.74)';
    ctx.fillRect(-w / 2, -11, w, 22);
    ctx.fillStyle = line;
    ctx.fillText(text, 0, 1);
    ctx.restore();
  }
  function drawTrackUi() {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 15px Barlow,"Arial Narrow","Malgun Gothic",sans-serif';
    if (!S.person) {
      const text = S.tag ? '상대를 찾는 중' : '사람을 찾는 중',
        w = ctx.measureText(text).width + 18;
      ctx.fillStyle = 'rgba(8,12,16,.74)';
      ctx.fillRect(ui.W / 2 - w / 2, ui.H * 0.24 - 13, w, 26);
      ctx.fillStyle = 'rgba(239,233,220,.9)';
      ctx.fillText(text, ui.W / 2, ui.H * 0.24 + 1);
    }
    ctx.translate(ui.W / 2, ui.H / 2);
    if (S.tagFlash > 0) {
      ctx.globalAlpha = S.tagFlash;
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2.4;
      ctx.rotate(Math.PI / 4);
      for (let i = 0; i < 4; i++) {
        ctx.rotate(Math.PI / 2);
        ctx.beginPath();
        ctx.moveTo(7, 0);
        ctx.lineTo(16, 0);
        ctx.stroke();
      }
      ctx.rotate(-Math.PI / 4);
    }
    ctx.font = '700 17px Barlow,"Arial Narrow","Malgun Gothic",sans-serif';
    S.tags.forEach((t, i) => {
      ctx.globalAlpha = Math.min(1, t.life * 3);
      ctx.fillStyle = t.miss ? 'rgba(239,233,220,.8)' : AMBER;
      ctx.fillText(t.text, 0, -46 - (S.tags.length - 1 - i) * 21 - (1 - t.life) * 8);
    });
    ctx.restore();
  }

  /* ---------- 갱신 ---------- */
  function update(dt) {
    updateGyro();

    qInv = qconj(view.q);
    const r = wantRot();
    if (r !== ui.rot) {
      ui.rot = r;
      layoutUi();
      qInv = qconj(view.q);
    }
    const turn = wrap(viewDir().az - prevAz);
    prevAz = viewDir().az;
    sway += (clamp(-turn * 0.095, -0.012, 0.012) - sway) * Math.min(1, dt * 14);
    S.adsA = clamp(S.adsA + ((S.ads && !S.reloading && S.phase === 'play' ? 1 : -1) * dt) / 0.16, 0, 1);
    if (S.tag && S.phase === 'play') trackUpdate(dt);
    if (online) {
      for (const e of S.enemies) {
        const l = Math.min(1, dt * 23);
        e.az = wrap(e.az + wrap(e.destAz - e.az) * l);
        e.dist += (e.destDist - e.dist) * l;
        e.shot = Math.max(0, e.shot - dt * 7);
        e.flash = Math.max(0, e.flash - dt * 6);
        place(e);
      }
      S.hurt = Math.max(0, S.hurt - dt * 1.6);
      S.kick = Math.max(0, S.kick - dt * 10);
      S.beam = Math.max(0, S.beam - dt * 14);
      return;
    }

    for (const e of S.enemies) {
      e.flash = Math.max(0, e.flash - dt * 6);
      e.shot = Math.max(0, e.shot - dt * 7);

      e.driftT -= dt;
      if (e.driftT <= 0) {
        e.drift = -e.drift * rand(0.8, 1.2);
        e.driftT = rand(2, 4);
      }
      if (e.state === 'approach') {
        e.walk += dt * (4 + e.T.speed * 1.6);
        e.dist -= e.T.speed * dt;
        e.az = wrap(e.az + e.drift * dt);
        if (e.dist <= e.T.hold) {
          e.dist = e.T.hold;
          e.state = 'hold';
          e.atkT = rand(0.8, 2);
          e.drift *= 1.8;
        }
      } else if (e.charge > 0) {
        e.charge += dt / e.T.chargeT;
        if (e.charge >= 1) {
          e.charge = 0;
          e.atkT = e.T.every * rand(0.8, 1.2);
          enemyFire(e);
          if (S.phase !== 'play') break;
        }
      } else {
        e.walk += dt * 5;
        e.az = wrap(e.az + e.drift * dt);
        e.atkT -= dt;
        if (e.atkT <= 0) {
          e.charge = 0.001;
          sfx.warn();
        }
      }
    }
    for (const e of S.enemies) place(e);
    for (const p of S.parts) {
      p.life -= dt;
      p.v[1] -= 5 * dt;
      p.p[0] += p.v[0] * dt;
      p.p[1] += p.v[1] * dt;
      p.p[2] += p.v[2] * dt;
    }
    S.parts = S.parts.filter((p) => p.life > 0);
    for (const p of S.pops) {
      p.life -= dt;
      p.p[1] += dt * 0.9;
    }
    S.pops = S.pops.filter((p) => p.life > 0);
    for (const b of S.bolts) b.t += dt / 0.2;
    S.bolts = S.bolts.filter((b) => b.t < 1);
    S.hurt = Math.max(0, S.hurt - dt * 1.6);
    S.kick = Math.max(0, S.kick - dt * 11);
    S.beam = Math.max(0, S.beam - dt * 14);
    if (S.phase !== 'play') return;
    if (S.comboT > 0) {
      S.comboT -= dt;
      if (S.comboT <= 0) S.combo = 0;
    }
    const now = performance.now();
    if (S.reloading && now >= S.reloadEnd) {
      S.reloading = false;
      S.ammo = MAG;
    }
    if (S.holding) fire();
    if (S.track) {
      trackUpdate(dt);
      return;
    }
    const maxAlive = Math.min(7, 2 + Math.ceil(S.wave / 1.5));
    if (S.queue.length) {
      S.spawnT -= dt;
      if (S.spawnT <= 0 && S.enemies.length < maxAlive) {
        place(
          addEnemy(
            S.queue.shift(),
            S.wave === 1 && S.enemies.length === 0 && S.kills === 0
              ? { az: viewDir().az + rad(2), dist: 14 }
              : null
          )
        );
        S.spawnT = Math.max(0.7, 2.3 - S.wave * 0.15);
      }
    } else if (!S.enemies.length) {
      if (S.breakT <= 0) {
        S.breakT = 2.8;
        const heal = Math.min(20, 100 - S.hp);
        S.hp += heal;
        banner('구역 확보', heal ? 'HP +' + heal : '다음 웨이브 대기');
      } else {
        S.breakT -= dt;
        if (S.breakT <= 0) nextWave();
      }
    }
  }

  /* ---------- 그리기: 배경과 적 ---------- */
  function loadImg(src) {
    const img = new Image();
    img.onload = () => {
      img.ok = true;
    };
    img.src =
      'assets/' + src + '.webp' + (['hip', 'portrait', 'optic', 'scope-tall'].includes(src) ? '?v=5.1' : '');
    return img;
  }
  const IMG = {
    cover: loadImg('drums'),
    yard: loadImg('depot'),
    rival: loadImg('rival'),
    hip: loadImg('hip'),
    portrait: loadImg('portrait'),
    ads: loadImg('optic'),
    adsTall: loadImg('scope-tall'),
  };
  const sightUp = () => S.adsA > 0.88;
  let rig = null,
    attempted = false,
    slowFrames = 0,
    settleUntil = 0;
  function ensureWeapon() {
    if (attempted) return;
    attempted = true;
    try {
      rig = window.createViewmodel();
    } catch (e) {
      console.warn('3D unavailable. Using the prerendered CF-07.', e.message);
    }
  }
  function drawBackdrop() {
    const u = qrot(qInv, [0, 1, 0]),
      n = Math.max(0.01, Math.hypot(u[0], u[1]));
    const ang = Math.atan2(u[0], u[1]),
      vd = viewDir(),
      scroll = vd.az * F;
    const tile = F * Math.PI,
      height = tile / 2.8;
    const x = -tile / 2 - scroll,
      y = -height * 0.51;
    const extent = Math.hypot(W, H) * 0.52;
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.rotate(ang);
    ctx.translate(0, clamp((-u[2] * F) / n, -extent - height, extent + height));
    ctx.fillStyle = '#808fa1';
    ctx.fillRect(-extent, -4 * height, extent * 2, 4 * height);
    ctx.fillStyle = '#353d47';
    ctx.fillRect(-extent, 0, extent * 2, 4 * height);
    if (IMG.yard.ok)
      for (let i = -2; i <= 2; i++) {
        const start = x + i * tile;
        if (start > extent || start + tile < -extent) continue;
        ctx.save();
        ctx.translate(start + (i % 2 ? tile : 0), 0);
        if (i % 2) ctx.scale(-1, 1);
        ctx.drawImage(IMG.yard, 0, y, tile + 0.5, height);
        // Fade to sky/ground at steep viewing angles.
        const g = ctx.createLinearGradient(0, y, 0, y + height);
        g.addColorStop(0, '#808fa1');
        g.addColorStop(0.095, '#808fa100');
        g.addColorStop(0.85, '#353d4700');
        g.addColorStop(1, '#353d47');
        ctx.fillStyle = g;
        ctx.fillRect(0, y - 1, tile + 1, height + 2);
        ctx.restore();
      }
    ctx.restore();
    if (online && match && !match.tag) drawZone();
    const vignette = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, extent);
    vignette.addColorStop(0.4, '#02081400');
    vignette.addColorStop(1, '#0208147a');
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, W, H);
  }
  function drawZone() {
    const p = match.players.find((q) => q.id === localId);
    if (!p) return;
    const r = match.radius;
    ctx.save();
    ctx.lineWidth = 2;
    // Virtual ground markers give parallax and indicate the shrinking perimeter.
    for (let i = 0; i < 88; i++) {
      const a = (i / 88) * TAU,
        b = ((i + 0.84) / 88) * TAU;
      const at = (angle, h) => proj([Math.sin(angle) * r - p.x, h - EYE, Math.cos(angle) * r - p.z]);
      const A = at(a, 0),
        B = at(b, 0),
        C = at(b, 1.95),
        D = at(a, 1.95);
      if (!A || !B || !C || !D) continue;
      ctx.strokeStyle = '#ff623dc0';
      ctx.beginPath();
      ctx.moveTo(A.x, A.y);
      ctx.lineTo(B.x, B.y);
      ctx.stroke();
      ctx.lineTo(C.x, C.y);
      ctx.lineTo(D.x, D.y);
      ctx.closePath();
      ctx.fillStyle = '#ff652018';
      ctx.fill();
    }
    for (let i = -12; i <= 12; i += 4)
      for (let j = -12; j <= 12; j += 4) {
        if (i * i + j * j > r * r) continue;
        const gp = proj([i - p.x, -EYE, j - p.z]);
        if (gp && gp.c[2] < -1) {
          const k = F / -gp.c[2];
          ctx.fillStyle = '#e5dcc254';
          ctx.fillRect(gp.x - k * 0.12, gp.y, k * 0.24, k * 0.016);
        }
      }
    ctx.restore();
  }
  function drawSoldier(e) {
    const T = e.T,
      h = e.s * T.h,
      w = h * 0.502 * (0.75 + 0.25 * T.bulk);
    const hot = e.charge > 0;
    ctx.save();
    ctx.translate(e.fx, e.fy);
    ctx.rotate(e.ang);
    ctx.save();
    ctx.scale(1, 0.24);
    const shadow = ctx.createRadialGradient(0, 0, 0, 0, 0, w * 0.65);
    shadow.addColorStop(0, '#020408a8');
    shadow.addColorStop(1, '#02040800');
    ctx.fillStyle = shadow;
    ctx.fillRect(-w, -w, 2 * w, 2 * w);
    ctx.restore();
    const y = e.state === 'approach' ? -Math.abs(Math.sin(e.walk)) * h * 0.019 : 0;
    ctx.translate(0, y);
    if (IMG.rival.ok) {
      ctx.drawImage(IMG.rival, -w / 2, -h, w, h);
      if (e.flash > 0) {
        ctx.save();
        ctx.globalAlpha = 0.6 * e.flash;
        ctx.globalCompositeOperation = 'lighter';
        ctx.drawImage(IMG.rival, -w / 2, -h, w, h);
        ctx.restore();
      }
    } else {
      ctx.fillStyle = '#252e38';
      ctx.fillRect(-w * 0.23, -h, w * 0.46, h);
    }
    if (e.shot > 0) {
      const flash = ctx.createRadialGradient(0, -h * 0.8, 0, 0, -h * 0.8, 0.19 * h);
      flash.addColorStop(0, '#fff');
      flash.addColorStop(0.26, '#ffd887');
      flash.addColorStop(1, '#ff472600');
      ctx.globalAlpha = e.shot;
      ctx.fillStyle = flash;
      ctx.fillRect(-0.21 * h, -h, 0.42 * h, 0.4 * h);
      ctx.globalAlpha = 1;
    }
    if (hot) {
      ctx.beginPath();
      ctx.arc(0, -h * 0.67, (0.58 - 0.42 * e.charge) * h, 0, TAU);
      ctx.strokeStyle = 'rgba(255,59,45,' + (0.45 + 0.55 * e.charge) + ')';
      ctx.lineWidth = clamp(h * 0.019, 1.5, 4);
      ctx.stroke();
    }
    const bw = clamp(h * 0.33, 26, 80),
      by = -h - 11;
    if (e.covered) {
      ctx.restore();
      return;
    }
    ctx.fillStyle = '#0a0e14ce';
    ctx.fillRect(-bw / 2 - 1, by - 1, bw + 2, 5);
    ctx.fillStyle = online ? '#ff623c' : 'rgb(' + T.col + ')';
    ctx.fillRect(-bw / 2, by, bw * clamp(e.hp / (online ? 100 : T.hp), 0, 1), 3);
    if (!e.covered && (e.name || e.type !== 'rifle')) {
      ctx.font = 'bold 13px "Malgun Gothic",sans-serif';
      ctx.textAlign = 'center';
      ctx.shadowBlur = 4;
      ctx.shadowColor = '#000';
      ctx.fillStyle = '#fff';
      ctx.fillText(e.name || (e.type === 'heavy' ? '중장갑' : '돌격병'), 0, by - 6);
    }
    ctx.restore();
  }
  function drawWeapon() {
    const w = ui.W,
      h = ui.H,
      a = S.adsA,
      progress = S.reloading ? clamp(1 - (S.reloadEnd - performance.now()) / RELOAD_MS, 0, 1) : 0;
    let muzzle = null;
    if (rig) {
      try {
        muzzle = rig.draw(ctx, w, h, a, S.t, S.kick, progress, S.beam, sway);
      } catch (_) {
        rig = null;
      }
    }
    if (!muzzle) {
      // Same camera and optic centres as the real-time model. Scale uniformly
      // about the centre so the sight never walks off the shot as the phone turns.
      const tall = w < h,
        raised = a >= 0.55;
      const img = raised ? (tall ? IMG.adsTall : IMG.ads) : tall ? IMG.portrait : IMG.hip;
      if (!img.ok) return;
      const dh = h,
        dw = (dh * img.naturalWidth) / img.naturalHeight;
      const drop = Math.sin(Math.PI * progress) * h * 0.22;
      const shift = raised ? 0 : (Math.sin(S.t * 1.16) * 0.003 + sway) * h;
      const dy = raised ? 0 : drop - S.kick * 0.006 * h;
      const scale = 1 + S.kick * (raised ? 0.045 : 0.023);
      ctx.save();
      ctx.translate(w * 0.5 + shift, h * 0.5 + dy);
      ctx.scale(scale, scale);
      ctx.drawImage(img, -dw * 0.5, -dh * 0.5, dw, dh);
      ctx.restore();
      muzzle = {
        x: w * 0.5 + shift + (tall ? 0.0561358 : 0.1344861) * dh * scale,
        y: h * 0.5 + dy + (tall ? 0.11646 : 0.125445) * dh * scale,
      };
    }
    if (sightUp() && !S.reloading) {
      // Collimated point only, on the same axis as viewDir(). The lens is clear.
      const x = w * 0.5,
        y = h * 0.5,
        r = clamp(Math.min(w, h) * 0.0035, 1.65, 2.65);
      ctx.save();
      ctx.globalAlpha = clamp((a - 0.88) / 0.12, 0, 1);
      const bloom = ctx.createRadialGradient(x, y, 0, x, y, r * 3.8);
      bloom.addColorStop(0, '#ff2000ef');
      bloom.addColorStop(0.34, '#ff170267');
      bloom.addColorStop(1, '#ff130000');
      ctx.fillStyle = bloom;
      ctx.fillRect(x - r * 4, y - r * 4, 8 * r, 8 * r);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fillStyle = '#ff231b';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, r * 0.48, 0, TAU);
      ctx.fillStyle = '#ff8a66';
      ctx.fill();
      ctx.restore();
    }
    if (S.beam > 0 && a < 0.5) {
      const m = Math.min(w, h) * 0.095;
      ctx.save();
      ctx.translate(muzzle.x, muzzle.y);
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, m);
      g.addColorStop(0, '#fffada');
      g.addColorStop(0.21, '#ffbc4d');
      g.addColorStop(1, '#fb491000');
      ctx.globalAlpha = S.beam;
      ctx.fillStyle = g;
      ctx.fillRect(-m, -m, 2 * m, 2 * m);
      for (let i = 0; i < 6; i++) {
        ctx.rotate(TAU / 6);
        ctx.beginPath();
        ctx.moveTo(-m * 0.08, 0);
        ctx.lineTo(0, -m * rand(0.3, 0.95));
        ctx.lineTo(m * 0.08, 0);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  /* ---------- 화살표와 레이더 ---------- */
  const uiSpace = (fn) => {
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.rotate(rad(ui.rot));
    ctx.translate(-ui.W / 2, -ui.H / 2);
    fn();
    ctx.restore();
  };
  function drawArrows() {
    const hw = ui.W / 2 - 30,
      hh = Math.max(60, ui.H / 2 - (ui.land ? 100 : 150)),
      cr = Math.cos(rad(-ui.rot)),
      sr = Math.sin(rad(-ui.rot));
    for (const e of S.enemies) {
      if (e.on) continue;
      const px = e.c[0],
        py = -e.c[1];
      let dx = px * cr - py * sr,
        dy = px * sr + py * cr;
      const n = Math.hypot(dx, dy);
      if (n < 1e-4) {
        dx = 1;
        dy = 0;
      } else {
        dx /= n;
        dy /= n;
      }
      const k = Math.min(hw / Math.max(1e-6, Math.abs(dx)), hh / Math.max(1e-6, Math.abs(dy))),
        hot = e.charge > 0,
        s = hot ? 15 : 10;
      ctx.save();
      ctx.translate(ui.W / 2 + dx * k, ui.H / 2 + dy * k);
      ctx.rotate(Math.atan2(dy, dx));
      ctx.globalAlpha = hot ? 0.6 + 0.4 * Math.sin(S.t * 18) : 0.8;
      ctx.fillStyle = hot ? HOSTILE : AMBER;
      ctx.beginPath();
      ctx.moveTo(s, 0);
      ctx.lineTo(-s * 0.7, -s * 0.75);
      ctx.lineTo(-s * 0.3, 0);
      ctx.lineTo(-s * 0.7, s * 0.75);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }
  function drawRadar() {
    if (!radar) return;
    const R = radar.r,
      vd = viewDir(),
      half = Math.atan(ui.W / 2 / F);
    ctx.save();
    ctx.translate(radar.x, radar.y);
    ctx.rotate(rad(ui.rot));
    ctx.beginPath();
    ctx.arc(0, 0, R, 0, TAU);
    ctx.fillStyle = 'rgba(10,15,20,.66)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(' + BONE + ',.28)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.5, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, R, -Math.PI / 2 - half, -Math.PI / 2 + half);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255,103,49,.2)';
    ctx.fill();
    if (online && match && !match.tag) {
      const me = match.players.find((p) => p.id === localId),
        sc = (R - 5) / 31;
      const cos = Math.cos(vd.az),
        sin = Math.sin(vd.az);
      ctx.save();
      ctx.translate((-me.x * cos - me.z * sin) * sc, (me.x * sin - me.z * cos) * sc);
      ctx.beginPath();
      ctx.arc(0, 0, match.radius * sc, 0, TAU);
      ctx.strokeStyle = '#f1f7ff';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
    }
    for (const e of S.enemies) {
      const a = wrap(e.az - vd.az),
        d = Math.min(1, e.dist / (online ? 31 : 28)) * (R - 5);
      ctx.beginPath();
      ctx.arc(Math.sin(a) * d, -Math.cos(a) * d, e.type === 'heavy' ? 4 : 3, 0, TAU);
      ctx.fillStyle = e.charge > 0 && Math.sin(S.t * 18) > 0 ? '#fff' : HOSTILE;
      ctx.fill();
    }
    ctx.fillStyle = AMBER;
    ctx.beginPath();
    ctx.moveTo(0, -5);
    ctx.lineTo(4, 4);
    ctx.lineTo(-4, 4);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  function drawHitInfo() {
    ctx.save();
    ctx.translate(ui.W / 2, ui.H / 2);
    ctx.font = '700 15px Barlow,"Arial Narrow","Malgun Gothic",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const off = sightUp() ? Math.min(140, ui.H * 0.155) : 54;
    if (S.combo > 1) {
      ctx.fillStyle = AMBER;
      ctx.fillText('x' + S.combo, 0, -off);
    }
    if (S.reloading) {
      ctx.fillStyle = AMBER;
      ctx.fillText('장전 중', 0, 54);
    }
    ctx.restore();
  }
  function drawCover(c) {
    const pf = proj([c.dx, -EYE, c.dz]),
      ph = proj([c.dx, c.h - EYE, c.dz]);
    if (!pf || !ph) return;
    const dy = pf.y - ph.y,
      dx = ph.x - pf.x,
      h = Math.hypot(dx, dy);
    const w = ((2 * c.r) / c.h) * h,
      iw = w * 1.675;
    if (pf.x < -iw || pf.x > W + iw || h > Math.max(H, W) * 16) return;
    ctx.save();
    ctx.translate(pf.x, pf.y);
    ctx.rotate(Math.atan2(dx, dy));
    ctx.fillStyle = '#050a0e66';
    ctx.beginPath();
    ctx.ellipse(0, 0, w * 0.63, w * 0.12, 0, 0, TAU);
    ctx.fill();
    if (IMG.cover.ok) ctx.drawImage(IMG.cover, -iw / 2, -h * 1.01, iw, h * 1.023);
    else {
      ctx.fillStyle = '#3d484f';
      ctx.fillRect(-w / 2, -h, w, h);
    }
    ctx.restore();
  }
  function drawWorld() {
    for (const e of S.enemies) place(e);
    const items = S.enemies.filter((e) => e.on);
    if (online && match) {
      const me = match.players.find((q) => q.id === localId);
      for (const c of match.tag ? [] : FieldArena.cover) {
        const dx = c.x - me.x,
          dz = c.z - me.z;
        items.push({ ...c, dx, dz, dist: Math.hypot(dx, dz), obstacle: true });
      }
    }
    for (const e of items.sort((a, b) => b.dist - a.dist)) {
      if (e.obstacle) drawCover(e);
      else drawSoldier(e);
    }
    for (const b of S.bolts) {
      const p = proj(b.p);
      if (!p) continue;
      const tx = W / 2,
        ty = H / 2,
        a = b.t,
        a0 = Math.max(0, a - 0.35);
      ctx.strokeStyle = 'rgba(255,59,92,' + (1 - a * 0.5) + ')';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(p.x + (tx - p.x) * a0, p.y + (ty - p.y) * a0);
      ctx.lineTo(p.x + (tx - p.x) * a, p.y + (ty - p.y) * a);
      ctx.stroke();
    }
    for (const p of S.parts) {
      const q = proj(p.p);
      if (!q) continue;
      const s = clamp((F * 0.07) / -q.c[2], 1.5, 9);
      ctx.fillStyle = 'rgba(' + p.col + ',' + p.life / p.max + ')';
      ctx.fillRect(q.x - s / 2, q.y - s / 2, s, s);
    }
    ctx.font = '700 17px Barlow,"Arial Narrow","Malgun Gothic",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const p of S.pops) {
      const q = proj(p.p);
      if (!q) continue;
      ctx.save();
      ctx.translate(q.x, q.y);
      ctx.rotate(rad(ui.rot));
      ctx.fillStyle = 'rgba(255,103,49,' + Math.min(1, p.life * 2) + ')';
      ctx.fillText(p.text, 0, 0);
      ctx.restore();
    }
  }
  function render() {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    if (view.cam) {
      ctx.clearRect(0, 0, W, H);
      if (online && match && !match.tag) drawZone();
    } else drawBackdrop();
    drawWorld();
    if (S.phase !== 'play') return;
    if (S.track || (S.tag && S.hp)) drawTrack();
    if (!online || S.hp) uiSpace(drawWeapon);
    if (S.hurt > 0) {
      const g = ctx.createRadialGradient(
        W / 2,
        H / 2,
        Math.min(W, H) * 0.25,
        W / 2,
        H / 2,
        Math.hypot(W, H) * 0.55
      );
      g.addColorStop(0, 'rgba(255,59,92,0)');
      g.addColorStop(1, 'rgba(255,59,92,' + 0.6 * S.hurt + ')');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      if (S.hurtV) {
        const c = qrot(qInv, S.hurtV),
          an = Math.atan2(-c[1], c[0]);
        ctx.strokeStyle = 'rgba(255,59,92,' + S.hurt + ')';
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.arc(W / 2, H / 2, Math.min(W, H) * 0.3, an - 0.45, an + 0.45);
        ctx.stroke();
      }
    }
    uiSpace(() => {
      drawArrows();
      drawHitInfo();
      if (S.track || (S.tag && S.hp)) drawTrackUi();
    });
    drawRadar();
  }

  /* ---------- HUD ---------- */
  const hudCache = {};
  function setText(id, v) {
    if (hudCache[id] !== v) {
      hudCache[id] = v;
      $(id).textContent = v;
    }
  }
  function hud() {
    if (S.phase !== 'play') return;
    setText('hpNum', String(S.hp));
    setText('waveNum', String(S.tag ? S.dummy : online ? S.alive : S.track ? S.dummy : S.wave));
    setText(
      'scoreNum',
      S.track || S.tag ? S.hits + '/' + S.shots : (online ? S.kills : S.score).toLocaleString('ko-KR')
    );
    if (S.track) setText('modeChip', 'AR  ·  사람 인식  ·  초당 ' + Math.round(Tracker.rate) + '회');
    setText('ammoNum', String(S.ammo));
    if (hudCache.hpW !== S.hp) {
      hudCache.hpW = S.hp;
      $('hpFill').style.width = S.hp + '%';
      $('vit').classList.toggle('low', S.hp <= 35);
    }
    const rb = $('reloadBtn');
    rb.classList.toggle('empty', S.ammo === 0 && !S.reloading);
    rb.style.setProperty(
      '--p',
      S.reloading
        ? clamp(1 - (S.reloadEnd - performance.now()) / RELOAD_MS, 0, 1).toFixed(3)
        : (S.ammo / MAG).toFixed(3)
    );
  }
  let bannerTimer = 0,
    toastTimer = 0;
  function banner(main, sub) {
    const b = $('banner');
    b.textContent = '';
    const m = document.createElement('strong');
    m.textContent = main;
    b.appendChild(m);
    if (sub) {
      const s = document.createElement('span');
      s.textContent = sub;
      b.appendChild(s);
    }
    b.classList.add('show');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => b.classList.remove('show'), 1900);
  }
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 5200);
  }
  function setSnd() {
    $('sndBtn')
      .querySelector('use')
      .setAttribute('href', S.muted ? '#muted' : '#sound');
    $('sndBtn').setAttribute('aria-label', S.muted ? '소리 켜기' : '소리 끄기');
    $('toggleSound').textContent = S.muted ? '꺼짐' : '켜짐';
    $('sndBtn2').textContent = S.muted ? '소리 꺼짐' : '소리 켜짐';
    $('sndBtn2').setAttribute('aria-pressed', String(!S.muted));
    sfx.setMuted(S.muted);
  }
  const ORIENT_LABEL = { auto: '화면 자동', land: '화면 가로', port: '화면 세로' };
  function setOrient(o) {
    if (o) {
      S.orient = o;
      save();
    }
    $('orientBtn3').textContent = $('orientBtn2').textContent = ORIENT_LABEL[S.orient];
    const r = wantRot();
    if (r !== ui.rot) {
      ui.rot = r;
      layoutUi();
    }
  }
  function cycleOrient() {
    setOrient({ auto: 'land', land: 'port', port: 'auto' }[S.orient]);
    if (S.phase === 'play')
      toast(
        S.orient === 'auto'
          ? '폰을 쥔 방향에 맞춰 화면이 자동으로 돌아갑니다.'
          : S.orient === 'land'
            ? '가로 화면으로 고정했습니다. 폰을 옆으로 눕혀 쥐세요.'
            : '세로 화면으로 고정했습니다.'
      );
  }

  /* ---------- 카메라와 동작 센서 ---------- */
  function policyBlocks(name) {
    try {
      const p = document.permissionsPolicy || document.featurePolicy;
      if (p && p.allowsFeature) return !p.allowsFeature(name);
    } catch (e) {}
    return false;
  }
  async function startCamera(token) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || policyBlocks('camera'))
      return false;
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      if (token !== session) {
        s.getTracks().forEach((t) => t.stop());
        return false;
      }
      video.srcObject = s;
      try {
        await video.play();
        return token === session;
      } catch (_) {
        s.getTracks().forEach((t) => t.stop());
        if (video.srcObject === s) video.srcObject = null;
        return false;
      }
    } catch (e) {
      return false;
    }
  }
  async function startGyro(token) {
    if (!('DeviceOrientationEvent' in window)) return false;
    // 권한 API가 있으면(iOS, 최신 Chrome) 먼저 묻는다. 결과와 상관없이 실제 센서 값이 들어오는지로 판단한다
    try {
      if (typeof DeviceOrientationEvent.requestPermission === 'function')
        await DeviceOrientationEvent.requestPermission();
    } catch (e) {}
    if (token !== session) return false;
    window.addEventListener('deviceorientation', onOrient, true);
    const t0 = performance.now();
    return new Promise((res) => {
      (function chk() {
        if (token !== session) return res(false);
        if (view.gyroSeen) return res(true);
        if (performance.now() - t0 > 900) return res(false);
        setTimeout(chk, 50);
      })();
    });
  }
  /* ---------- 대기실 ---------- */
  const titles = {
    party: ['PRIVATE MATCH', '친구와 대전'],
    room: ['SQUAD LOBBY', '대전 대기실'],
    solo: ['SOLO SURVIVAL', '혼자 생존'],
    guide: ['FIELD MANUAL', '조작 가이드'],
    settings: ['SETTINGS', '설정'],
    record: ['COMBAT RECORD', '전투 기록'],
  };
  function notice(msg) {
    const n = $('notice');
    n.textContent = msg;
    n.hidden = !msg;
    if (msg) requestAnimationFrame(() => n.scrollIntoView({ block: 'nearest' }));
  }
  function panel(id) {
    if (!openPanel) startFocus = document.activeElement;
    openPanel = id;
    notice('');
    $('modal').hidden = false;
    [$('panelTag').textContent, $('panelTitle').textContent] = titles[id];
    document.querySelectorAll('.pane').forEach((e) => {
      e.hidden = e.id !== id;
    });
    $('closePanel').hidden = id === 'room';
    for (const e of document.querySelectorAll('#start>header,#start>main,#start>footer')) e.inert = true;
    if (id === 'record') {
      $('soloBest').textContent = S.best.toLocaleString('ko-KR');
      $('soloWave').textContent = bestWave;
      $('pvpGames').textContent = games;
      $('pvpWins').textContent = wins;
    }
    if (id === 'solo') chooseSolo(soloCamera, soloTrack);
    if (id === 'party') chooseParty(partyCamera);
    $('modal').firstElementChild.scrollTop = 0;
    $(id === 'room' ? 'share' : 'closePanel').focus({ preventScroll: true });
  }
  function closePanel() {
    openPanel = '';
    $('modal').hidden = true;
    notice('');
    for (const el of document.querySelectorAll('#start>header,#start>main,#start>footer')) el.inert = false;
    if (startFocus?.isConnected && S.phase === 'menu') startFocus.focus({ preventScroll: true });
    startFocus = null;
  }
  function closeCurrent() {
    if (openPanel === 'room') return;
    if (openPanel === 'party' && (connection || $('createBtn').disabled)) {
      return exitToMenu();
    }
    if (openPanel === 'solo' && $('startBtn').disabled) return exitToMenu();
    closePanel();
  }
  function chooseParty(cam) {
    partyCamera = cam;
    $('partyAr').setAttribute('aria-pressed', String(cam));
    $('partyYard').setAttribute('aria-pressed', String(!cam));
    $('partyNote').textContent = cam
      ? '방을 만들거나 참가하면 카메라와 동작 센서 권한을 요청합니다. 영상은 내 기기에만 보입니다. 제자리에서 플레이하세요.'
      : '카메라 없이 제7 보급기지에서 대전합니다. AR을 선택한 친구와도 같은 방에서 플레이할 수 있습니다.';
  }
  function chooseSolo(cam, track = false) {
    soloCamera = cam;
    soloTrack = cam && track;
    if ($('startBtn').disabled) return;
    $('depotBtn').setAttribute('aria-pressed', String(!cam));
    $('arBtn').setAttribute('aria-pressed', String(cam && !soloTrack));
    $('trackBtn').setAttribute('aria-pressed', String(soloTrack));
    $('soloArt').hidden = cam;
    $('envNote').textContent = soloTrack
      ? !window.isSecureContext || policyBlocks('camera')
        ? '이 환경에서는 카메라가 제한되어 사람 인식 테스트를 할 수 없습니다.'
        : '카메라에 보이는 실제 사람 한 명을 인식해 명중을 판정합니다. 적은 나오지 않습니다. 처음 한 번 인식 모델 약 12MB를 내려받습니다. 영상은 내 기기 안에서만 처리하고 누구인지는 구분하지 않습니다. 촬영에 동의한 사람과 테스트하세요.'
      : cam
      ? !window.isSecureContext || policyBlocks('camera')
        ? '이 환경에서는 카메라가 제한됩니다. 보급기지에서 시작합니다.'
        : '시작 시 후면 카메라와 동작 센서 권한을 요청합니다. 영상은 내 기기에서만 표시됩니다. 주변이 트인 곳에서 제자리에 서서 플레이하세요.'
      : '드래그로 시점을 움직이고, 화면을 짧게 눌러 발사하세요. 카메라는 사용하지 않습니다.';
  }
  async function prepareAR(token) {
    sensorsTried = true;
    const [g, c] = await Promise.all([startGyro(token), startCamera(token)]);
    if (token !== session) return false;
    if (!g || !c) window.removeEventListener('deviceorientation', onOrient, true);
    view.mode = c && g ? 'gyro' : 'drag';
    view.cam = c;
    document.body.classList.toggle('cam-on', c);
    if (c) {
      const stream = video.srcObject;
      stream?.getVideoTracks()[0]?.addEventListener(
        'ended',
        () => {
          if (video.srcObject !== stream) return;
          stopSensors();
          setDragQ();
          if (openPanel === 'room') updateRoomMode();
          if (S.phase === 'play') {
            $('modeChip').textContent = '제7 보급기지 · 드래그 조준';
            toast('카메라 연결이 끊어져 가상 배경으로 전환했습니다.');
          }
        },
        { once: true }
      );
      if (navigator.wakeLock)
        navigator.wakeLock
          .request('screen')
          .then((w) => {
            if (view.cam && video.srcObject === stream) wake = w;
            else w.release();
          })
          .catch(() => {});
    }
    return true;
  }
  async function begin() {
    if ($('startBtn').disabled) return;
    sfx.init();
    const token = ++session;
    if (soloCamera && !sensorsTried) {
      $('startBtn').disabled = true;
      $('startBtn').querySelector('span').textContent = '권한 확인 중…';
      if (!(await prepareAR(token))) return;
      $('startBtn').disabled = false;
      $('startBtn').querySelector('span').textContent = '작전 시작';
    }
    if (soloTrack) {
      if (!view.cam) {
        stopSensors();
        $('envNote').textContent =
          '카메라를 사용할 수 없어 사람 인식 테스트를 시작하지 못했습니다. 브라우저의 카메라 권한을 확인하세요.';
        return;
      }
      $('startBtn').disabled = true;
      $('startBtn').querySelector('span').textContent = '인식 모델 불러오는 중…';
      const ready = await Tracker.start(video).then(
        () => true,
        () => false
      );
      if (token !== session) return;
      $('startBtn').disabled = false;
      $('startBtn').querySelector('span').textContent = '작전 시작';
      if (!ready) {
        $('envNote').textContent = '사람 인식 모델을 불러오지 못했습니다. 네트워크를 확인하고 다시 시도하세요.';
        return;
      }
    }
    $('modeChip').textContent =
      (view.cam ? 'AR' : '제7 보급기지') + '  ·  ' + (view.mode === 'gyro' ? '자이로 조준' : '드래그 조준');
    closePanel();
    startGame();
    if (soloCamera && !view.cam) toast('카메라를 사용할 수 없어 보급기지에서 진행합니다.');
    else if (view.cam && view.mode !== 'gyro') toast('동작 센서를 사용할 수 없어 드래그로 조준합니다.');
  }
  function setBusy(b) {
    for (const id of ['joinBtn', 'createBtn', 'name', 'code', 'partyAr', 'partyYard']) $(id).disabled = b;
    notice(b ? '방에 연결하고 있습니다…' : '');
  }
  function updateRoomMode() {
    $('panelTag').textContent = view.cam ? 'AR  /  CAMERA ON' : 'DEPOT 07';
    $('roomStatus').textContent = view.cam
      ? 'AR 카메라 켜짐 · ' +
        (view.mode === 'gyro' ? '휴대폰을 수평으로 들고 시작하세요.' : '드래그로 조준하세요.')
      : partyCamera
        ? '카메라를 사용할 수 없어 가상 배경으로 진행합니다.'
        : '가상 배경 · 드래그 조준';
  }
  async function join(create) {
    if (connection || $('createBtn').disabled) return;
    const name = FieldArena.safeName($('name').value),
      code = create ? '' : $('code').value.trim().toUpperCase();
    if (!name) {
      notice('닉네임을 입력해 주세요.');
      $('name').focus();
      return;
    }
    if (!create && !FieldArena.validCode(code)) {
      notice('초대 코드 여섯 자리를 확인하세요.');
      $('code').focus();
      return;
    }
    sfx.init();
    savedName = name;
    save();
    setBusy(true);
    const token = ++session;
    if (partyCamera) {
      notice('카메라와 동작 센서 권한을 확인하고 있습니다…');
      if (!(await prepareAR(token))) return;
      notice('방에 연결하고 있습니다…');
    }
    try {
      connection = FieldArena.connect({
        name,
        code,
        cam: view.cam,
        events: {
          room(info) {
            roomInfo = info;
            setBusy(false);
            if (S.phase !== 'menu') return;
            if (openPanel !== 'room') panel('room');
            updateRoomMode();
            $('roomCode').textContent = info.room;
            $('seatCount').textContent = info.roster.length + ' / 6';
            $('share').querySelector('span').textContent =
              location.protocol === 'file:' ? '코드 복사' : '초대 링크 복사';
            $('players').replaceChildren();
            for (const p of info.roster) {
              const item = document.createElement('li'),
                flag = document.createElement('small');
              item.append(
                document.querySelector('#partyBtn svg').cloneNode(true),
                document.createTextNode(p.name + (p.id === info.own ? ' (나)' : ''))
              );
              flag.textContent =
                (!p.ready ? '결과 확인 중' : p.id === 0 ? '방장' : '준비 완료') +
                (p.cam ? ' · AR' : '') +
                (info.tag && p.cam ? (p.trk ? ' · 인식 준비됨' : ' · 인식 준비 중') : '');
              item.querySelector('use').setAttribute('href', '#person');
              item.append(flag);
              $('players').append(item);
            }
            const allReady = info.roster.length > 1 && info.roster.every((p) => p.ready);
            // 실제 사람 판정은 두 명이 모두 카메라로 들어왔을 때만 켤 수 있다.
            const tagOk = info.roster.length === 2 && info.roster.every((p) => p.cam),
              tagOn = !!info.tag && tagOk,
              tagSet = !tagOn || info.roster.every((p) => p.trk);
            // 판정이 켜지면 각자 인식 모델(약 12MB)을 미리 받아 두고, 끝나면 방에 알린다.
            if (tagOn && view.cam && connection && tagLoad !== connection) {
              const mine = (tagLoad = connection);
              Tracker.load().then(
                () => {
                  if (connection === mine) mine.caps({ cam: true, trk: true });
                },
                () => {
                  if (tagLoad === mine) tagLoad = null;
                  if (connection === mine) toast('사람 인식 모델을 불러오지 못했습니다. 연결을 확인하고 판정을 다시 켜 주세요.');
                }
              );
            }
            $('tagBtn').hidden = !info.host;
            $('tagBtn').disabled = !tagOk;
            $('tagBtn').setAttribute('aria-pressed', String(tagOn));
            $('tagBtn').textContent = '실제 사람 판정 ' + (tagOn ? '켜짐' : '꺼짐');
            $('tagBtn').onclick = () => connection?.mode(!info.tag);
            $('tagNote').textContent = tagOn
              ? (tagSet ? '' : '사람 인식 모델을 받는 중입니다(처음 한 번, 약 12MB). 두 명 모두 준비되면 시작할 수 있습니다. ') +
                '카메라에 잡힌 실제 상대를 맞혀야 피해가 들어갑니다. 가상 캐릭터와 안전 구역은 없고 3분 안에 승부를 냅니다. 서로 보이는 넓은 곳에서, 뛰지 말고 주변을 살피며 하세요.'
              : info.host
                ? tagOk
                  ? '켜면 가상 캐릭터 대신 카메라에 보이는 실제 상대를 맞혀야 합니다.'
                  : '실제 사람 판정은 두 명이 모두 AR 카메라로 들어왔을 때만 켤 수 있습니다.'
                : '';
            $('launch').hidden = !info.host;
            $('launch').disabled = !allReady || !tagSet;
            $('waitNote').textContent = !info.host
              ? (info.local ? '같은 브라우저의 다른 탭에 연결됐습니다. ' : 'WebRTC로 연결됐습니다. ') +
                '방장이 시작하면 함께 입장합니다.'
              : info.roster.length < 2
                ? '친구에게 초대 코드를 알려 주세요. 2명부터 시작할 수 있습니다.'
                : !allReady
                  ? '모든 참가자가 대기실로 돌아오면 시작할 수 있습니다.'
                  : '방장 화면이 꺼지지 않도록 해 주세요. 방장이 나가면 방이 닫힙니다.';
            if (!attempted) setTimeout(ensureWeapon, 50);
          },
          error(msg) {
            connection = null;
            setBusy(false);
            if (S.phase === 'over') {
              stopSensors();
              roomInfo = null;
              $('againBtn').hidden = true;
              $('overNote').hidden = false;
              $('overNote').textContent = msg;
              return;
            }
            exitToMenu();
            panel('party');
            notice(msg);
          },
          state: onState,
        },
      });
    } catch (err) {
      stopSensors();
      setBusy(false);
      notice('이 브라우저에서는 대전 연결을 시작할 수 없습니다. 최신 Chrome 또는 Safari를 이용해 주세요.');
    }
  }
  async function copyInvite() {
    if (!roomInfo) return;
    const file = location.protocol === 'file:';
    const text = file ? roomInfo.room : location.origin + location.pathname + '#room=' + roomInfo.room;
    try {
      await navigator.clipboard.writeText(text);
      notice(file ? '초대 코드를 복사했습니다.' : '초대 링크를 복사했습니다. 친구에게 보내 주세요.');
    } catch (_) {
      notice('직접 복사해 주세요. ' + text);
    }
  }
  function resetControls() {
    keys.clear();
    look = null;
    trigger = null;
    S.holding = false;
    stick.id = null;
    stick.x = stick.y = 0;
    $('stick').firstElementChild.style.transform = '';
  }
  function sendControl(tap = false, requestReload = false) {
    if (!connection || !online) return;
    const playing = S.phase === 'play' && S.hp > 0;
    connection.send({
      x: playing ? Number(keys.has('KeyD')) - Number(keys.has('KeyA')) + stick.x : 0,
      y: playing ? Number(keys.has('KeyW')) - Number(keys.has('KeyS')) + stick.y : 0,
      ...viewDir(),
      ads: sightUp(),
      zone: playing && S.tag ? aimZoneNow() : null,
      fire: playing && S.holding,
      tap: playing && tap,
      reload: playing && requestReload,
    });
  }
  function onState(data, id, fresh) {
    const me = data.players.find((p) => p.id === id);
    if (!me) return;
    if (fresh) {
      closePanel();
      localId = id;
      lastCountdown = -1;
      match = null;
      if (view.mode === 'gyro' && view.gq) {
        view.q = view.gq;
        heading = qEulerYXZ(0, wrap(viewDir().az - me.az), 0);
      }
      startGame(true);
      S.tag = !!data.tag;
      if (S.tag) {
        S.rival = data.players.find((p) => p.id !== id)?.name || '';
        $('waveLabel').textContent = 'TARGET';
        $('scoreTitle').textContent = 'HITS';
        if (view.cam) Tracker.start(video).catch(() => toast('사람 인식 모델을 불러오지 못했습니다. 이 판에서는 명중을 판정할 수 없습니다.'));
        else toast('카메라가 없어 이 판에서는 명중을 판정할 수 없습니다.');
      }
      if (view.mode === 'drag') {
        view.az = wrap(me.az);
        view.pitch = -0.025;
        setDragQ();
      }
      prevAz = viewDir().az;
      sendControl();
    }
    if (!online) return;
    const old = match;
    match = data;

    if (me.shots > S.shots) {
      S.beam = S.kick = 1;
      sfx.shoot();
      vib(10);
    }
    if (me.hits > S.hits) {
      if (me.head) sfx.head();
      else sfx.hit();
      if (S.tag) {
        // 방장이 인정한 명중만 표시한다. 깎인 체력으로 부위를 되짚는다.
        const foe = data.players.find((p) => p.id !== id),
          was = old?.players.find((p) => p.id === foe?.id),
          lost = was && foe ? was.hp - foe.hp : 0;
        S.tagFlash = 1;
        vib(20);
        if (S.tags.length > 5) S.tags.shift();
        S.tags.push({ text: (me.head ? '헤드샷' : '명중') + (lost > 0 ? '  -' + lost : ''), life: 0.9 });
      }
    }
    else if (S.tag && me.shots > S.shots) {
      if (S.tags.length > 5) S.tags.shift();
      S.tags.push({ text: S.person ? '빗나감' : '상대 없음', life: 0.7, miss: true });
    }
    if (S.tag) S.dummy = data.players.find((p) => p.id !== id)?.hp ?? 0;
    if (me.kills > S.kills) {
      sfx.kill();
      toast('상대 탈락 · ' + me.kills + '킬');
    }
    if (me.reload && !S.reloading) sfx.reload();
    if (me.hp < S.hp) {
      S.hurt = 1;
      sfx.hurt();
      vib(45);
      const from = data.players.find((p) => p.id === me.attacker);
      S.hurtV = from && !data.tag ? [from.x - me.x, 0, from.z - me.z] : null;
      if (!me.hp) {
        resetControls();
        S.ads = false;
        S.adsA = 0;
        banner('탈락', '현재 위치에서 남은 대전을 관전합니다.');
      }
    }
    Object.assign(S, {
      hp: me.hp,
      hits: me.hits,
      kills: me.kills,
      shots: me.shots,
      ammo: me.ammo,
      reloading: me.reload > 0,
      reloadEnd: performance.now() + me.reload,
      alive: data.players.filter((p) => p.hp > 0).length,
    });
    $('stick').hidden = !me.hp || !!data.tag;
    document.querySelector('.bottom').hidden = !me.hp;
    const prev = S.enemies;
    S.enemies = [];
    for (const p of data.players) {
      if (p.id === id || p.hp <= 0 || data.tag) continue;
      const dx = p.x - me.x,
        dz = p.z - me.z,
        az = Math.atan2(dx, -dz),
        dist = Math.max(0.3, Math.hypot(dx, dz));
      let e = prev.find((e) => e.id === p.id);
      if (!e) e = addEnemy('rifle', { id: p.id, name: p.name, az, dist, state: 'hold' });
      else S.enemies.push(e);
      e.destAz = az;
      e.destDist = dist;
      e.covered = FieldArena.obstructed(me, p);
      const prior = old?.players.find((q) => q.id === p.id);
      if (prior && prior.shots < p.shots) e.shot = 1;
      if (prior && p.hp < prior.hp) e.flash = 1;
      e.hp = p.hp;
    }
    const count = Math.max(0, Math.ceil(-data.elapsed));
    if (count !== lastCountdown) {
      lastCountdown = count;
      banner(
        count ? String(count) : 'GO',
        count ? '잠시 후 대전이 시작됩니다.' : data.tag ? '카메라로 상대를 찾아 맞히세요' : '마지막까지 생존하세요'
      );
      sfx.wave();
    }
    const outside = !data.tag && Math.hypot(me.x, me.z) > data.radius,
      left = Math.ceil(data.left || 0);
    $('zone').classList.toggle('danger', (outside || (data.tag && left <= 30)) && me.hp > 0);
    $('zone').textContent = !me.hp
      ? '관전 중'
      : data.tag
        ? '남은 시간  ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0')
        : outside
          ? '안전 구역으로 이동'
          : '안전 구역  ' + Math.ceil(data.radius) + ' m';
    if (!data.finished) return;
    Tracker.stop();
    resetControls();
    S.phase = 'over';
    games++;
    const winner = data.players.find((p) => p.id === data.winner);
    if (data.winner === id) {
      wins++;
      sfx.wave();
    } else sfx.over();
    save();
    $('overTitle').textContent =
      data.winner === id ? '최후의 생존자' : winner ? winner.name + ' 님 우승' : '무승부';
    $('scoreLabel').textContent = '최종 순위';
    $('bestLabel').textContent = '누적 우승';
    $('oScore').textContent = winner ? me.rank + ' / ' + data.players.length : '–';
    $('oKills').textContent = me.kills;
    $('oAcc').textContent = (me.shots ? Math.round((me.hits / me.shots) * 100) : 0) + '%';
    $('oBest').textContent = wins;
    $('overNote').hidden = false;
    $('overNote').textContent = '같은 방에서 다시 대전하려면 대전 대기실로 돌아가세요.';
    $('againBtn').hidden = false;
    $('againBtn').textContent = '대전 대기실로';
    show('over');
  }
  function initLobby() {
    const group = document.querySelector('.embers');
    for (let i = 0; i < 24; i++) {
      const el = document.createElement('i');
      el.style.cssText =
        'bottom:' +
        rand(0, 48) +
        '%;left:' +
        rand(40, 104) +
        '%;animation-duration:' +
        rand(4, 11) +
        's;animation-delay:-' +
        rand(0, 10) +
        's';
      group.append(el);
    }
    $('name').value = savedName || '대원' + Math.floor(rand(1000, 10000));
    $('sensitivity').value = sensitivity;
    $('sensVal').textContent = sensitivity + '%';
    $('sensitivity').oninput = (e) => {
      sensitivity = Number(e.target.value);
      $('sensVal').textContent = sensitivity + '%';
      save();
    };
    document.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => panel(b.dataset.open)));
    document.querySelectorAll('[data-close]').forEach((b) => (b.onclick = closeCurrent));
    $('closePanel').onclick = closeCurrent;
    $('modal').onclick = (e) => {
      if (e.target === $('modal')) closeCurrent();
    };
    $('homeBtn').onclick = closeCurrent;
    $('toggleSound').onclick = $('sndBtn').onclick = () => {
      S.muted = !S.muted;
      setSnd();
      save();
      if (!S.muted) {
        sfx.init();
        sfx.hit();
      }
    };
    $('fullBtn').hidden = !document.fullscreenEnabled;
    $('fullBtn').onclick = async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
      } catch (_) {
        $('fullBtn').hidden = true;
      }
    };
    $('orientBtn3').onclick = cycleOrient;
    $('partyAr').onclick = () => chooseParty(true);
    $('partyYard').onclick = () => chooseParty(false);
    $('depotBtn').onclick = () => chooseSolo(false);
    $('arBtn').onclick = () => chooseSolo(true);
    $('trackBtn').onclick = () => chooseSolo(true, true);
    $('createBtn').onclick = () => join(true);
    $('joinForm').onsubmit = (e) => {
      e.preventDefault();
      join(false);
    };
    $('code').oninput = (e) => {
      e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    };
    $('code').onpaste = (e) => {
      const code = e.clipboardData.getData('text').trim().split('#room=').pop().toUpperCase();
      if (FieldArena.validCode(code)) {
        e.preventDefault();
        $('code').value = code;
      }
    };
    $('share').onclick = copyInvite;
    $('launch').onclick = () => {
      sfx.init();
      connection?.start();
    };
    $('leave').onclick = () => exitToMenu();
    const invited = new URLSearchParams(location.hash.slice(1)).get('room')?.toUpperCase();
    if (FieldArena.validCode(invited)) {
      panel('party');
      $('code').value = invited;
      try {
        history.replaceState(null, '', location.pathname + location.search);
      } catch (_) {}
    }
    const joy = $('stick');
    function move(e) {
      if (e.pointerId !== stick.id) return;
      const rect = joy.getBoundingClientRect(),
        x = e.clientX - rect.left - rect.width / 2,
        y = e.clientY - rect.top - rect.height / 2;
      const c = Math.cos(rad(-ui.rot)),
        s = Math.sin(rad(-ui.rot)),
        k = Math.max(30, Math.hypot(x, y));
      stick.x = (x * c - y * s) / k;
      stick.y = -(x * s + y * c) / k;
      joy.firstElementChild.style.transform = 'translate(' + stick.x * 27 + 'px,' + -stick.y * 27 + 'px)';
    }
    joy.onpointerdown = (e) => {
      e.preventDefault();
      stick.id = e.pointerId;
      joy.setPointerCapture(e.pointerId);
      move(e);
    };
    joy.onpointermove = move;
    joy.onlostpointercapture =
      joy.onpointerup =
      joy.onpointercancel =
        (e) => {
          if (stick.id === e.pointerId) {
            stick.id = null;
            stick.x = stick.y = 0;
            joy.firstElementChild.style.transform = '';
          }
        };
    setInterval(() => {
      if (online && S.phase === 'play') sendControl();
    }, 50);
    window.addEventListener('pagehide', () => exitToMenu());
    window.addEventListener('blur', resetControls);
  }

  /* ---------- 입력 ---------- */
  let look = null,
    trigger = null;
  cv.addEventListener('pointerdown', (e) => {
    if (S.phase !== 'play') return;
    e.preventDefault();
    if (e.button === 2) {
      toggleAds();
      return;
    } // 마우스 오른쪽 버튼: 조준
    if (view.mode === 'gyro') {
      fire();
      return;
    }
    look = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 };
    try {
      cv.setPointerCapture(e.pointerId);
    } catch (err) {}
  });
  function dragSight(e, look) {
    if (S.phase !== 'play' || !look || e.pointerId !== look.id) return;
    const px = e.clientX - look.x,
      py = e.clientY - look.y;
    look.x = e.clientX;
    look.y = e.clientY;
    look.moved += Math.abs(px) + Math.abs(py);
    const cr = Math.cos(rad(-ui.rot)),
      sr = Math.sin(rad(-ui.rot)),
      dx = px * cr - py * sr,
      dy = px * sr + py * cr; // 페이지 좌표의 이동량을 UI 방향으로 돌린다
    const sens = ((DRAG_SENS * sensitivity) / 100) * (sightUp() ? 0.6 : 1);
    view.az = wrap(view.az - (dx / F) * sens);
    view.pitch = clamp(view.pitch + (dy / F) * sens, rad(-70), rad(80));
    setDragQ();
  }
  cv.addEventListener('pointermove', (e) => dragSight(e, look));
  const endLook = (e) => {
    if (S.phase !== 'play' || !look || e.pointerId !== look.id) return;
    if (e.type === 'pointerup' && look.moved < 12 && performance.now() - look.t < 350) fire();
    look = null;
  };
  cv.addEventListener('pointerup', endLook);
  cv.addEventListener('pointercancel', endLook);
  const fb = $('fireBtn');
  fb.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try {
      fb.setPointerCapture(e.pointerId);
    } catch (err) {}
    if (S.phase !== 'play') return;
    if (view.mode === 'drag') trigger = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0 };
    S.holding = true;
    fire();
  });
  fb.addEventListener('pointermove', (e) => dragSight(e, trigger));
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture'])
    fb.addEventListener(t, () => {
      trigger = null;
      S.holding = false;
      if (online) sendControl();
    });
  fb.addEventListener('click', (e) => {
    if (e.detail === 0) fire();
  }); // 키보드로 누른 경우
  $('reloadBtn').addEventListener('click', reload);
  $('adsBtn').addEventListener('click', () => toggleAds());
  $('pauseBtn').addEventListener('click', pause);
  $('resumeBtn').addEventListener('click', resume);
  $('exitBtn').addEventListener('click', exitToMenu);
  $('overExitBtn').addEventListener('click', exitToMenu);
  $('orientBtn2').addEventListener('click', cycleOrient);
  $('sndBtn2').addEventListener('click', () => {
    S.muted = !S.muted;
    setSnd();
    save();
  });
  $('startBtn').addEventListener('click', begin);
  $('againBtn').addEventListener('click', () => {
    if (!online) return begin();
    exitToMenu(true);
    connection?.again();
  });
  window.addEventListener('keydown', (e) => {
    if (S.phase === 'menu') {
      if (e.code === 'Tab' && openPanel) {
        const visible = Array.from(
          $('modal').querySelectorAll('button:not([disabled]),input:not([disabled])')
        ).filter((el) => el.getClientRects().length);
        if (!visible.length) return;
        const first = visible[0],
          last = visible.at(-1);
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
      if (e.code === 'Escape') closeCurrent();
      if (e.code === 'F1' && !openPanel) {
        e.preventDefault();
        panel('guide');
      }
      return;
    }
    if (e.code === 'Escape' || e.code === 'KeyP') {
      if (S.phase === 'play') pause();
      else if (S.phase === 'pause') resume();
      return;
    }
    if (S.phase !== 'play') return;
    if (online && ['KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(e.code)) {
      e.preventDefault();
      keys.add(e.code);
    }
    if (e.code === 'Space') {
      e.preventDefault();
      S.holding = true;
      if (!e.repeat) fire();
    } else if (e.code === 'KeyR') reload();
    else if (e.code === 'KeyF' && !e.repeat) toggleAds();
    else if (view.mode === 'drag' && e.code.startsWith('Arrow')) {
      e.preventDefault();
      const s = (rad(sightUp() ? 0.55 : 3) * sensitivity) / 100;
      if (e.code === 'ArrowLeft') view.az = wrap(view.az - s);
      else if (e.code === 'ArrowRight') view.az = wrap(view.az + s);
      else if (e.code === 'ArrowUp') view.pitch = clamp(view.pitch + s, rad(-70), rad(80));
      else view.pitch = clamp(view.pitch - s, rad(-70), rad(80));
      setDragQ();
    }
  });
  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
    if (e.code === 'Space') {
      S.holding = false;
      if (online) sendControl();
    }
  });
  window.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('visibilitychange', () => {
    resetControls();
    if (document.hidden) pause();
    else settleUntil = performance.now() + 2500;
  });
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 250));

  /* ---------- 시작 ---------- */
  let last = 0;
  function frame(now) {
    const delta = now - last,
      dt = Math.min(0.06, delta / 1000 || 0);
    last = now;
    if (S.phase === 'play') {
      S.t += dt;
      // Use baked poses when software rendering would stall the game loop.
      if (rig && S.t > 0.45 && document.visibilityState === 'visible') {
        // A rotation or resize reallocates the WebGL buffer. That stall says nothing
        // about the device, so it must not switch the weapon to the baked poses.
        slowFrames = now < settleUntil ? 0 : delta > 78 ? slowFrames + 1 : Math.max(0, slowFrames - 2);
        if (slowFrames > 7 && IMG.hip.ok && IMG.portrait.ok && IMG.ads.ok && IMG.adsTall.ok) {
          rig.dispose();
          rig = null;
        }
      }
    }
    if (S.phase === 'play') {
      update(dt);
      render();
      hud();
    }
    requestAnimationFrame(frame);
  }
  function boot(d) {
    if (d && typeof d.best === 'number') S.best = Math.max(S.best, d.best);
    resize();
    initLobby();
    setSnd();
    setOrient();
    setDragQ();
    requestAnimationFrame(frame);
  }
  window.__game = {
    S,
    view,
    ui,
    TYPES,
    addEnemy,
    place,
    fire,
    pause,
    resume,
    exitToMenu,
    setOrient,
    toggleAds,
    IMG,
  };
  const hot = window.claude && window.claude.hot;
  try {
    if (hot && hot.snapshot) hot.snapshot(() => ({ best: S.best }));
  } catch (e) {}
  if (hot && hot.ready) hot.ready(boot);
  else boot((hot && hot.data) || {});
})();
