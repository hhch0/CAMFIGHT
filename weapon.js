/* CAMFIGHT / CF-07. Local Y is up, barrel faces -Z. The grip and forearm
   share a transform with the receiver. Only the support hand releases on reload. */
(() => {
  'use strict';
  const mix = (a, b, t) => a + (b - a) * t;
  const smooth = (t) => ((t = Math.max(0, Math.min(1, t))), t * t * (3 - 2 * t));
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const tau = Math.PI * 2;
  function build() {
    const T = THREE,
      stage = new T.Scene(),
      camera = new T.PerspectiveCamera(60, 1, 0.018, 3);
    const canvas = document.createElement('canvas');
    const cfg = { alpha: true, antialias: true, powerPreference: 'low-power', preserveDrawingBuffer: false };
    const context = canvas.getContext('webgl2', cfg) || canvas.getContext('webgl', cfg);
    if (!context) throw Error('WebGL is disabled');
    const renderer = new T.WebGLRenderer({ ...cfg, canvas, context });
    const group = (parent) => {
      const g = new T.Group();
      parent.add(g);
      return g;
    };
    const rig = group(stage),
      body = group(rig),
      support = group(rig),
      magazine = group(rig),
      slide = group(rig);
    let seed = 1055;
    const random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) | 0) >>> 0) / 4294967296;
    function tex(kind) {
      const c = document.createElement('canvas');
      c.width = c.height = 256;
      const ctx = c.getContext('2d'),
        pixels = ctx.createImageData(256, 256);
      for (let i = 0; i < 65536; i++) {
        const x = i % 256,
          y = i >> 8;
        const weave =
          kind === 'cloth' ? Math.sin((x + y) * 1.58) * 18 + (x % 32 < 2 || y % 32 < 2 ? -23 : 0) : 0;
        const l = 184 + 62 * random() + weave;
        pixels.data.set([l, l, l, 255], i * 4);
      }
      ctx.putImageData(pixels, 0, 0);
      if (kind === 'metal') {
        for (let j = 0; j < 110; j++) {
          ctx.strokeStyle = random() < 0.5 ? '#202a343f' : '#ffffff92';
          ctx.lineWidth = random() * 1.25;
          const x = random() * 256,
            y = random() * 256;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + random() * 6, y + random() * 25);
          ctx.stroke();
        }
      }
      const t = new T.CanvasTexture(c);
      t.wrapS = t.wrapT = T.RepeatWrapping;
      t.colorSpace = T.SRGBColorSpace;
      t.anisotropy = 2;
      return t;
    }
    const metal = tex('metal'),
      fabric = tex('cloth');
    function mat(color, shine = 22, spec = 0x272b30, map = metal) {
      return new T.MeshPhongMaterial({ color, specular: spec, shininess: shine, map });
    }
    const gun = mat(0x424952, 38),
      alloy = mat(0x656766, 58, 0x4f555a),
      black = mat(0x21252a, 19, 0x191b1d),
      rubber = mat(0x1c2125, 10, 0x0e0f11),
      hole = mat(0x080b0c, 1, 0, null),
      bronze = mat(0x766c57, 32, 0x343332),
      glove = mat(0x363942, 8, 0x101115, fabric),
      patch = mat(0x595a51, 9, 0x161616, fabric),
      sleeve = mat(0x515448, 5, 0x08090a, fabric),
      seam = mat(0x858371, 7, 0x121212, fabric),
      tape = mat(0xec5424, 6, 0x121212, fabric),
      glass = mat(0x113443, 58, 0x548da3, null);
    const glow = new T.MeshBasicMaterial({ color: 0xff4b1f });
    let parent = body;
    function part(geo, m, x, y, z, rx = 0, ry = 0, rz = 0) {
      const o = new T.Mesh(geo, m);
      o.rotation.set(rx, ry, rz);
      o.position.set(x, y, z);
      parent.add(o);
      return o;
    }
    function box(m, x, y, z, w, h, l, r = 0, rx = 0, ry = 0, rz = 0) {
      return part(
        r ? new T.RoundedBoxGeometry(w, h, l, 1, r) : new T.BoxGeometry(w, h, l),
        m,
        x,
        y,
        z,
        rx,
        ry,
        rz
      );
    }
    function tube(m, x, y, z, r, l, axis = 'z', n = 32, r0 = r) {
      return part(
        new T.CylinderGeometry(r, r0, l, n),
        m,
        x,
        y,
        z,
        axis === 'z' ? Math.PI / 2 : 0,
        0,
        axis === 'x' ? Math.PI / 2 : 0
      );
    }
    function ring(m, x, y, z, r, wire) {
      return part(new T.TorusGeometry(r, wire, 8, 56), m, x, y, z);
    }
    function oval(m, x, y, z, w, h, d, rx = 0, ry = 0, rz = 0) {
      const o = part(new T.SphereGeometry(1, 18, 12), m, x, y, z, rx, ry, rz);
      o.scale.set(w, h, d);
      return o;
    }
    function joint(m, a, b, r1, r2 = r1, n = 14) {
      const v = V(...a),
        u = V(...b),
        d = u.clone().sub(v),
        mid = v.add(u).multiplyScalar(0.5);
      const o = tube(m, mid.x, mid.y, mid.z, r2, d.length(), 'y', n, r1);
      o.quaternion.setFromUnitVectors(V(0, 1, 0), d.normalize());
      return o;
    }
    function arc(m, points, r) {
      return part(
        new T.TubeGeometry(new T.CatmullRomCurve3(points.map((a) => V(...a))), 12, r, 6, false),
        m,
        0,
        0,
        0
      );
    }
    function bolt(x, y, z, r = 0.0045) {
      tube(alloy, x, y, z, r, 0.003, 'x', 12);
      tube(hole, x + Math.sign(x) * 0.0016, y, z, r * 0.53, 0.0006, 'x', 6);
    }
    // Receiver, stock, port and safety details.
    box(gun, 0, 0, 0.004, 0.063, 0.072, 0.224, 0.009);
    box(black, 0, -0.031, 0.005, 0.059, 0.036, 0.207, 0.006);
    box(gun, 0, -0.043, -0.065, 0.069, 0.061, 0.089, 0.007, -0.11);
    box(black, 0, -0.073, -0.062, 0.074, 0.013, 0.096, 0.004, -0.11);
    for (const side of [-1, 1]) {
      box(black, side * 0.031, 0.005, 0.014, 0.004, 0.027, 0.104, 0.001);
      box(alloy, side * 0.033, 0.007, 0.01, 0.002, 0.014, 0.082);
      box(hole, side * 0.034, 0.007, 0.015, 0.002, 0.011, 0.061);
      box(gun, side * 0.033, -0.015, 0.062, 0.006, 0.012, 0.089, 0.003);
      for (const z of [-0.083, -0.047, 0.058, 0.093]) bolt(side * 0.031, -0.023, z);
      for (let i = 0; i < 3; i++)
        box(i === 0 ? tape : black, side * 0.032, -0.028, 0.017 + i * 0.005, 0.002, 0.008, 0.002);
      box(gun, side * 0.039, 0.024, 0.093, 0.027, 0.012, 0.016, 0.003);
      for (let i = 0; i < 4; i++) box(black, side * 0.04, 0.024, 0.1 + i * 0.002, 0.023, 0.008, 0.001);
    }
    tube(black, 0, 0, 0.188, 0.029, 0.161);
    tube(gun, 0, 0, 0.136, 0.034, 0.025);
    box(black, 0, -0.015, 0.258, 0.071, 0.078, 0.207, 0.016);
    box(gun, 0, 0.005, 0.265, 0.065, 0.044, 0.195, 0.013);
    for (let j = 0; j < 7; j++) ring(black, 0, 0, 0.127 + j * 0.003, 0.033, 0.001);
    // Angled grip, guard and magazine.
    box(rubber, 0, -0.103, 0.071, 0.036, 0.135, 0.046, 0.009, -0.31);
    for (let i = 0; i < 9; i++)
      box(black, 0, -0.067 - i * 0.01, 0.06 + i * 0.0032, 0.037, 0.004, 0.05, 0.002, -0.31);
    box(gun, 0, -0.079, 0.012, 0.021, 0.008, 0.069, 0.003);
    arc(
      black,
      [
        [0, -0.043, 0.026],
        [0, -0.06, 0.026],
        [0, -0.071, 0.014],
      ],
      0.004
    );
    parent = magazine;
    box(black, 0, -0.134, -0.077, 0.047, 0.137, 0.076, 0.007, 0.13);
    for (const sd of [-1, 1])
      for (let j = 0; j < 3; j++)
        box(gun, 0.023 * sd, -0.134, -0.1 + j * 0.023, 0.005, 0.097, 0.009, 0.002, 0.13);
    box(gun, 0, -0.198, -0.086, 0.052, 0.018, 0.08, 0.003, 0.13);
    parent = body;
    // Slotted handguard, barrel shroud, side rail and rear iron sight.
    tube(gun, 0, 0.002, -0.248, 0.035, 0.286, 'z', 8);
    for (const side of [-1, 1]) {
      box(black, side * 0.032, 0.005, -0.251, 0.005, 0.04, 0.258, 0.002);
      for (let j = 0; j < 8; j++) {
        const z = -0.365 + j * 0.032;
        box(hole, side * 0.035, 0.011, z, 0.003, 0.013, 0.024, 0.001);
        box(alloy, side * 0.035, -0.013, z, 0.002, 0.002, 0.022);
        box(black, side * 0.023, 0.026, z, 0.013, 0.009, 0.023, 0.002, 0, 0, -side * 0.76);
      }
      for (const z of [-0.367, -0.136, -0.116]) bolt(side * 0.035, -0.003, z, 0.005);
    }
    box(black, 0, 0.036, -0.138, 0.033, 0.008, 0.501, 0.002);
    for (let j = 0; j < 43; j++)
      box(j % 4 ? gun : alloy, 0, 0.043, 0.106 - 0.0116 * j, 0.039, 0.008, 0.007, 0.001);
    tube(black, 0, 0, -0.413, 0.015, 0.065);
    tube(gun, 0, 0, -0.482, 0.023, 0.103, 'z', 32, 0.022);
    for (let j = 0; j < 10; j++) ring(j === 2 ? bronze : black, 0, 0, -0.445 - j * 0.004, 0.022, 0.0017);
    tube(black, 0, 0, -0.526, 0.024, 0.044);
    for (const z of [-0.508, -0.539]) ring(gun, 0, 0, z, 0.024, 0.001);
    box(black, -0.044, 0.001, -0.338, 0.024, 0.026, 0.05, 0.004);
    tube(gun, -0.052, 0.002, -0.343, 0.018, 0.127);
    tube(black, -0.052, 0.002, -0.29, 0.019, 0.031);
    for (let i = 0; i < 6; i++) ring(gun, -0.052, 0.002, -0.281 - i * 0.004, 0.019, 0.0013);
    arc(
      black,
      [
        [-0.052, 0.004, -0.277],
        [-0.048, 0.027, -0.261],
        [-0.025, 0.042, -0.268],
        [-0.017, 0.041, -0.314],
      ],
      0.002
    );
    parent = slide;
    box(alloy, -0.036, 0.006, 0.003, 0.007, 0.013, 0.044, 0.002);
    parent = body;
    // Magnified optic. Reference point is the back of the ocular lens.
    const oy = 0.099,
      oz = 0.097,
      aperture = 0.034;
    box(black, 0, 0.054, 0, 0.05, 0.022, 0.151, 0.004);
    for (const z of [-0.05, 0.042]) {
      box(gun, 0, 0.062, z, 0.042, 0.027, 0.026, 0.004);
      box(black, 0, 0.054, z, 0.063, 0.021, 0.024, 0.003);
      bolt(-0.032, 0.054, z, 0.007);
    }
    tube(black, 0, oy, -0.011, 0.031, 0.196);
    tube(gun, 0, oy, -0.085, 0.036, 0.053);
    for (const z of [-0.106, -0.097, -0.076, -0.065, -0.044, 0.017, 0.03, 0.05])
      ring(black, 0, oy, z, 0.033, 0.0026);
    tube(gun, 0, oy, 0.054, 0.041, 0.075);
    for (const z of [0.03, 0.043, 0.067, 0.078, 0.087]) ring(black, 0, oy, z, 0.04, 0.002);
    ring(alloy, 0, oy, 0.074, 0.041, 0.0009);
    for (let j = 0; j < 54; j++) {
      const a = (tau * j) / 54;
      box(
        black,
        Math.sin(a) * 0.041,
        oy + Math.cos(a) * 0.041,
        0.055,
        0.0032,
        0.0042,
        0.019,
        0.0007,
        0,
        0,
        -a
      );
    }
    tube(black, 0, oy, 0.089, 0.044, 0.013);
    ring(rubber, 0, oy, 0.095, 0.04, 0.0044);
    ring(alloy, 0, oy, 0.096, 0.0358, 0.00095);
    const lens = document.createElement('canvas');
    lens.width = lens.height = 128;
    const lc = lens.getContext('2d'),
      lg = lc.createLinearGradient(36, 0, 91, 128);
    ['#080e17', '#1c343d', '#416671', '#162c34', '#0a131b', '#080912'].forEach((col, i) =>
      lg.addColorStop(i * 0.2, col)
    );
    lc.fillStyle = lg;
    lc.fillRect(0, 0, 128, 128);
    lc.fillStyle = '#aacfe822';
    lc.beginPath();
    lc.ellipse(26, 24, 43, 24, -0.5, 0, tau);
    lc.fill();
    lc.fillStyle = '#ff5a37';
    lc.fillRect(38, 58, 3, 3);
    lc.globalCompositeOperation = 'destination-in';
    lc.beginPath();
    lc.arc(64, 64, 63, 0, tau);
    lc.fill();
    const lt = new T.CanvasTexture(lens);
    lt.colorSpace = T.SRGBColorSpace;
    part(
      new T.PlaneGeometry(0.068, 0.068),
      new T.MeshBasicMaterial({ map: lt, alphaTest: 0.45 }),
      0,
      oy,
      oz - 0.001
    );
    tube(glass, 0, oy, oz - 0.005, aperture, 0.002);
    ring(black, 0, oy, oz - 0.003, 0.0335, 0.0012);
    ring(bronze, 0, oy, oz - 0.002, 0.0325, 0.0005);
    for (let j = 0; j < 2; j++) {
      const side = j === 1;
      tube(black, side ? -0.036 : 0, oy + (side ? 0 : 0.036), -0.014, 0.018, 0.029, side ? 'x' : 'y');
      tube(gun, side ? -0.05 : 0, oy + (side ? 0 : 0.05), -0.014, 0.02, 0.016, side ? 'x' : 'y');
      tube(black, side ? -0.059 : 0, oy + (side ? 0 : 0.059), -0.014, 0.018, 0.003, side ? 'x' : 'y');
      for (let i = 0; i < 28; i++) {
        const a = (tau * i) / 28,
          c = 0.0202 * Math.cos(a),
          s = 0.0202 * Math.sin(a);
        box(
          black,
          side ? -0.05 : c,
          oy + (side ? c : 0.05),
          -0.014 + s,
          side ? 0.012 : 0.0025,
          side ? 0.0025 : 0.012,
          0.0025
        );
      }
    }
    box(tape, 0, oy + 0.143 - oy, -0.014, 0.002, 0.005, 0.033);
    box(glow, 0, oy + 0.039, 0.092, 0.002, 0.004, 0.008);
    box(black, 0, 0.05, 0.102, 0.048, 0.02, 0.018, 0.005);
    for (const s of [-1, 1]) tube(alloy, s * 0.019, 0.05, 0.113, 0.0048, 0.004, 'z', 8);
    // Tapered, wrinkled sleeves; articulated phalanges curve around the two grips.
    function arm(a, b, r, band) {
      const axis = V(...b).sub(V(...a)),
        p = (t) =>
          V(...a)
            .addScaledVector(axis, t)
            .toArray();
      joint(sleeve, a, b, r, r * 1.65, 24);
      for (let j = 0; j < 10; j++) {
        const t = 0.11 + j * 0.065,
          rad = r * (1.01 + t * 0.67);
        const off = V(0.01 * random(), 0.014 * random(), 0);
        joint(
          j % 3 === 0 ? patch : sleeve,
          p(t),
          V(...p(t + 0.04))
            .add(off)
            .toArray(),
          rad,
          rad * 1.06,
          20
        );
      }
      joint(glove, p(-0.04), p(0.13), r * 0.85, r * 1.15, 24);
      joint(black, p(0.03), p(0.1), r * 1.13, r * 1.17, 24);
      if (band) {
        joint(tape, p(0.18), p(0.245), r * 1.25, r * 1.23, 28);
        joint(black, p(0.245), p(0.255), r * 1.26, r * 1.27, 28);
      }
    }
    function finger(points, r) {
      for (let i = 0; i < points.length; i++) {
        const a = points[i],
          b = points[i + 1],
          w = r * (1 - 0.055 * i);
        oval(i === 0 ? patch : glove, ...a, w, w, w);
        if (!b) break;
        joint(glove, a, b, w, w * 0.94);
        const along = (t) =>
          V(...a)
            .lerp(V(...b), t)
            .toArray();
        joint(rubber, along(0.15), along(0.68), w * 1.075, w * 1.02);
        joint(patch, along(0.71), along(0.76), w * 1.03, w);
      }
    }
    parent = support;
    arm([-0.081, -0.072, -0.18], [-0.235, -0.246, 0.074], 0.047, true);
    oval(glove, -0.056, -0.041, -0.216, 0.04, 0.046, 0.072, -0.43, 0.36, -0.22);
    oval(patch, -0.077, -0.038, -0.212, 0.023, 0.042, 0.054, -0.42, 0.37, -0.24);
    // Support palm faces up, fingers curl around the underside.
    for (let i = 0; i < 4; i++) {
      const z = -0.255 + i * 0.024;
      finger(
        [
          [-0.06, -0.036, z],
          [-0.027, -0.047, z - 0.003],
          [0.01, -0.041, z - 0.004],
          [0.035, -0.019, z - 0.006],
          [0.037, 0.001, z - 0.006],
        ],
        0.0132 - 0.00044 * i
      );
      oval(black, -0.081, -0.023 + i * -0.004, z, 0.012, 0.017, 0.011, -0.3, 0.15, -0.22);
    }
    finger(
      [
        [-0.061, -0.027, -0.194],
        [-0.057, 0.003, -0.207],
        [-0.048, 0.018, -0.24],
        [-0.042, 0.019, -0.267],
      ],
      0.0172
    );
    arc(
      seam,
      [
        [-0.091, -0.05, -0.186],
        [-0.096, -0.027, -0.207],
        [-0.094, -0.023, -0.228],
        [-0.085, -0.025, -0.251],
      ],
      0.00125
    );
    box(rubber, -0.079, -0.063, -0.166, 0.077, 0.029, 0.043, 0.007, -0.48, -0.41, -0.22);
    box(patch, -0.079, -0.049, -0.161, 0.049, 0.006, 0.024, 0.002, -0.48, -0.41, -0.22);
    // Protective knuckle pads, stitched reinforcement and wrist strap.
    for (let j = 0; j < 4; j++) {
      const x = -0.083 + 0.013 * j,
        y = -0.031 + 0.006 * j,
        z = -0.192 - 0.009 * j;
      oval(rubber, x, y, z, 0.01, 0.014, 0.012, -0.25, 0.15, -0.4);
      oval(patch, x - 0.002, y + 0.003, z + 0.003, 0.008, 0.012, 0.011, -0.25, 0.15, -0.4);
      for (let i = 0; i < 3; i++)
        box(
          black,
          x - 0.003,
          y + 0.004 + i * 0.0028,
          z + 0.011,
          0.012,
          0.0014,
          0.003,
          0.0005,
          -0.4,
          0.11,
          -0.22
        );
    }
    for (let j = 0; j < 8; j++)
      box(
        seam,
        -0.103 + 0.006 * j,
        -0.046 + 0.003 * j,
        -0.169 - j * 0.0018,
        0.003,
        0.0012,
        0.0014,
        0,
        0,
        0,
        0.43
      );
    box(black, -0.087, -0.043, -0.143, 0.073, 0.026, 0.052, 0.007, -0.72, -0.43, 0.41);
    box(patch, -0.092, -0.033, -0.137, 0.051, 0.012, 0.032, 0.005, -0.72, -0.43, 0.41);
    for (let j = 0; j < 5; j++)
      box(
        rubber,
        -0.113 + j * 0.008,
        -0.034 + j * 0.0034,
        -0.132 + j * 0.001,
        0.004,
        0.011,
        0.027,
        0.001,
        -0.72,
        -0.43,
        0.41
      );
    parent = body;
    arm([0.065, -0.114, 0.123], [0.199, -0.243, 0.235], 0.047, false);
    oval(glove, 0.038, -0.098, 0.093, 0.038, 0.052, 0.058, -0.38, 0, 0.18);
    for (let i = 0; i < 3; i++) {
      const y = -0.088 - i * 0.022,
        z = 0.056 + 0.006 * i;
      finger(
        [
          [0.04, y, z],
          [0.017, y, z - 0.025],
          [-0.012, y, z - 0.024],
          [-0.026, y, z - 0.002],
          [-0.021, y, z + 0.018],
        ],
        0.012 - 0.0004 * i
      );
    }
    finger(
      [
        [0.039, -0.074, 0.071],
        [0.042, -0.053, 0.035],
        [0.02, -0.057, 0.009],
        [0.001, -0.061, 0.012],
      ],
      0.011
    );
    finger(
      [
        [0.038, -0.073, 0.115],
        [-0.008, -0.058, 0.11],
        [-0.028, -0.054, 0.087],
        [-0.031, -0.052, 0.059],
      ],
      0.014
    );
    arc(
      patch,
      [
        [-0.027, -0.139, 0.064],
        [-0.034, -0.126, 0.065],
        [-0.036, -0.106, 0.062],
        [-0.032, -0.082, 0.055],
      ],
      0.0014
    );
    // Batch the static submeshes per material. Four groups move independently.
    for (const g of [body, support, magazine, slide]) {
      const byMaterial = new Map();
      for (const o of g.children) {
        if (!byMaterial.has(o.material)) byMaterial.set(o.material, []);
        o.updateMatrix();
        const geo = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry;
        byMaterial.get(o.material).push(geo.applyMatrix4(o.matrix));
      }
      g.clear();
      for (const [m, geos] of byMaterial) g.add(new T.Mesh(T.mergeGeometries(geos), m));
    }
    stage.add(new T.HemisphereLight(0xd4e4f7, 0x50535c, 1.3));
    function light(color, amount, x, y, z) {
      const l = new T.DirectionalLight(color, amount);
      l.position.set(x, y, z);
      stage.add(l);
    }
    light(0xe2ecfa, 2.3, -2, 3, 1);
    light(0xadcff8, 3.7, -1, 1, -1.5);
    light(0xff8656, 2.5, 3, 0.7, -1.5);
    const flash = new T.PointLight(0xff8936, 0, 0.72);
    flash.position.set(0, 0.022, -0.551);
    rig.add(flash);
    const tip = V(0, 0, -0.55);
    let size = '',
      lost = false;
    canvas.addEventListener('webglcontextlost', () => {
      lost = true;
    });
    function draw(ctx, w, h, ads, t, kick, reload, beam, sway = 0) {
      if (lost) return false;
      const a = smooth(ads),
        lean = 1 - a,
        tall = w < h;
      const f = h * (tall ? 0.68 : 0.861),
        R = Math.min(w, h) * 0.293;
      if (size !== w + 'x' + h) {
        size = w + 'x' + h;
        const scale = Math.min(devicePixelRatio || 1, 1.65, 1250 / Math.max(w, h));
        renderer.setSize(Math.round(w * scale), Math.round(h * scale), false);
        camera.fov = (Math.atan((0.5 * h) / f) * 360) / Math.PI;
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }
      const drop = Math.sin(reload * Math.PI),
        breath = Math.sin(t * 2.1);
      rig.position.set(
        mix(tall ? 0.073 : 0.131, 0, a) + (0.0017 * Math.sin(t * 1.3) + sway) * lean,
        mix(tall ? -0.176 : -0.153, -oy, a) + (0.0018 * breath - 0.01 * drop + 0.002 * kick) * lean,
        mix(tall ? -0.483 : -0.493, -oz - (f * aperture) / R, a) + 0.014 * kick * lean
      );
      rig.rotation.set(
        lean * ((tall ? 0.096 : 0.103) + kick * 0.036 - drop * 0.038),
        lean * ((tall ? 0.199 : 0.316) + 0.072 * drop + sway * 2),
        lean * (-0.049 + drop * 1.0 + breath * 0.002)
      );
      const hand = smooth(reload / 0.31) - smooth((reload - 0.66) / 0.34);
      support.position.set(-0.028 * hand, -0.077 * hand + 0.028 * drop, 0.149 * hand);
      const pull = smooth((reload - 0.18) / 0.21) - smooth((reload - 0.56) / 0.19);
      magazine.position.set(-0.02 * pull, -0.168 * pull, -0.027 * pull);
      slide.position.z = kick * 0.047;
      flash.intensity = beam * 0.46;
      renderer.render(stage, camera);
      const pt = tip.clone().applyMatrix4(rig.matrixWorld).project(camera);
      ctx.drawImage(canvas, 0, 0, w, h);
      return { x: ((pt.x + 1) * w) / 2, y: ((1 - pt.y) * h) / 2 };
    }
    function dispose() {
      stage.traverse((o) => {
        if (o.isMesh) {
          o.geometry.dispose();
          o.material.map?.dispose();
          o.material.dispose();
        }
      });
      renderer.dispose();
    }
    return { draw, dispose };
  }
  window.createViewmodel = build;
})();
