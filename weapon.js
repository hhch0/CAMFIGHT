/* CF-07 · first-person model. +Y is up, -Z is forward. Keep everything, including
   the glove and the replaceable sight, in the same coordinate system. */
(() => {
  'use strict';
  const mix = (a, b, t) => a + (b - a) * t;
  const smooth = (t) => ((t = Math.max(0, Math.min(1, t))), t * t * (3 - 2 * t));
  const tau = Math.PI * 2;
  const sight = { y: 78, z: -24 };
  const muzzleZ = -512;
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  function build() {
    const T = THREE,
      stage = new T.Scene(),
      camera = new T.PerspectiveCamera(60, 1, 7, 3000);
    const canvas = document.createElement('canvas');
    const cfg = { alpha: true, antialias: true, powerPreference: 'low-power' };
    const context = canvas.getContext('webgl2', cfg) || canvas.getContext('webgl', cfg);
    if (!context) throw Error('WebGL is disabled');
    const renderer = new T.WebGLRenderer({ ...cfg, canvas, context });
    const group = (parent) => {
      const g = new T.Group();
      parent.add(g);
      return g;
    };
    const rig = group(stage),
      receiver = group(rig),
      optic = group(rig),
      hand = group(rig),
      mag = group(rig),
      action = group(rig);
    let parent = receiver,
      seed = 18953;
    const random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) | 0) >>> 0) / 4294967296;
    function paint(w, h, fn) {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      fn(c.getContext('2d'), w, h);
      const t = new T.CanvasTexture(c);
      t.colorSpace = T.SRGBColorSpace;
      t.wrapS = t.wrapT = T.RepeatWrapping;
      t.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 4);
      return t;
    }
    // Fine pitting and long grain occupy different scales. Sample in model space
    // so a narrow fillet and a large panel get the same grain size.
    function grain(cloth) {
      return paint(512, 512, (c, w, h) => {
        const im = c.createImageData(w, h);
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const weave = cloth
              ? 19 * Math.sin(((x + y) * Math.PI) / 2) +
                9 * Math.sin(((x - y) * Math.PI) / 4) +
                (x % 42 < 2 || y % 42 < 2 ? -16 : 0)
              : 0;
            const k = 192 + 60 * random() + weave;
            im.data.set([k, k, k, 255], (y * w + x) * 4);
          }
        c.putImageData(im, 0, 0);
        for (let j = 0; j < 450; j++) {
          const x = w * random(),
            y = h * random(),
            a = random() * tau;
          const l = 2 + random() ** 3 * 55;
          c.lineWidth = 0.3 + random() * 1.2;
          c.strokeStyle = random() < 0.46 ? '#281d1635' : '#ffffffcd';
          c.beginPath();
          c.moveTo(x, y);
          c.lineTo(x + Math.sin(a) * l * 0.42, y + Math.cos(a) * l);
          c.stroke();
        }
        for (let j = 0; j < 180; j++) {
          const x = w * random(),
            y = h * random(),
            r = 5 + random() * 40;
          const g = c.createRadialGradient(x, y, 0, x, y, r);
          g.addColorStop(0, '#201c1718');
          g.addColorStop(1, '#30271b00');
          c.fillStyle = g;
          c.fillRect(x - r, y - r, r * 2, r * 2);
        }
      });
    }
    const metal = grain(false),
      cloth = grain(true);
    function finish(color, gloss, spec, map = metal) {
      const m = new T.MeshPhongMaterial({ color, shininess: gloss, specular: spec, map, vertexColors: true });
      m.onBeforeCompile = (shader) => {
        shader.vertexShader =
          'varying vec3 cfP;\nvarying vec3 cfN;\n' +
          shader.vertexShader.replace(
            '#include <begin_vertex>',
            '#include <begin_vertex>\ncfP=position; cfN=normal;'
          );
        shader.fragmentShader =
          'varying vec3 cfP;\nvarying vec3 cfN;\n' +
          shader.fragmentShader
            .replace(
              '#include <map_fragment>',
              `
          vec3 n=abs(normalize(cfN));
          vec2 uvA=(cfP.xz+vec2(cfP.y*.53,cfP.y*.26))*.009;
          vec2 uvB=(cfP.xy+cfP.z*vec2(.55,-.62))*.009;
          float mask=smoothstep(.24,.8,n.y);
          float rough=mix(texture2D(map,uvB).r,texture2D(map,uvA).r,mask);
          float patina=texture2D(map,uvA*.29-uvB*.45).r;
          diffuseColor.rgb*=max(.14,rough*1.34+patina*.57-.49);
          `
            )
            .replace(
              '#include <specularmap_fragment>',
              '#include <specularmap_fragment>\nspecularStrength *= .32+.87*rough;'
            );
      };
      return m;
    }
    const graphite = finish(0x383a3c, 29, 0x414447),
      blued = finish(0x292b2d, 34, 0x303237),
      dark = finish(0x151719, 28, 0x181a1e),
      polymer = finish(0x202226, 13, 0x131619),
      cut = finish(0x505355, 38, 0x404246),
      steel = finish(0x77766f, 31, 0x535556),
      hole = finish(0x08090a, 6, 0x020203),
      tan = finish(0xceb895, 8, 0x100f0a, cloth),
      suede = finish(0xb69e7a, 7, 0x100e0d, cloth),
      hem = finish(0x806648, 8, 0x100d08, cloth),
      thread = finish(0xdbc6a1, 5, 0x0a0908, cloth),
      strap = finish(0x877256, 9, 0x0a0b0c, cloth),
      sleeve = finish(0x8b8065, 5, 0x0d0c0b, cloth);
    function part(geo, m, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
      const o = new T.Mesh(geo, m);
      o.position.set(x, y, z);
      o.rotation.set(rx, ry, rz);
      parent.add(o);
      return o;
    }
    function box(m, x, y, z, w, h, d, r = 0, rx = 0, ry = 0, rz = 0) {
      return part(
        r ? new T.RoundedBoxGeometry(w, h, d, 1, r) : new T.BoxGeometry(w, h, d),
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
    function arc(m, pts, r, n = 16) {
      return part(new T.TubeGeometry(new T.CatmullRomCurve3(pts.map((p) => V(...p))), n, r, 6, false), m);
    }
    function screw(x, y, z, r = 3.6, axis = 'x') {
      const cap = (m, d, size, n = 24) =>
        tube(
          m,
          x + (axis === 'x' ? d * Math.sign(x) : 0),
          y + (axis === 'y' ? d : 0),
          z + (axis === 'z' ? d : 0),
          size,
          0.7,
          axis,
          n
        );
      cap(hole, 0, r * 1.14);
      cap(cut, 0.34, r);
      cap(blued, 0.55, r * 0.84);
      cap(hole, 0.74, r * 0.52, 6);
    }
    function decal(x, y, z, w, h, angle, draw) {
      const texture = paint(512, Math.max(32, Math.round((512 * h) / w)), (c, W, H) => {
        c.scale(W / w, H / h);
        c.fillStyle = '#ddd8c8';
        draw(c);
      });
      const m = new T.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, opacity: 0.8 });
      part(new T.PlaneGeometry(w, h), m, x, y, z, 0, angle);
    }
    // General curved surface. Rows run along a part, columns around it.
    function skin(m, rows, n, point, closed = false) {
      const vert = [],
        uv = [],
        faces = [];
      for (let j = 0; j < rows; j++)
        for (let i = 0; i < n; i++) {
          vert.push(...point(j, (i * tau) / n));
          uv.push(i / n, j / (rows - 1));
          if (j === rows - 1 && !closed) continue;
          const k = j * n + i,
            l = j * n + ((i + 1) % n),
            u = ((j + 1) % rows) * n;
          faces.push(k, l, u + i, l, u + ((i + 1) % n), u + i);
        }
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.Float32BufferAttribute(vert, 3));
      g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
      g.setIndex(faces);
      g.computeVertexNormals();
      part(g, m);
    }
    const signed = (x, e) => Math.sign(x) * Math.pow(Math.abs(x), e);
    // Shoulder end, sculpted upper and lower receiver.
    box(polymer, 0, -9, 326, 59, 66, 219, 12);
    tube(blued, 0, -2, 216, 23, 52);
    tube(dark, 0, -2, 204, 25.2, 17);
    for (let i = 0; i < 6; i++) tube(graphite, 0, -2, 200 + i * 2.3, 25.55, 1.4);
    box(blued, 0, -15, 65, 50, 50, 258, 6);
    box(graphite, 0, 6, 65, 47, 41, 258, 8);
    tube(graphite, 0, 9, 67, 20, 254);
    box(dark, 0, -17, 61, 50.7, 2, 248, 0.65);
    box(blued, 0, -38, 0, 58, 63, 108, 6, -0.09);
    box(dark, 0, -68, -2, 61, 11, 113, 2.4, -0.09);
    box(polymer, 0, -94, 145, 39, 139, 54, 9, -0.38);
    box(blued, 0, -72, 87, 16, 8, 83, 2);
    arc(
      polymer,
      [
        [0, -40, 104],
        [0, -60, 105],
        [0, -67, 87],
      ],
      3
    );
    for (const side of [-1, 1]) {
      const s = side;
      box(dark, s * 24.8, -2, 93, 3, 19, 122, 1.3);
      box(hole, s * 26.4, -1, 95, 1.8, 13.5, 115, 0.8);
      box(graphite, s * 26, 12, 83, 4, 5, 150, 1.1);
      box(blued, s * 25.5, -24, 116, 4, 10, 67, 2.3);
      box(cut, s * 27, -19, 140, 4, 10, 27, 1.8, 0, 0, 0.24 * s);
      for (const z of [53, 113, 176]) screw(s * 25.8, -21, z, 3.1);
      screw(s * 25.5, 6, 17, 4);
      // Rear latch with raised grip ribs.
      box(dark, s * 26, 13.5, 181, 39, 13, 20, 3.6);
      box(blued, s * 30, 14, 183, 33, 11, 18, 2.9);
      for (let j = 0; j < 8; j++) box(graphite, s * (19 + j * 3.45), 14, 192.3, 1.4, 9, 1.8, 0.45);
      screw(s * 26, 20, 181, 3, 'y');
    }
    box(dark, 0, 16, 187, 50, 12, 16, 3.5);
    parent = action;
    box(cut, -26.9, -1, 83, 2, 12, 71, 0.6);
    box(blued, -29, -1, 64, 5.5, 13, 16, 1.8);
    for (let i = 0; i < 5; i++) box(graphite, -32, -1, 58 + i * 3, 1.3, 11, 1.6, 0.55);
    parent = mag;
    box(polymer, 0, -127, -8, 43, 148, 83, 6, 0.12);
    for (let i = 0; i < 4; i++) box(graphite, -21, -127, -38 + 20 * i, 4, 111, 12, 1.6, 0.12);
    box(blued, 0, -199, -17, 49, 15, 90, 2, 0.12);
    parent = receiver;
    // Handguard with chamfered ventilation slots and a recessed barrel jacket.
    tube(dark, 0, 0, -210, 24, 305, 'z', 16);
    box(graphite, 0, 0, -204, 49, 52, 280, 9);
    tube(blued, 0, 0, -70, 28, 16, 'z', 16);
    for (const s of [-1, 1]) {
      for (let i = 0; i < 7; i++) {
        const z = -321 + i * 36;
        box(blued, s * 24.5, 1, z, 2.2, 12.5, 28.5, 1);
        box(hole, s * 25.2, 1.7, z, 1.8, 9.6, 26, 0.8);
        box(cut, s * 25.55, -3.6, z, 1, 0.55, 21);
        box(dark, s * 21.2, 20, z, 11, 3, 24, 1.2, 0, 0, -s * 0.72);
        box(hole, s * 21.7, 20.9, z, 9, 2.2, 21, 1, 0, 0, -s * 0.72);
        box(blued, s * 21.5, -20, z, 11, 3, 23, 0.85, 0, 0, s * 0.65);
      }
      for (const z of [-336, -91, -70]) screw(s * 25, -10, z, 3.45);
    }
    tube(blued, 0, 0, -356, 21, 30);
    tube(dark, 0, 0, -432, 21.6, 151);
    for (const z of [-371, -382, -494, -501]) tube(graphite, 0, 0, z, 22.3, 2.2);
    tube(polymer, 0, 0, -508, 20.8, 8);
    // Tapered bridges, grooves and engraved indexing on the top rail.
    box(dark, 0, 26, -78, 23, 6, 528, 1.5);
    box(blued, 0, 29, -78, 30.6, 5, 526, 1.2);
    for (let i = 0; i < 43; i++) {
      const z = 172 - i * 12;
      box(graphite, 0, 32.7, z, 32, 5.8, 7.4, 1.12);
      if (i < 10 && i % 2 === 0) {
        const mark = paint(128, 48, (c) => {
          c.fillStyle = '#b9b6ab';
          c.font = 'bold 35px monospace';
          c.fillText('T' + String(i + 2).padStart(2, '0'), 31, 37);
        });
        part(
          new T.PlaneGeometry(10.1, 3.9),
          new T.MeshBasicMaterial({ map: mark, transparent: true, opacity: 0.58, depthWrite: false }),
          0,
          35.74,
          z,
          -Math.PI / 2
        );
      }
    }
    box(polymer, 0, 30.5, 182, 31, 6, 14, 2.5);
    decal(-25.17, -39, 1, 63, 20, -Math.PI / 2, (c) => {
      c.font = 'bold 7px monospace';
      c.fillText('CF–07', 2, 8);
      c.font = '4px monospace';
      c.fillText('SERIES   017   084', 2, 15);
      for (let j = 0; j < 10; j++)
        for (let k = 0; k < 10; k++) if (random() > 0.43) c.fillRect(45 + j * 1.4, 3 + k * 1.4, 1.4, 1.4);
    });
    // Removable reflex sight. The hood is a continuous hollow curved extrusion.
    // Only one translucent sheet covers the opening. It never samples the scene.
    function buildSight() {
      parent = optic;
      const z = sight.z;
      box(dark, 0, 37, z + 18, 48, 8, 87, 2.2);
      box(graphite, 0, 43, z + 18, 53, 12, 81, 2.6);
      box(blued, 0, 49, z + 16, 51, 12, 78, 3.1);
      box(polymer, 0, 54.5, z + 21, 49, 7, 62, 2.6);
      box(dark, 0, 51, z + 21, 44, 8, 60, 2.3);
      box(blued, 0, 56, z + 30, 46, 9, 41, 3.6);
      for (const s of [-1, 1]) {
        box(dark, s * 24, 39, z + 18, 8, 10, 65, 1.5);
        for (const off of [-3, 37]) screw(s * 28, 39, z + off, 4.3);
        box(blued, s * 25, 54, z + 7, 5, 20, 26, 2, 0.49);
      }
      const section = (a, w, h) => {
        const sy = signed(Math.sin(a), 0.48),
          sx = signed(Math.cos(a), 0.385);
        return [w * sx * (1 - 0.046 * sy), sight.y + h * (sy - 0.105 * sx * sx)];
      };
      const loop = [
        [25.8, 20.6, -6],
        [26.8, 21.5, -5],
        [26.8, 21.5, 4.5],
        [25.9, 20.8, 5.4],
        [22.9, 18.1, 5.4],
        [22.2, 17.5, 4.55],
        [22.2, 17.5, -5],
        [22.9, 18.1, -6],
      ];
      skin(
        blued,
        loop.length,
        80,
        (j, a) => {
          const [w, h, d] = loop[j],
            [x, y] = section(a, w, h);
          return [x, y, z + d + 0.08 * (sight.y - y)];
        },
        true
      );
      const seal = [
        [22.24, 17.6, -3],
        [22.3, 17.6, 2.9],
        [21.75, 17.1, 2.9],
        [21.75, 17.1, -3],
      ];
      skin(
        dark,
        seal.length,
        80,
        (j, a) => {
          const [w, h, d] = seal[j],
            [x, y] = section(a, w, h);
          return [x, y, z + d + 0.08 * (sight.y - y)];
        },
        true
      );
      const lens = new T.MeshBasicMaterial({
        color: 0x39767f,
        transparent: true,
        opacity: 0.084,
        side: T.DoubleSide,
        depthWrite: false,
      });
      skin(lens, 2, 80, (j, a) => [...section(a, j ? 0 : 22.5, j ? 0 : 17.7), z]);
      tube(dark, 0, 51, z + 56, 9.1, 3.5);
      tube(graphite, 0, 51, z + 58, 8.5, 2);
      tube(blued, 0, 51, z + 59.1, 6.5, 1.2);
      box(hole, 0, 51, z + 59.8, 10, 1.45, 0.7, 0.3, 0, 0, 0.41);
      screw(-18, 50, z + 55.9, 2.4, 'z');
      screw(18, 50, z + 55.9, 2.4, 'z');
      for (let j = 0; j < 16; j++) {
        const a = (j * tau) / 16;
        box(
          j === 0 ? steel : cut,
          Math.sin(a) * 7.5,
          51 + Math.cos(a) * 7.5,
          z + 59.1,
          0.5,
          j === 0 ? 2.1 : 1.1,
          0.28,
          0,
          0,
          0,
          -a
        );
      }
      decal(-25.75, 49, z + 25, 27, 8, -Math.PI / 2, (c) => {
        c.font = 'bold 5px monospace';
        c.fillText('RD  01', 2, 6);
      });
      decal(0, 38, z + 61.7, 30, 5, 0, (c) => {
        c.font = 'bold 3px monospace';
        c.fillStyle = '#b1ada2';
        c.fillText('CF    /   RD–01', 1.4, 3.65);
      });
      decal(0, 51, z + 60.18, 12, 12, 0, (c) => {
        c.fillStyle = '#d1cbbf';
        c.font = 'bold 2.7px monospace';
        c.fillText('R', 6.25, 4.2);
        c.beginPath();
        c.arc(6, 6, 4.2, 0.55, 2.35);
        c.strokeStyle = '#b9afa0';
        c.lineWidth = 0.33;
        c.stroke();
        c.beginPath();
        c.moveTo(10.9, 7.1);
        c.lineTo(10.2, 9.15);
        c.lineTo(8.75, 8.13);
        c.fill();
      });
    }
    buildSight();
    // Left hand. A continuous palm-to-wrist surface follows the handguard.
    // Each section describes the centre, the two radii and local tilt.
    parent = hand;
    function clothForm(m, profile, fold = 0, detail = 40) {
      const steps = (profile.length - 1) * 4;
      function sample(t, a) {
        const u = Math.min(0.999999, Math.max(0, t)) * (profile.length - 1),
          i = Math.floor(u),
          b = u - i;
        const [x, y, z, rx, ry, r] = profile[i].map((q, k) => {
          const prev = profile[Math.max(0, i - 1)][k],
            next = profile[i + 1][k],
            end = profile[Math.min(profile.length - 1, i + 2)][k];
          return (
            q +
            0.5 *
              b *
              (next - prev + b * (2 * prev - 5 * q + 4 * next - end + b * (3 * (q - next) + end - prev)))
          );
        });
        const wave =
          fold *
          (Math.sin(42 * t + Math.sin(3 * a + 4 * t) * 1.1) +
            Math.sin(68 * t + 2 * Math.cos(a + 2 * t)) * 0.52 +
            0.28 * Math.sin(6 * a + 15 * t) +
            0.3 * Math.sin(10 * a + 2 * t));
        const dx = (rx + wave) * signed(Math.cos(a), 0.87),
          dy = (ry + wave) * signed(Math.sin(a), 0.85);
        return [
          x + dx * Math.cos(r) - dy * Math.sin(r),
          y + dx * Math.sin(r) + dy * Math.cos(r),
          z + 3 * Math.cos(a) * fold,
        ];
      }
      skin(m, steps + 1, detail, (i, a) => sample(i / steps, a));
      return sample;
    }
    const palm = clothForm(
      tan,
      [
        [-20, -30, -287, 0, 0, -0.19],
        [-22, -34, -277, 26, 13, -0.18],
        [-33, -28, -252, 33, 24, -0.55],
        [-40, -28, -220, 32, 32, -0.53],
        [-50, -36, -193, 28, 36, -0.38],
        [-55, -45, -176, 31, 36, -0.51],
        [-61, -54, -151, 30, 34, -0.41],
        [-66, -64, -135, 32, 33, -0.38],
        [-69, -71, -121, 30, 32, -0.38],
        [-71, -75, -108, 32, 33, -0.37],
        [-74, -82, -97, 32, 32, -0.29],
        [-78, -91, -80, 33, 33, -0.27],
        [-79, -94, -73, 0, 0, -0.28],
      ],
      1.03
    );
    // The thumb follows the upper flank. Its stitched gusset runs back to the wrist.
    const thumb = clothForm(
      suede,
      [
        [-29, 10, -289, 0, 0, 0.1],
        [-30, 11, -285, 7.6, 8.7, -0.21],
        [-33.3, 11, -276, 10.7, 11.5, -0.23],
        [-36, 9, -254, 12.5, 12, -0.28],
        [-36.5, 7, -244, 13, 12.2, -0.35],
        [-38.4, 7, -238, 12.8, 11.5, -0.41],
        [-40, 5, -226, 15.7, 13, -0.5],
        [-43, 1, -212, 17.4, 14, -0.5],
        [-51, -10, -195, 17, 15, -0.48],
        [-54, -21, -177, 19, 14, -0.53],
        [-55, -35, -157, 18, 14, -0.6],
        [-58, -47, -143, 11, 12, -0.6],
        [-60, -53, -135, 0, 0, -0.5],
      ],
      0.46
    );
    const seam = (p, start, end, a, r, material = hem) =>
      arc(
        material,
        Array.from({ length: 21 }, (_, i) => {
          const t = mix(start, end, i / 20);
          return p(t, a(t));
        }),
        r,
        32
      );
    seam(thumb, 0.12, 0.82, (t) => 2.82 - 0.92 * t, 0.69);
    seam(thumb, 0.12, 0.82, (t) => 2.67 - 0.92 * t, 0.42, thread);
    seam(thumb, 0.11, 0.77, (t) => 0.98 - 0.25 * t, 0.5, thread);
    seam(palm, 0.35, 0.89, (t) => 2.22 + 0.29 * Math.cos(t * 7), 0.73);
    for (let j = 0; j < 15; j++) {
      const u = 0.35 + j * 0.035;
      arc(
        thread,
        [u, u + 0.011, u + 0.021].map((t) => palm(t, 2.14 + 0.29 * Math.cos(t * 7))),
        0.36,
        3
      );
    }
    seam(palm, 0.31, 0.94, (t) => 1.03 + 0.14 * Math.cos(t * 8), 0.73, suede);
    for (let i = 0; i < 4; i++) {
      const z = -267 + i * 23;
      const path = new T.CatmullRomCurve3(
        [
          [-45, -29, z],
          [-20, -38, z],
          [7, -37, z - 3],
          [26, -28, z - 7],
          [32, -9 + i * 1.5, z - 8],
          [32, 3 - i * 3, z - 11],
        ].map((p) => V(...p))
      );
      skin(i % 2 ? suede : tan, 25, 16, (j, a) => {
        const t = j / 24,
          v = path.getPoint(t),
          d = path.getTangent(t);
        const n = V(-d.y, d.x, 0).normalize(),
          k = d.clone().cross(n);
        const r = (12.6 - i * 0.33 - 1.8 * t - 0.7 * Math.cos(t * 30)) * Math.min(1, Math.sqrt(5 * (1 - t)));
        return v
          .addScaledVector(n, r * Math.cos(a))
          .addScaledVector(k, r * Math.sin(a))
          .toArray();
      });
    }
    const cuff = clothForm(
      strap,
      [
        [-69, -75, -117, 31, 32, -0.33],
        [-70, -75, -114, 35, 36, -0.31],
        [-71, -76, -109, 35, 36, -0.31],
        [-76, -84, -91, 36, 36, -0.31],
        [-77, -86, -88, 36.5, 36, -0.3],
        [-78, -88, -86, 32, 32, -0.3],
      ],
      0.27
    );
    for (const u of [0.34, 0.7])
      arc(
        hem,
        Array.from({ length: 41 }, (_, j) => cuff(u, (tau * j) / 40)),
        0.81,
        44
      );
    for (let q = 0; q < 19; q++) {
      const a = 0.62 + q * 0.104;
      arc(
        suede,
        [a, a + 0.032, a + 0.066].map((b) => cuff(0.42, b)),
        0.43,
        3
      );
    }
    clothForm(
      sleeve,
      [
        [-77, -91, -99, 30, 28, -0.1],
        [-80, -96, -91, 35, 36, -0.16],
        [-81, -100, -82, 37, 38, -0.21],
        [-87, -111, -76, 39, 41, -0.27],
        [-93, -120, -62, 43, 45, -0.3],
        [-95, -128, -52, 41, 42, -0.3],
        [-98, -134, -43, 47, 48, -0.2],
        [-108, -148, -19, 45, 49, -0.2],
        [-117, -161, -12, 49, 54, -0.2],
        [-126, -176, 12, 47, 50, -0.2],
        [-134, -195, 27, 54, 55, -0.2],
        [-176, -235, 97, 59, 60, -0.2],
        [-232, -320, 189, 67, 68, -0.2],
      ],
      1.75
    );
    // Contact shadows and worn bevels are stored on the vertices before batching.
    function weather(geo, g, m) {
      const p = geo.attributes.position,
        n = geo.attributes.normal,
        colors = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) {
        const x = Math.abs(p.getX(i)),
          y = p.getY(i),
          z = p.getZ(i);
        const edge = 1 - Math.max(Math.abs(n.getX(i)), Math.abs(n.getY(i)), Math.abs(n.getZ(i)));
        let light = 1;
        if (g === hand) {
          const clearance = Math.hypot(Math.max(0, x - 24), Math.max(0, Math.abs(y) - 25));
          light *= mix(0.29, 1, smooth(clearance / 18));
          light *= 0.95 + 0.15 * Math.sin(0.44 * z + 0.12 * x);
        } else {
          if (m !== hole) light += edge * (0.5 + 2.8 * random());
          if (g === receiver) {
            const nearSight = Math.hypot(
              Math.max(0, x - 26),
              Math.max(0, Math.abs(z + 5) - 40),
              Math.max(0, 36 - y)
            );
            light *= mix(0.24, 1, smooth(nearSight / 35));
            if (y > 23 && y < 32) light *= 0.53;
            if (z < -160 && z > -278 && y < 19) light *= 0.59;
            if (y < 0) light *= 0.82;
          }
          if (g === optic && y < 42) light *= 0.59;
        }
        colors.set([light, light, light], i * 3);
      }
      geo.setAttribute('color', new T.BufferAttribute(colors, 3));
    }
    for (const g of [receiver, optic, hand, mag, action]) {
      const batches = new Map();
      for (const o of [...g.children]) {
        if (o.material.transparent) continue;
        o.updateMatrix();
        const geo = o.geometry.applyMatrix4(o.matrix);
        weather(geo, g, o.material);
        if (!batches.has(o.material)) batches.set(o.material, []);
        batches.get(o.material).push(geo.index ? geo.toNonIndexed() : geo);
        g.remove(o);
      }
      for (const [m, geos] of batches) g.add(new T.Mesh(T.mergeGeometries(geos), m));
    }
    stage.add(new T.HemisphereLight(0xe4edf6, 0xa69884, 1.11));
    function key(color, power, x, y, z) {
      const l = new T.DirectionalLight(color, power);
      l.position.set(x, y, z);
      stage.add(l);
    }
    key(0xfff0dc, 2.15, -2, 4, 1);
    key(0xc3e0ff, 2.9, 1, 2, -3);
    key(0xf9e8d0, 0.65, 3, 1, 2);
    const flash = new T.PointLight(0xff994e, 0, 720);
    flash.position.set(0, 20, muzzleZ);
    rig.add(flash);
    let size = '',
      lost = false;
    // Browsers can take the WebGL context away on rotation or when the tab is
    // backgrounded. Fall back while it is gone, then return to the live model.
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      lost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      lost = false;
      size = '';
    });
    function draw(ctx, w, h, ads, t, kick, reload, beam, sway = 0) {
      if (lost) return false;
      const a = smooth(ads),
        lean = 1 - a,
        tall = w < h;
      if (size !== w + 'x' + h) {
        size = w + 'x' + h;
        const f = tall ? Math.min(0.86 * h, 1.76 * w) : 1.16 * h;
        const scale = Math.min(devicePixelRatio || 1, 2, 1760 / Math.max(w, h));
        renderer.setSize(Math.round(w * scale), Math.round(h * scale), false);
        camera.fov = (Math.atan((h * 0.5) / f) * 360) / Math.PI;
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }
      const drop = Math.sin(reload * Math.PI),
        breath = Math.sin(t * 1.82);
      const x = lean * ((tall ? 67 : 119) + 1.25 * Math.sin(t * 1.16) + sway * 640);
      const y = mix(tall ? -139 : -111, -sight.y, a) + lean * (1.45 * breath - 22 * drop + kick * 2);
      const z = mix(-445, -204, a) + kick * 11;
      rig.position.set(x, y, z);
      // The bore at low ready and the raised sight both converge at the optical
      // centre. Interpolate the reference height to avoid crossing the target.
      const dy = y + sight.y * a,
        dz = 8000 + z;
      rig.rotation.set(
        -Math.atan2(dy, dz) - 0.05 * drop,
        Math.atan2(x, Math.hypot(dy, dz)) + 0.085 * drop,
        drop * 0.82,
        'XYZ'
      );
      const reach = smooth(reload / 0.29) - smooth((reload - 0.63) / 0.37);
      hand.position.set(-28 * reach, -79 * reach + 18 * drop, 182 * reach);
      mag.position.set(
        -18 * drop,
        -166 * (smooth((reload - 0.19) / 0.21) - smooth((reload - 0.56) / 0.18)),
        -21 * drop
      );
      action.position.z = kick * 42;
      flash.intensity = beam * 410000;
      renderer.render(stage, camera);
      const pt = V(0, 0, muzzleZ).applyMatrix4(rig.matrixWorld).project(camera);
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
