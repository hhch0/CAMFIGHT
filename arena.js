/* The host owns movement, damage, ammunition, the zone and the outcome.
   No camera data or device identifiers are included in a game packet. */
(() => {
  'use strict';
  const maxPlayers = 6,
    range = 15,
    magazine = 30,
    reloadTime = 1800;
  const clamp = (n, a, b) => (Number.isFinite(n) ? Math.min(b, Math.max(a, n)) : 0);
  const safeName = (s) =>
    typeof s === 'string'
      ? s
          .replace(/[\u0000-\u001f\u007f-\u009f\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '')
          .trim()
          .slice(0, 12)
      : '';
  const codeAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const makeCode = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(6)), (n) => codeAlphabet[n % 32]).join('');
  const validCode = (s) =>
    typeof s === 'string' && s.length === 6 && [...s].every((c) => codeAlphabet.includes(c));
  // All peers draw these same cylinders. The host tests rays and player movement against them.
  const cover = [];
  for (let i = 0; i < 6; i++) {
    const a = ((i + 0.5) * Math.PI) / 3;
    for (const shift of [-0.36, 0.36]) {
      const x = 5.05 * Math.sin(a) + shift * Math.cos(a);
      const z = 5.05 * Math.cos(a) - shift * Math.sin(a);
      cover.push({ x, z, r: 0.36, h: 2.06 });
    }
  }
  function obstructed(p, target) {
    const dx = target.x - p.x,
      dz = target.z - p.z,
      l2 = dx * dx + dz * dz;
    if (l2 < 0.0001) return false;
    return cover.some((c) => {
      const t = clamp(((c.x - p.x) * dx + (c.z - p.z) * dz) / l2, 0, 1);
      return (p.x + dx * t - c.x) ** 2 + (p.z + dz * t - c.z) ** 2 < c.r * c.r;
    });
  }
  // One ray through the viewport centre for solo and multiplayer, raised or lowered.
  // Coordinates are relative to the observer in the virtual field.
  const eye = 1.6;
  function intersect(dx, dz, az, el, h = 1.76, bulk = 1) {
    const d = dx * Math.sin(az) - dz * Math.cos(az);
    if (d <= 0) return null;
    const height = eye + d * Math.tan(el);
    if (height < 0 || height > h) return null;
    const head = height > 0.86 * h;
    const halfWidth = ((head ? 0.15 : height < 0.44 * h ? 0.205 : 0.287) * bulk * h) / 1.76;
    if (Math.abs(dx * Math.cos(az) + dz * Math.sin(az)) > halfWidth + Math.min(0.045, d * 0.0025))
      return null;
    return { d, head, x: Math.sin(az) * d, y: height - eye, z: -Math.cos(az) * d };
  }
  // 실제 사람 판정(1대1): 쏜 사람의 기기가 카메라로 상대를 인식해 맞은 부위를 알리고, 방장은 그 값으로 피해를 준다.
  // 가상 위치와 안전 구역은 쓰지 않는다. 제한 시간이 지나면 체력이 많은 쪽이 이긴다.
  const zones = { head: 38, body: 17, limb: 11 },
    tagLimit = 180;
  const createSimulation = (roster, now, options = {}) => {
    const tag = !!options.tag && roster.length === 2;
    const start = now + 3000;
    let previous = start,
      finished = false,
      winner = null,
      radius = range;
    const units = roster.map(({ id, name }, i) => {
      const a = (i * Math.PI * 2) / roster.length;
      return {
        id,
        name,
        x: 8 * Math.sin(a),
        z: 8 * Math.cos(a),
        az: -a + 0.08,
        el: -0.025,
        hp: 100,
        kills: 0,
        ammo: magazine,
        hits: 0,
        shots: 0,
        rank: 0,
        nextShot: start,
        reloadEnd: 0,
        damageAt: start,
        injuredBy: null,
        seen: 0,
        cmd: null,
        lastHead: false,
      };
    });
    const live = () => units.filter((p) => p.hp > 0);
    function damage(p, d, from) {
      if (!p.hp) return;
      const rank = live().length;
      p.hp = Math.max(0, p.hp - d);
      p.injuredBy = from?.id ?? null;
      if (p.hp === 0) {
        p.rank = rank;
        if (from) from.kills++;
      }
    }
    function input(id, c, time) {
      const p = units.find((p) => p.id === id);
      if (!p?.hp || !c || typeof c !== 'object' || finished) return;
      p.az = clamp(c.az, -Math.PI, Math.PI);
      p.el = clamp(c.el, -Math.PI / 2, Math.PI / 2);
      const zone = tag && Object.hasOwn(zones, c.zone) ? c.zone : null;
      p.cmd = {
        x: clamp(c.x, -1, 1),
        y: clamp(c.y, -1, 1),
        ads: !!c.ads,
        fire: !!c.fire,
        zone,
        // A later movement packet in this tick must not redirect a tap.
        tap: p.cmd?.tap || (c.tap ? { az: p.az, el: p.el, zone } : null),
        reload: !!c.reload || !!p.cmd?.reload,
      };
      p.seen = time;
    }
    function shoot(p, t) {
      const { az, el } = p.cmd.tap || p;
      let target = null,
        near = Infinity,
        head = false;
      p.nextShot = t + 132;
      p.shots++;
      p.ammo--;
      if (!p.ammo) p.reloadEnd = t + reloadTime;
      if (tag) {
        const zone = (p.cmd.tap || p.cmd).zone,
          rival = live().find((e) => e !== p);
        if (zone && rival) {
          p.hits++;
          p.lastHead = zone === 'head';
          damage(rival, zones[zone], p);
        }
        return;
      }
      for (const e of live()) {
        if (e === p) continue;
        const hit = intersect(e.x - p.x, e.z - p.z, az, el);
        if (!hit || hit.d >= near || obstructed(p, { x: p.x + hit.x, z: p.z + hit.z })) continue;
        target = e;
        near = hit.d;
        head = hit.head;
      }
      if (target) {
        p.hits++;
        p.lastHead = head;
        damage(target, head ? 38 : 17, p);
      }
    }
    function step(now) {
      const dt = clamp((now - previous) / 1000, 0, 0.12),
        elapsed = (now - start) / 1000;
      previous = Math.max(start, now);
      if (!finished && elapsed >= 0) {
        radius = tag ? range : Math.max(0, range - Math.max(0, elapsed - 12) * 0.245);
        if (tag && elapsed >= tagLimit) {
          // 시간 종료: 체력이 적은 쪽이 진다. 같으면 둘 다 탈락해 무승부가 된다.
          const [a, b] = units,
            ha = a.hp,
            hb = b.hp;
          if (ha <= hb) damage(a, 100, null);
          if (hb <= ha) damage(b, 100, null);
        }
        for (const p of live()) {
          const cmd = p.cmd;
          if (p.reloadEnd && now >= p.reloadEnd) {
            p.ammo = magazine;
            p.reloadEnd = 0;
          }
          if (!cmd || now - p.seen > 420) {
            p.cmd = null;
            continue;
          }
          if (tag) continue; // 실제로 걸어서 움직인다
          const speed = ((cmd.ads ? 2.2 : 4.2) * dt) / Math.max(1, Math.hypot(cmd.x, cmd.y));
          const s = Math.sin(p.az),
            c = Math.cos(p.az);
          p.x += (c * cmd.x + s * cmd.y) * speed;
          p.z += (s * cmd.x - c * cmd.y) * speed;
          const r = Math.max(1, Math.hypot(p.x, p.z) / range);
          p.x /= r;
          p.z /= r;
        }
        // Avoid spawning a viewpoint inside another player's model.
        const active = live();
        for (let i = 0; i < active.length; i++)
          for (const b of active.slice(i + 1)) {
            const a = active[i],
              dx = b.x - a.x,
              dz = b.z - a.z,
              r = Math.hypot(dx, dz);
            if (r >= 1.32) continue;
            const push = (1.32 - r) / 2,
              u = r ? dx / r : 1,
              v = r ? dz / r : 0;
            a.x -= u * push;
            a.z -= v * push;
            b.x += u * push;
            b.z += v * push;
          }
        for (const p of active) {
          for (const c of cover) {
            const dx = p.x - c.x,
              dz = p.z - c.z,
              r = Math.hypot(dx, dz),
              limit = c.r + 0.34;
            if (r < limit) {
              p.x = c.x + (r ? dx / r : 1) * limit;
              p.z = c.z + (r ? dz / r : 0) * limit;
            }
          }
          const outer = Math.max(1, Math.hypot(p.x, p.z) / range);
          p.x /= outer;
          p.z /= outer;
          const cmd = p.cmd;
          if (!p.hp) continue;
          if (cmd) {
            if (cmd.reload && p.ammo < magazine && !p.reloadEnd) p.reloadEnd = now + reloadTime;
            if ((cmd.fire || cmd.tap) && !p.reloadEnd && p.ammo > 0 && now >= p.nextShot) shoot(p, now);
            cmd.tap = cmd.reload = false;
          }
          if (!tag && (radius <= 0 || Math.hypot(p.x, p.z) > radius) && now >= p.damageAt) {
            damage(p, radius <= 0 ? 25 : 8, null);
            p.damageAt = now + 500;
          }
        }
      } else if (elapsed < 0) {
        for (const p of units) if (p.cmd) p.cmd.tap = false;
      }
      if (!finished && live().length <= 1) {
        finished = true;
        const survivor = live()[0];
        if (survivor) {
          winner = survivor.id;
          survivor.rank = 1;
        } else {
          for (const p of units) if (p.rank === 1) p.rank = 2;
        }
      }
      return {
        type: 'state',
        tag,
        left: tag ? Math.max(0, tagLimit - Math.max(0, elapsed)) : 0,
        radius,
        elapsed,
        finished,
        winner,
        players: units.map((p) => ({
          id: p.id,
          name: p.name,
          x: p.x,
          z: p.z,
          az: p.az,
          hp: p.hp,
          shots: p.shots,
          hits: p.hits,
          head: p.lastHead,
          kills: p.kills,
          rank: p.rank,
          ammo: p.ammo,
          reload: Math.max(0, p.reloadEnd - now),
          attacker: p.injuredBy,
        })),
      };
    }
    function remove(id) {
      const p = units.find((p) => p.id === id);
      if (p) damage(p, 100, null);
    }
    return { step, input, remove };
  };

  // A guest gets a fresh opaque endpoint without an extra HTTP round trip.
  function endpoint() {
    return (
      'cfp-' +
      Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
    );
  }
  function networkOptions() {
    const config = globalThis.peerjs?.util?.defaultConfig;
    if (!config?.iceServers) return { secure: true, debug: 0 };
    // Try the same relay endpoints on TCP as well as the default UDP.
    const iceServers = config.iceServers.map((server) => {
      const urls = [server.urls].flat();
      const tcp = urls
        .filter((url) => url.startsWith('turn:') && !url.includes('?'))
        .map((url) => url + '?transport=tcp');
      return { ...server, urls: [...urls, ...tcp] };
    });
    return { secure: true, debug: 0, config: { ...config, iceServers } };
  }

  // Some browsers cannot negotiate a loopback ICE route. Only a tab within
  // the same origin and browser profile can answer this local discovery.
  function tabBridge(room, host, id, me, handlers) {
    if (typeof window === 'undefined' || !window.BroadcastChannel) return null;
    let bus;
    try {
      bus = new BroadcastChannel('camfight.v4.' + room);
    } catch (_) {
      return null;
    }
    const ports = new Map();
    let closed = false;
    const from = host ? 'host' : id;
    function post(to, kind, data) {
      if (!closed) bus.postMessage({ from, to, kind, data });
    }
    function makePort(remote, nickname) {
      const listeners = new Map();
      function drop() {
        if (!ports.delete(remote)) return;
        port.open = false;
        listeners.get('close')?.();
      }
      const port = {
        open: true,
        local: true,
        label: 'camfight-v4',
        metadata: { nickname },
        on(type, fn) {
          listeners.set(type, fn);
        },
        send(data) {
          if (port.open) post(remote, 'data', data);
        },
        close() {
          if (port.open) post(remote, 'close');
          drop();
        },
        deliver(packet) {
          listeners.get('data')?.(packet);
        },
        drop,
      };
      ports.set(remote, port);
      return port;
    }
    bus.onmessage = ({ data: m }) => {
      if (!m || closed || m.to !== from || typeof m.from !== 'string') return;
      if (host) {
        if (m.kind === 'probe' && handlers.available()) post(m.from, 'present');
        if (m.kind === 'join' && handlers.available() && !ports.has(m.from)) {
          handlers.accept(makePort(m.from, safeName(m.data)));
        }
      } else if (m.from === 'host' && m.kind === 'present' && !ports.has('host') && handlers.available()) {
        const port = makePort('host', me);
        handlers.attach(port);
        post('host', 'join', me);
      }
      const port = ports.get(m.from);
      if (m.kind === 'close') port?.drop();
      if (m.kind === 'data') port?.deliver(m.data);
    };
    return {
      probe: () => post('host', 'probe'),
      close() {
        if (closed) return;
        for (const port of ports.values()) port.close();
        closed = true;
        bus.close();
      },
    };
  }

  // Star topology. One reliable data channel per guest and no shared lobby directory.
  function connect({ name, code, events, options, cam }) {
    const host = !code,
      room = code || makeCode(),
      prefix = 'camfight-v4-';
    const me = safeName(name);
    if (!me || !validCode(room)) throw Error('닉네임과 초대 코드를 확인하세요.');
    const id = host ? prefix + room : endpoint();
    const peer = new Peer(id, options || networkOptions());
    let own = host ? 0 : null,
      leader = null,
      closed = false,
      game = null,
      tick = null,
      cycle = 0,
      nextId = 1;
    let roster = host ? [{ id: 0, name: me, ready: true, cam: !!cam, trk: false }] : [],
      ready = false,
      tagMode = false,
      capsSent = false,
      mine = { cam: !!cam, trk: false };
    const tagReady = () => tagMode && roster.length === 2 && roster.every((p) => p.cam);
    let lastSeen = performance.now(),
      lastRoster = null;
    const guests = new Map();
    // Signaling can open again while the existing data channel is still alive.
    const knownConnections = new WeakSet();
    const bridge = tabBridge(room, host, id, me, {
      available: () => !closed && (host ? ready : !ready),
      accept,
      attach(port) {
        const direct = leader;
        attachGuest(port);
        direct?.close();
        peer.destroy();
      },
    });
    const probeTimer =
      !host && bridge
        ? setTimeout(() => {
            if (!closed && !ready) bridge.probe();
          }, 9000)
        : null;
    const send = (conn, pkt) => {
      if (conn?.open) {
        try {
          conn.send(pkt);
        } catch (_) {
          /* Close handler owns cleanup. */
        }
      }
    };
    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      clearTimeout(probeTimer);
      bridge?.close();
      clearInterval(watch);
      clearInterval(tick);
      peer.destroy();
      guests.clear();
      game = null;
    }
    function fail(msg) {
      if (closed) return;
      close();
      events.error(msg);
    }
    const timeout = setTimeout(
      () =>
        fail(
          '연결 시간이 초과됐습니다. 방장 화면이 켜져 있는지 확인한 후 Wi-Fi 또는 모바일 데이터로 전환해 다시 시도하세요.'
        ),
      25000
    );
    function publishRoster() {
      if (closed || game) return;
      if (!ready) {
        ready = true;
        clearTimeout(timeout);
      }
      if (host) for (const [id, g] of guests) send(g.conn, { type: 'roster', roster, own: id, tag: tagMode });
      lastRoster = { host, room, own, roster, local: !!leader?.local, tag: tagMode };
      events.room(lastRoster);
    }
    function remove(id) {
      if (closed || !guests.has(id)) return;
      guests.delete(id);
      roster = roster.filter((p) => p.id !== id);
      if (game) game.remove(id);
      else publishRoster();
    }
    function accept(conn) {
      if (closed) return;
      const name = safeName(conn.metadata?.nickname);
      let msg = '';
      if (!host || !name || conn.label !== 'camfight-v4') msg = '접속 정보를 확인하세요.';
      else if (game) msg = '이미 대전 중입니다. 종료 후 다시 참가하세요.';
      else if (roster.length >= maxPlayers) msg = '참가 인원이 가득 찼습니다.';
      else if (roster.some((p) => p.name === name)) msg = '이미 사용 중인 닉네임입니다.';
      if (msg) {
        send(conn, { type: 'reject', msg });
        setTimeout(() => conn.close(), 500);
        return;
      }
      const id = nextId++,
        g = { conn, seen: performance.now() };
      guests.set(id, g);
      roster.push({ id, name, ready: true, cam: false, trk: false });
      conn.on('close', () => remove(id));
      conn.on('error', () => remove(id));
      conn.on('data', (c) => {
        if (closed || !guests.has(id) || !c || typeof c !== 'object') return;
        g.seen = performance.now();
        if (c.type === 'cmd' && game && c.round === cycle) game.input(id, c, g.seen);
        if (c.type === 'ready' && !game) {
          roster.find((p) => p.id === id).ready = true;
          publishRoster();
        }
        if (c.type === 'caps' && !game) {
          const p = roster.find((p) => p.id === id);
          p.cam = !!c.cam;
          p.trk = !!c.cam && !!c.trk;
          publishRoster();
        }
        if (c.type === 'bye') {
          remove(id);
          conn.close();
        }
      });
      publishRoster();
    }
    function receive(m) {
      if (closed || !m || typeof m !== 'object') return;
      lastSeen = performance.now();
      if (m.type === 'reject') return fail(String(m.msg).slice(0, 100));
      if (m.type === 'roster' && Array.isArray(m.roster) && m.roster.length <= maxPlayers) {
        own = m.own;
        roster = m.roster.map((p) => ({
          id: p.id,
          name: safeName(p.name),
          ready: !!p.ready,
          cam: !!p.cam,
          trk: !!p.trk,
        }));
        if (!roster.some((p) => p.id === own)) return fail('대기실 정보를 가져올 수 없습니다.');
        tagMode = !!m.tag;
        publishRoster();
        if (!capsSent) {
          capsSent = true;
          send(leader, { type: 'caps', ...mine });
        }
      }
      if (
        m.type === 'state' &&
        ready &&
        Array.isArray(m.players) &&
        m.players.length <= maxPlayers &&
        m.round >= cycle
      ) {
        if (!m.players.some((p) => p.id === own)) return;
        const fresh = m.round !== cycle;
        cycle = m.round;
        events.state(m, own, fresh);
      }
    }
    peer.on('connection', (conn) => {
      if (!host) {
        conn.close();
        return;
      }
      if (closed || knownConnections.has(conn)) return;
      knownConnections.add(conn);
      conn.on('error', () => {});
      if (conn.open) accept(conn);
      else conn.once('open', () => accept(conn));
    });
    function attachGuest(conn) {
      if (!conn) return fail('방에 연결할 수 없습니다.');
      leader = conn;
      conn.on('data', (m) => {
        if (leader === conn) receive(m);
      });
      conn.on('close', () => {
        if (leader === conn) fail('방장이 나가거나 연결이 끊겼습니다.');
      });
      conn.on('error', () => {
        if (leader === conn) fail('방과의 연결이 끊겼습니다.');
      });
    }
    peer.once('open', () => {
      if (closed || leader?.local) return;
      if (host) return publishRoster();
      attachGuest(
        peer.connect(prefix + room, {
          label: 'camfight-v4',
          metadata: { nickname: me },
          serialization: 'json',
          reliable: true,
        })
      );
    });
    peer.on('error', (e) => {
      if (closed || leader?.local) return;
      if (e.type === 'peer-unavailable' && !host)
        return fail('열려 있는 방을 찾지 못했습니다. 코드를 확인하세요.');
      if (e.type === 'unavailable-id') return fail('방 코드가 중복되었습니다. 다시 만들어 주세요.');
      if (ready && ['peer-unavailable', 'webrtc', 'disconnected'].includes(e.type)) return;
      fail('서버에 연결할 수 없습니다. 인터넷을 확인하고 다시 시도하세요.');
    });
    peer.on('disconnected', () => {
      if (!closed && !leader?.local && !peer.destroyed)
        try {
          peer.reconnect();
        } catch (_) {
          fail('연결이 끊겼습니다.');
        }
    });
    const watch = setInterval(() => {
      if (!ready || closed) return;
      const now = performance.now();
      if (host) {
        for (const [id, g] of guests) {
          if (now - g.seen > 18000) {
            remove(id);
            g.conn.close();
          } else send(g.conn, { type: 'ping' });
        }
      } else {
        if (now - lastSeen > 18000) return fail('방장의 응답이 없습니다.');
        send(leader, { type: 'ping' });
      }
    }, 2500);
    function start() {
      if (!host || game || closed || roster.length < 2 || !roster.every((p) => p.ready)) return;
      // 한쪽이라도 인식 모델이 없으면 그 사람만 명중을 못 내므로 시작하지 않는다.
      if (tagReady() && !roster.every((p) => p.trk)) return;
      cycle++;
      game = createSimulation(roster, performance.now(), { tag: tagReady() });
      roster.forEach((p) => (p.ready = false));
      let first = true;
      const broadcast = () => {
        const m = game.step(performance.now());
        m.round = cycle;
        for (const g of guests.values()) send(g.conn, m);
        events.state(m, own, first);
        first = false;
        if (m.finished) {
          clearInterval(tick);
          game = null;
          publishRoster();
        }
      };
      tick = setInterval(broadcast, 50);
      broadcast();
    }
    return {
      start,
      close() {
        if (!host) send(leader, { type: 'bye' });
        close();
      },
      send(cmd) {
        if (closed || !ready) return;
        if (host) game?.input(own, cmd, performance.now());
        else send(leader, { ...cmd, type: 'cmd', round: cycle });
      },
      // 방장만 판정 방식을 고른다. 두 명 모두 카메라를 쓸 때만 실제로 적용된다.
      mode(on) {
        if (!host || game || closed) return;
        tagMode = !!on;
        publishRoster();
      },
      // 내 기기의 카메라·사람 인식 준비 상태를 방에 알린다.
      caps(c) {
        if (closed) return;
        mine = { cam: !!c.cam, trk: !!c.cam && !!c.trk };
        if (host) {
          if (game) return;
          Object.assign(roster[0], mine);
          publishRoster();
        } else if (capsSent) send(leader, { type: 'caps', ...mine });
      },
      again() {
        if (host) {
          roster[0].ready = true;
          publishRoster();
        } else {
          send(leader, { type: 'ready' });
          if (lastRoster) events.room(lastRoster);
        }
      },
    };
  }
  globalThis.FieldArena = {
    eye,
    intersect,
    connect,
    createSimulation,
    validCode,
    safeName,
    maxPlayers,
    range,
    cover,
    obstructed,
  };
})();
