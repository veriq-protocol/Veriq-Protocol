/* 3D figures for the app pages.
   A small perspective renderer on canvas 2D. Every
   <figure class="scene" data-scene="name"> on the page gets a canvas, a live
   readout and an HD render loop: full pixel density and 60 fps, falling back
   to a lighter density and 30 fps on a device that cannot keep up. */
(() => {
  "use strict";

  const { clamp, THEME_EVENT, hdRatio, frameGuard, HD_FPS } = window.Site;
  // The OS setting or the site's own Pause button (see site.js).
  const reducedMotion = window.Site?.reducedMotion || matchMedia("(prefers-reduced-motion: reduce)");
  const TAU = Math.PI * 2;
  const LITE_FPS = 30;
  const SCENES = {};

  /* ---------- Math ---------- */
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = (t) => t * t * (3 - 2 * t);
  function rotX([x, y, z], a) {
    const c = Math.cos(a),
      s = Math.sin(a);
    return [x, y * c - z * s, y * s + z * c];
  }
  function rotY([x, y, z], a) {
    const c = Math.cos(a),
      s = Math.sin(a);
    return [x * c + z * s, y, -x * s + z * c];
  }
  function rotZ([x, y, z], a) {
    const c = Math.cos(a),
      s = Math.sin(a);
    return [x * c - y * s, x * s + y * c, z];
  }
  // Deterministic random numbers, so every visit draws the same figure.
  function random(seed) {
    let s = seed % 2147483647 || 1;
    return () => {
      s = (s * 16807) % 2147483647;
      return (s - 1) / 2147483646;
    };
  }
  function gaussian(rand) {
    return Math.sqrt(-2 * Math.log(rand() + 1e-9)) * Math.cos(TAU * rand());
  }
  function fibonacciSphere(n, r = 1) {
    const out = [];
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {
      const y = 1 - (2 * (i + 0.5)) / n;
      const ring = Math.sqrt(1 - y * y);
      out.push([Math.cos(golden * i) * ring * r, y * r, Math.sin(golden * i) * ring * r]);
    }
    return out;
  }
  // Points of a circle of radius r in the XZ plane (y = height).
  function circleXZ(r, y = 0, n = 96) {
    return Array.from({ length: n + 1 }, (_, i) => {
      const a = (i / n) * TAU;
      return [Math.cos(a) * r, y, Math.sin(a) * r];
    });
  }
  // Points of a circle of radius r in the XY plane.
  function circleXY(r, n = 96) {
    return Array.from({ length: n + 1 }, (_, i) => {
      const a = (i / n) * TAU;
      return [Math.cos(a) * r, Math.sin(a) * r, 0];
    });
  }
  const CUBE_EDGES = [
    [0, 1], [1, 3], [3, 2], [2, 0],
    [4, 5], [5, 7], [7, 6], [6, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  function cubeCorners(half, center = [0, 0, 0]) {
    const out = [];
    for (let i = 0; i < 8; i++) out.push(add(center, [i & 1 ? half : -half, i & 2 ? half : -half, i & 4 ? half : -half]));
    return out;
  }

  /* ---------- View: camera, projection and drawing ---------- */
  function createView(ctx) {
    const view = {
      ctx,
      w: 1,
      h: 1,
      cx: 0,
      cy: 0,
      unit: 1,
      yaw: 0,
      pitch: 0,
      dist: 7,
      fit: 1.5,
      fitX: 0,
      fitY: 0,
      offsetY: 0,
      ink: "#111",
      page: "#fff",
      muted: "#666",
      amber: "#82551a",
      green: "#216242",
      font: "IBM Plex Mono, monospace",
      layout(w, h) {
        view.w = w;
        view.h = h;
        view.cx = w / 2;
        view.cy = h / 2 + view.offsetY * h;
        // Half-extents of the scene in world units: fitX across, fitY down.
        view.unit = Math.min((0.5 * w) / (view.fitX || view.fit), (0.5 * h) / (view.fitY || view.fit / 1.08));
      },
      // World → screen. z grows toward the viewer; s is the perspective scale.
      project(p) {
        const cyw = Math.cos(view.yaw),
          syw = Math.sin(view.yaw),
          cp = Math.cos(view.pitch),
          sp = Math.sin(view.pitch);
        const x1 = p[0] * cyw + p[2] * syw;
        const z1 = -p[0] * syw + p[2] * cyw;
        const y1 = p[1] * cp - z1 * sp;
        const z2 = p[1] * sp + z1 * cp;
        const s = view.dist / Math.max(0.5, view.dist - z2);
        return { x: view.cx + x1 * s * view.unit, y: view.cy - y1 * s * view.unit, z: z2, s };
      },
      // Depth cue: 0 at the back of a sphere of radius r, 1 at the front.
      depth(z, r = view.fit) {
        return clamp((z + r) / (2 * r));
      },
      clear() {
        ctx.clearRect(0, 0, view.w, view.h);
      },
      style(color, alpha = 1, width = 1, dash = null) {
        ctx.strokeStyle = color;
        ctx.globalAlpha = alpha;
        ctx.lineWidth = width;
        ctx.setLineDash(dash || []);
      },
      segment(a, b, color, alpha = 1, width = 1, dash = null) {
        if (alpha <= 0.004) return;
        const p = view.project(a),
          q = view.project(b);
        view.style(color, alpha, width, dash);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(q.x, q.y);
        ctx.stroke();
      },
      // A polyline split into front (solid) and back (dashed, fainter) halves
      // around the depth `split`.
      polyline(points, { color = view.ink, alpha = 0.7, back = 0.22, width = 1, backWidth = 0.7, split = 0, dash = [1.2, 3.4], skip } = {}) {
        const p = points.map(view.project);
        for (const front of [false, true]) {
          ctx.beginPath();
          let any = false;
          for (let i = 1; i < p.length; i++) {
            if (skip && skip(i)) continue;
            const f = p[i - 1].z + p[i].z >= 2 * split;
            if (f !== front) continue;
            ctx.moveTo(p[i - 1].x, p[i - 1].y);
            ctx.lineTo(p[i].x, p[i].y);
            any = true;
          }
          if (!any) continue;
          view.style(color, front ? alpha : back, front ? width : backWidth, front ? null : dash);
          ctx.stroke();
        }
      },
      box(corners, opts = {}) {
        const { color = view.ink, alpha = 0.7, back = 0.2, width = 1, split = 0 } = opts;
        const p = corners.map(view.project);
        for (const front of [false, true]) {
          ctx.beginPath();
          for (const [a, b] of CUBE_EDGES) {
            if (p[a].z + p[b].z >= 2 * split !== front) continue;
            ctx.moveTo(p[a].x, p[a].y);
            ctx.lineTo(p[b].x, p[b].y);
          }
          view.style(color, front ? alpha : back, front ? width : 0.7, front ? null : [1.2, 3.4]);
          ctx.stroke();
        }
      },
      dot(x, y, size, color, alpha) {
        if (alpha <= 0.004) return;
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        ctx.fillRect(x - size / 2, y - size / 2, size, size);
      },
      square(x, y, size, color, alpha = 1, width = 1, fill = view.page) {
        ctx.setLineDash([]);
        ctx.globalAlpha = alpha;
        if (fill) {
          ctx.fillStyle = fill;
          ctx.fillRect(x - size / 2, y - size / 2, size, size);
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.strokeRect(x - size / 2, y - size / 2, size, size);
      },
      label(text, x, y, { color = view.ink, alpha = 0.92, align = "center", size = 10.5, box = true } = {}) {
        ctx.setLineDash([]);
        ctx.font = `500 ${size}px ${view.font}`;
        ctx.textBaseline = "middle";
        ctx.textAlign = align;
        const w = ctx.measureText(text).width;
        let left = align === "center" ? x - w / 2 : align === "right" ? x - w : x;
        // Keep labels inside the figure.
        const shift = clamp(left, 6, Math.max(6, view.w - w - 6)) - left;
        left += shift;
        x += shift;
        y = clamp(y, size, view.h - size);
        if (box) {
          ctx.globalAlpha = 0.9;
          ctx.fillStyle = view.page;
          ctx.fillRect(left - 4, y - size * 0.68, w + 8, size * 1.36);
        }
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        ctx.fillText(text, x, y + 0.5);
      },
      arrow(from, to, color, alpha = 0.9, width = 1.2, head = 7) {
        const p = view.project(from),
          q = view.project(to);
        view.style(color, alpha, width);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(q.x, q.y);
        ctx.stroke();
        const a = Math.atan2(q.y - p.y, q.x - p.x);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(q.x, q.y);
        ctx.lineTo(q.x - head * Math.cos(a - 0.38), q.y - head * Math.sin(a - 0.38));
        ctx.lineTo(q.x - head * Math.cos(a + 0.38), q.y - head * Math.sin(a + 0.38));
        ctx.closePath();
        ctx.fill();
        return q;
      },
      // Tick marks around a horizontal circle, like a dial.
      dial(r, y, count, { color = view.ink, alpha = 0.5, inner = 1.02, outer = 1.06, major = 6, majorOuter = 1.11 } = {}) {
        view.style(color, alpha, 0.8);
        ctx.beginPath();
        for (let i = 0; i < count; i++) {
          const a = (i / count) * TAU;
          const c = Math.cos(a),
            s = Math.sin(a);
          const o = i % major === 0 ? majorOuter : outer;
          const p = view.project([c * r * inner, y, s * r * inner]);
          const q = view.project([c * r * o, y, s * r * o]);
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(q.x, q.y);
        }
        ctx.stroke();
      },
    };
    return view;
  }

  /* =====================================================================
     Scenes. Each returns { camera(t), draw(view, t), readout(t) }.
     ===================================================================== */

  /* Identity — a module lattice. ML-DSA's security rests on lattice problems:
     recovering s from t = As + e is the hard part. */
  SCENES.lattice = () => {
    const b1 = [0.42, 0.05, 0.04],
      b2 = [0.09, 0.4, 0.07],
      b3 = [0.03, 0.08, 0.43];
    const EX = 2.05,
      EY = 1.05,
      EZ = 1.2;
    const points = [];
    for (let i = -7; i <= 7; i++)
      for (let j = -5; j <= 5; j++)
        for (let k = -5; k <= 5; k++) {
          const p = add(add(scale(b1, i), scale(b2, j)), scale(b3, k));
          if (Math.abs(p[0]) <= EX && Math.abs(p[1]) <= EY && Math.abs(p[2]) <= EZ) points.push(p);
        }
    const target = add(add(scale(b1, 2), scale(b2, 1)), scale(b3, 1));
    const rand = random(44);
    const cloud = Array.from({ length: 54 }, () => [gaussian(rand) * 0.09, gaussian(rand) * 0.09, gaussian(rand) * 0.09]);
    const corners = [];
    for (let i = 0; i < 8; i++) corners.push([i & 1 ? EX : -EX, i & 2 ? EY : -EY, i & 4 ? EZ : -EZ]);
    let sweep = 0;
    return {
      fit: 1.6,
      fitX: 3.05,
      fitY: 1.95,
      dist: 13,
      camera: (t) => ({ yaw: 0.42 * Math.sin(0.21 * t) - 0.1, pitch: 0.36 + 0.06 * Math.sin(0.33 * t) }),
      draw(v, t) {
        sweep = Math.sin(0.5 * t) * EX;
        v.box(corners, { alpha: 0.7, back: 0.2 });
        // A slice sweeping across the lattice; points near it light up.
        v.polyline(
          [
            [sweep, -EY, -EZ],
            [sweep, EY, -EZ],
            [sweep, EY, EZ],
            [sweep, -EY, EZ],
            [sweep, -EY, -EZ],
          ],
          { alpha: 0.5, back: 0.5, width: 0.9, dash: [3, 4] },
        );
        for (const p of points) {
          const q = v.project(p);
          const near = Math.max(0, 1 - Math.abs(p[0] - sweep) * 3.2);
          const d = v.depth(q.z, 1.6);
          v.dot(q.x, q.y, (1.9 + 1.8 * near) * q.s, v.ink, 0.3 + 0.45 * d + 0.3 * near);
        }
        const o = [0, 0, 0];
        [
          [b1, "b₁", 2.6],
          [b2, "b₂", 2.2],
          [b3, "b₃", 2.4],
        ].forEach(([b, name, k]) => {
          const q = v.arrow(o, scale(b, k), v.ink, 0.9, 1.3);
          v.label(name, q.x + 11, q.y - 9, { size: 11 });
        });
        const oq = v.project(o);
        v.square(oq.x, oq.y, 5, v.ink, 1, 1, v.ink);
        // Target t = As + e: a lattice point plus a moving error vector.
        const e = [0.19 * Math.cos(0.9 * t), 0.14 * Math.sin(1.3 * t), 0.16 * Math.sin(0.7 * t + 1)];
        const tp = add(target, e);
        for (const c of cloud) {
          const q = v.project(add(tp, scale(c, 1 + 0.25 * Math.sin(2 * t + c[0] * 30))));
          v.dot(q.x, q.y, 1.4, v.amber, 0.6);
        }
        const pulse = 0.55 + 0.45 * Math.sin(3 * t);
        v.segment(target, tp, v.amber, 0.5 + 0.45 * pulse, 1.4, [3, 3]);
        const qt = v.project(tp),
          ql = v.project(target);
        v.square(ql.x, ql.y, 7, v.ink, 1, 1.2);
        v.square(qt.x, qt.y, 6, v.amber, 1, 1.4);
        v.label("t = As + e", qt.x + 14, qt.y - 15, { align: "left", color: v.amber });
        v.label("As", ql.x - 12, ql.y + 14, { align: "right", size: 10 });
      },
      readout: () => `q 8380417 · k×ℓ 4×4 · slice x ${sweep >= 0 ? "+" : "−"}${Math.abs(sweep).toFixed(2)}`,
    };
  };

  /* Wallet — a gimbal of signatures: ECDSA secp256k1 (native EVM authorization),
     ML-DSA-44 (post-quantum attestation) and the registry binding that ties them. */
  SCENES.gyro = () => {
    const rings = [
      { r: 1.32, label: "ECDSA", orient: (t) => [0.22, 0.75 * Math.sin(0.23 * t)], speed: 0.9, accent: false },
      { r: 1.04, label: "ML-DSA-44", orient: (t) => [-0.5 + 0.42 * Math.sin(0.31 * t), 0.95 + 0.5 * Math.sin(0.19 * t)], speed: -1.15, accent: true },
      { r: 0.76, label: "BINDING", orient: (t) => [0.75 + 0.38 * Math.sin(0.27 * t), -0.95 + 0.45 * Math.sin(0.23 * t + 1)], speed: 1.5, accent: false },
    ];
    const base = circleXY(1, 120);
    const core = fibonacciSphere(90, 0.24);
    const place = (p, [ax, ay]) => rotY(rotX(p, ax), ay);
    return {
      fit: 1.6,
      fitX: 2.2,
      fitY: 1.74,
      dist: 11,
      offsetY: -0.02,
      camera: (t) => ({ yaw: 0.25 * Math.sin(0.17 * t), pitch: 0.24 }),
      draw(v, t) {
        // Base plate and spin axis
        v.polyline(circleXZ(0.95, -1.4, 120), { alpha: 0.55, back: 0.25, width: 0.9, dash: [2, 4] });
        v.dial(0.95, -1.4, 72, { alpha: 0.45 });
        v.segment([0, -1.4, 0], [0, 1.55, 0], v.ink, 0.35, 0.8, [2, 4]);
        for (const p of core) {
          const q = v.project(rotY(p, -0.8 * t));
          v.dot(q.x, q.y, 1.6 * q.s, v.ink, 0.25 + 0.6 * v.depth(q.z, 0.3));
        }
        v.box(cubeCorners(0.13).map((p) => rotY(rotX(p, 0.6 * t), 0.9 * t)), { alpha: 0.9, back: 0.4 });
        rings.forEach((ring, i) => {
          const o = ring.orient(t);
          const color = ring.accent ? v.green : v.ink;
          const pts = base.map((p) => place(scale(p, ring.r), o));
          v.polyline(pts, { color, alpha: ring.accent ? 0.95 : 0.78, back: 0.24, width: ring.accent ? 1.5 : 1.1 });
          // Ticks every 10°
          v.style(color, 0.5, 0.8);
          v.ctx.beginPath();
          for (let k = 0; k < 36; k++) {
            const a = (k / 36) * TAU;
            const len = k % 3 === 0 ? 0.08 : 0.04;
            const p = v.project(place([Math.cos(a) * ring.r, Math.sin(a) * ring.r, 0], o));
            const q = v.project(place([Math.cos(a) * (ring.r + len), Math.sin(a) * (ring.r + len), 0], o));
            if (p.z < -0.2) continue;
            v.ctx.moveTo(p.x, p.y);
            v.ctx.lineTo(q.x, q.y);
          }
          v.ctx.stroke();
          // Bead with a fading trail
          const phase = ring.speed * t + i * 2.1;
          for (let k = 14; k >= 0; k--) {
            const a = phase - k * 0.045 * Math.sign(ring.speed);
            const q = v.project(place([Math.cos(a) * ring.r, Math.sin(a) * ring.r, 0], o));
            v.dot(q.x, q.y, k ? 2.2 : 5, color, k ? 0.5 * (1 - k / 15) : 1);
          }
          const bead = v.project(place([Math.cos(phase) * ring.r, Math.sin(phase) * ring.r, 0], o));
          v.square(bead.x, bead.y, 8, color, 1, 1.3);
          v.label(ring.label, bead.x + 14, bead.y - 12, { align: "left", color, alpha: 0.6 + 0.4 * v.depth(bead.z, 1.4) });
        });
      },
      readout: (t) => `ECDSA 65 B · ML-DSA-44 2,420 B · ${String(Math.round(((0.3 * t * 180) / Math.PI) % 360)).padStart(3, "0")}°`,
    };
  };

  /* Vault — nested custody layers; an authorization pulse travels inward. */
  const VAULT_LAYERS = ["Identity commitment", "ML-DSA-44 signature", "On-chain verification", "Vault custody", "Destination"];
  SCENES.shells = () => {
    const core = fibonacciSphere(160, 0.2);
    const PERIOD = 6.5;
    const layerAt = (t) => Math.min(4, Math.floor(((t % PERIOD) / PERIOD) * 5.6));
    return {
      fit: 1.9,
      fitX: 2.6,
      fitY: 1.95,
      dist: 12,
      camera: () => ({ yaw: 0.7, pitch: 0.42 }),
      draw(v, t) {
        const active = layerAt(t);
        const local = (((t % PERIOD) / PERIOD) * 5.6) % 1;
        for (let i = 4; i >= 0; i--) {
          const half = 0.3 + i * 0.2;
          const turn = 0.2 * t * (1 - i * 0.11) + i * 0.16;
          const corners = cubeCorners(half).map((p) => rotY(rotX(p, 0.06 * Math.sin(0.4 * t + i)), turn));
          const on = 4 - i === active;
          v.box(corners, { color: on ? v.green : v.ink, alpha: on ? 0.95 : 0.42, back: on ? 0.4 : 0.13, width: on ? 1.5 : 1 });
          if (i === 4) {
            // Corner brackets on the outer shell
            const q = corners.map(v.project);
            v.style(v.ink, 0.85, 1.4);
            v.ctx.beginPath();
            for (const [a, b] of CUBE_EDGES) {
              for (const [from, to] of [
                [q[a], q[b]],
                [q[b], q[a]],
              ]) {
                v.ctx.moveTo(from.x, from.y);
                v.ctx.lineTo(lerp(from.x, to.x, 0.14), lerp(from.y, to.y, 0.14));
              }
            }
            v.ctx.stroke();
          }
          if (on) {
            const top = v.project(rotY([half, half, half], turn));
            v.label(`0${5 - i} ${VAULT_LAYERS[4 - i].toUpperCase()}`, top.x + 14, top.y - 10, { align: "left", color: v.green, alpha: 0.4 + 0.6 * ease(Math.min(1, local * 3)) });
          }
        }
        const glow = active === 4 ? 0.6 + 0.4 * Math.sin(local * Math.PI) : 0;
        for (const p of core) {
          const q = v.project(rotY(scale(p, 1 + 0.08 * Math.sin(2 * t)), 0.5 * t));
          v.dot(q.x, q.y, 1.7 * q.s, glow ? v.green : v.ink, 0.25 + 0.55 * v.depth(q.z, 0.25) + 0.2 * glow);
        }
      },
      readout: (t) => {
        const i = layerAt(t);
        return `Layer 0${i + 1} · ${VAULT_LAYERS[i]}`;
      },
    };
  };

  /* Scanner — an exposure radar. Samples ping as the sweep passes. */
  SCENES.radar = () => {
    const rand = random(1312);
    const samples = Array.from({ length: 38 }, () => {
      const r = 0.22 + 0.74 * Math.sqrt(rand());
      const a = rand() * TAU;
      return { x: Math.cos(a) * r, z: Math.sin(a) * r, a, h: 0.12 + 0.55 * rand() ** 1.6, exposed: rand() < 0.42 };
    });
    const rings = [0.25, 0.5, 0.75, 1].map((r) => circleXZ(r, 0, 120));
    let sweepAngle = 0,
      signals = 0;
    return {
      fit: 1.32,
      fitX: 1.32,
      fitY: 1.04,
      dist: 9,
      offsetY: 0.07,
      camera: (t) => ({ yaw: 0.12 * Math.sin(0.11 * t), pitch: 0.82 }),
      draw(v, t) {
        sweepAngle = (0.95 * t) % TAU;
        rings.forEach((ring, i) => v.polyline(ring, { alpha: i === 3 ? 0.85 : 0.36, back: i === 3 ? 0.85 : 0.36, width: i === 3 ? 1.1 : 0.8, dash: null }));
        v.dial(1, 0, 72, { alpha: 0.55, inner: 1, outer: 1.035, majorOuter: 1.07 });
        for (let k = 0; k < 12; k++) {
          const a = (k / 12) * TAU;
          v.segment([0, 0, 0], [Math.cos(a), 0, Math.sin(a)], v.ink, 0.2, 0.7, [2, 4]);
        }
        ["000", "090", "180", "270"].forEach((name, k) => {
          const a = (k / 4) * TAU;
          const q = v.project([Math.cos(a) * 1.17, 0, Math.sin(a) * 1.17]);
          v.label(name, q.x, q.y, { size: 9.5, alpha: 0.75 });
        });
        // Sweep with a phosphor trail
        for (let k = 30; k >= 0; k--) {
          const a = sweepAngle - k * 0.026;
          v.segment([0, 0, 0], [Math.cos(a), 0, Math.sin(a)], v.ink, k ? 0.36 * (1 - k / 31) ** 1.6 : 0.95, k ? 1 : 1.4);
        }
        signals = 0;
        for (const s of samples) {
          const behind = (((sweepAngle - s.a) % TAU) + TAU) % TAU;
          const ping = Math.exp(-2.1 * behind);
          if (ping > 0.35) signals++;
          const color = s.exposed ? v.amber : v.ink;
          const base = v.project([s.x, 0, s.z]);
          const top = v.project([s.x, s.h * (0.55 + 0.45 * ping), s.z]);
          v.style(color, 0.25 + 0.65 * ping, 1);
          v.ctx.beginPath();
          v.ctx.moveTo(base.x, base.y);
          v.ctx.lineTo(top.x, top.y);
          v.ctx.stroke();
          v.dot(base.x, base.y, 2, v.ink, 0.5);
          if (ping > 0.08) {
            v.polyline(
              circleXZ(0.03 + 0.13 * (1 - ping), 0, 28).map((p) => [p[0] + s.x, 0, p[2] + s.z]),
              { color, alpha: ping * 0.9, back: ping * 0.9, width: 1, dash: null },
            );
          }
          v.square(top.x, top.y, 3.5 + 3.5 * ping, color, 0.35 + 0.65 * ping, 1.1, ping > 0.5 ? color : v.page);
        }
        const c = v.project([0, 0, 0]);
        v.square(c.x, c.y, 6, v.ink, 1, 1.2, v.ink);
      },
      readout: () => `Sweep ${String(Math.round((sweepAngle * 180) / Math.PI)).padStart(3, "0")}° · ${String(signals).padStart(2, "0")} signals`,
    };
  };

  /* Verify — the identity commitment. SHA-256 reads the 19-byte prefix and the
     1,312-byte public key as 21 blocks of 64 bytes (the last one padded) and
     folds each block into its running state. The digest it ends on must equal
     the commitment the registry holds for the wallet. */
  const COMMIT_BLOCKS = 21;
  const COMMIT_BYTES = 19 + 1312;
  SCENES.commitment = () => {
    const PERIOD = 6.4;
    const ABSORB = 0.72; // share of each cycle spent on the blocks
    const LINK = 0.82; // the final state reaches the digest
    const spiral = (f) => {
      const a = f * 1.2 * TAU + 0.5;
      const r = 1.3 - 0.45 * f;
      return [Math.cos(a) * r, -1.08 + 1.85 * f, Math.sin(a) * r];
    };
    const blocks = Array.from({ length: COMMIT_BLOCKS }, (_, i) => spiral(i / (COMMIT_BLOCKS - 1)));
    const STEPS = 200;
    const chain = Array.from({ length: STEPS + 1 }, (_, i) => spiral(i / STEPS));
    const last = blocks[COMMIT_BLOCKS - 1];
    const digest = [0, 1.25, 0];
    const progressOf = (t) => (t % PERIOD) / PERIOD;
    const countOf = (p) => clamp(p / ABSORB) * COMMIT_BLOCKS; // blocks folded in, 0..21
    const pad = (n) => String(n).padStart(2, "0");
    return {
      fit: 1.65,
      fitX: 1.9,
      fitY: 1.78,
      dist: 11,
      offsetY: -0.05,
      camera: (t) => ({ yaw: 0.2 * t, pitch: 0.24 }),
      draw(v, t) {
        const p = progressOf(t);
        const count = countOf(p);
        const active = count < COMMIT_BLOCKS ? Math.floor(count) : -1;
        const reach = clamp((count - 1) / (COMMIT_BLOCKS - 1)); // the running state's place on the spiral
        const link = clamp((p - ABSORB) / (LINK - ABSORB));
        const match = p >= LINK;
        v.segment([0, -1.35, 0], [0, 1.5, 0], v.ink, 0.25, 0.8, [2, 4]);
        v.polyline(circleXZ(1.3, -1.08, 96), { alpha: 0.3, back: 0.14, width: 0.8, dash: [2, 4] });
        // The chain of states, and the part already computed
        v.polyline(chain, { alpha: 0.5, back: 0.2, width: 0.9 });
        if (reach > 0) v.polyline(chain.slice(0, Math.max(2, Math.round(reach * STEPS) + 1)), { color: v.green, alpha: 1, back: 0.55, width: 2, backWidth: 1.4, dash: null });
        v.segment(last, digest, v.ink, 0.35, 0.9, [2, 3]);
        if (link > 0) v.segment(last, [lerp(last[0], digest[0], link), lerp(last[1], digest[1], link), lerp(last[2], digest[2], link)], v.green, 1, 2);
        // Blocks: folded in (filled), being read (outlined), still to come
        blocks.forEach((b, i) => {
          const q = v.project(b);
          const size = 7 * q.s;
          if (i === active) {
            v.style(v.amber, 0.95, 1, [2, 2]);
            v.ctx.strokeRect(q.x - size, q.y - size, size * 2, size * 2);
            v.square(q.x, q.y, size, v.amber, 1, 1.5, v.page);
          } else if (i < count) v.square(q.x, q.y, size, v.green, 1, 1.2, v.green);
          else v.square(q.x, q.y, size, v.ink, 0.35 + 0.6 * v.depth(q.z, 1.4), 1, v.page);
        });
        // The digest, inside the outline of the commitment the registry holds
        const dq = v.project(digest);
        v.style(match ? v.green : v.ink, 0.9, 1, [2, 2]);
        v.ctx.strokeRect(dq.x - 12 * dq.s, dq.y - 12 * dq.s, 24 * dq.s, 24 * dq.s);
        v.square(dq.x, dq.y, 11 * dq.s, match ? v.green : v.ink, 1, 1.5, match ? v.green : v.page);
        if (match) {
          const k = (p - LINK) / (1 - LINK);
          v.polyline(circleXZ(0.1 + 0.45 * k, digest[1], 48), { color: v.green, alpha: 1 - k, back: 1 - k, width: 1.2, dash: null });
        }
        v.label(match ? "COMMITMENT · MATCH" : "COMMITMENT", dq.x, dq.y - 26, { color: match ? v.green : v.ink });
        if (active >= 0) {
          const aq = v.project(blocks[active]);
          v.label(`BLOCK ${pad(active + 1)}`, aq.x, aq.y + 18, { size: 10, color: v.amber });
        }
      },
      readout: (t) => {
        const p = progressOf(t);
        const count = countOf(p);
        if (count < COMMIT_BLOCKS) {
          const k = Math.floor(count) + 1;
          return `Block ${pad(k)} of ${COMMIT_BLOCKS} · ${Math.min(COMMIT_BYTES, 64 * k).toLocaleString("en-US")} / 1,331 B`;
        }
        return p >= LINK ? "Digest matches commitment · SHA-256" : "Final state → digest · SHA-256";
      },
    };
  };

  /* Monitor — an interference field from three moving sources. */
  SCENES.field = () => {
    const NX = 64,
      NZ = 34,
      SX = 2.6,
      SZ = 1.45;
    const grid = new Float32Array(NX * NZ);
    const sources = [
      { name: "Q1", at: (t) => [-1.2 + 0.25 * Math.sin(0.3 * t), -0.35 + 0.2 * Math.cos(0.23 * t)], phase: 0 },
      { name: "Q2", at: (t) => [0.95 + 0.2 * Math.cos(0.27 * t), 0.45 + 0.18 * Math.sin(0.31 * t)], phase: 2.1 },
      { name: "Q3", at: (t) => [0.15 + 0.3 * Math.sin(0.19 * t + 1), -0.75 + 0.12 * Math.sin(0.4 * t)], phase: 4.2 },
    ];
    let shift = 0;
    const height = (x, z, t, pos) => {
      let y = 0;
      for (let k = 0; k < 3; k++) {
        const dx = x - pos[k][0],
          dz = z - pos[k][1];
        const r = Math.sqrt(dx * dx + dz * dz);
        y += Math.sin(9 * r - 2.4 * t + sources[k].phase) / (1 + 1.6 * r);
      }
      return 0.16 * y;
    };
    return {
      fit: 2.3,
      dist: 9,
      offsetY: 0.04,
      camera: (t) => ({ yaw: -0.42 + 0.08 * Math.sin(0.09 * t), pitch: 0.56 }),
      draw(v, t) {
        const pos = sources.map((s) => s.at(t));
        shift = ((sources[1].phase - sources[0].phase) * 180) / Math.PI;
        for (let j = 0; j < NZ; j++)
          for (let i = 0; i < NX; i++) grid[j * NX + i] = height(-SX + (2 * SX * i) / (NX - 1), -SZ + (2 * SZ * j) / (NZ - 1), t, pos);
        const pt = (i, j) => [-SX + (2 * SX * i) / (NX - 1), grid[j * NX + i], -SZ + (2 * SZ * j) / (NZ - 1)];
        // Rows (along x)
        for (let j = 0; j < NZ; j++) {
          const pts = [];
          for (let i = 0; i < NX; i++) pts.push(v.project(pt(i, j)));
          const d = j / (NZ - 1);
          v.style(v.ink, 0.16 + 0.5 * d, 0.85);
          v.ctx.beginPath();
          pts.forEach((p, i) => (i ? v.ctx.lineTo(p.x, p.y) : v.ctx.moveTo(p.x, p.y)));
          v.ctx.stroke();
        }
        // Columns (along z), every other one
        v.style(v.ink, 0.18, 0.7);
        v.ctx.beginPath();
        for (let i = 0; i < NX; i += 2) {
          for (let j = 0; j < NZ; j++) {
            const p = v.project(pt(i, j));
            j ? v.ctx.lineTo(p.x, p.y) : v.ctx.moveTo(p.x, p.y);
          }
        }
        v.ctx.stroke();
        // Crests
        for (let j = 0; j < NZ; j++)
          for (let i = 0; i < NX; i++) {
            const y = grid[j * NX + i];
            if (y < 0.075) continue;
            const p = v.project(pt(i, j));
            v.dot(p.x, p.y, 1.6 + 12 * (y - 0.075), v.amber, clamp(0.35 + 5 * (y - 0.075)));
          }
        // Sources
        sources.forEach((s, k) => {
          const [x, z] = pos[k];
          const base = v.project([x, 0, z]);
          const top = v.project([x, 0.85, z]);
          v.style(v.ink, 0.7, 1, [2, 3]);
          v.ctx.beginPath();
          v.ctx.moveTo(base.x, base.y);
          v.ctx.lineTo(top.x, top.y);
          v.ctx.stroke();
          v.square(top.x, top.y, 7, v.ink, 1, 1.2);
          v.label(s.name, top.x, top.y - 15, { size: 10 });
        });
      },
      readout: (t) => `t ${t.toFixed(1)} s · 3 sources · Δφ ${Math.round(shift)}°`,
    };
  };

  /* Monitor — a Bloch sphere: one qubit's state precessing. */
  SCENES.bloch = () => {
    const trail = [];
    let theta = 0,
      phi = 0;
    const state = (t) => {
      const th = 1.05 + 0.62 * Math.sin(0.45 * t);
      const ph = 1.25 * t;
      return { th, ph, p: [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)] };
    };
    return {
      fit: 1.6,
      dist: 8,
      camera: (t) => ({ yaw: 0.55 + 0.05 * Math.sin(0.2 * t), pitch: 0.3 }),
      draw(v, t) {
        const s = state(t);
        theta = s.th;
        phi = s.ph;
        // Sphere wireframe
        v.polyline(circleXZ(1, 0, 120), { alpha: 0.75, back: 0.25 });
        [-0.5, 0.5].forEach((y) => v.polyline(circleXZ(Math.sqrt(1 - y * y), y, 96), { alpha: 0.3, back: 0.12, width: 0.8 }));
        [0, Math.PI / 2].forEach((a) => v.polyline(circleXY(1, 120).map((p) => rotY(p, a)), { alpha: 0.4, back: 0.14, width: 0.9 }));
        const outline = v.project([0, 0, 0]);
        v.style(v.ink, 0.85, 1);
        v.ctx.beginPath();
        v.ctx.arc(outline.x, outline.y, v.unit * outline.s * 1.0, 0, TAU);
        v.ctx.stroke();
        // Axes
        [
          [[0, 1.2, 0], "|0⟩"],
          [[0, -1.2, 0], "|1⟩"],
          [[1.2, 0, 0], "|+⟩"],
          [[0, 0, 1.2], "|+i⟩"],
        ].forEach(([p, name]) => {
          v.segment([0, 0, 0], p, v.ink, 0.4, 0.8, [2, 4]);
          const q = v.project(scale(p, 1.12));
          v.label(name, q.x, q.y, { size: 11 });
        });
        // Trail
        trail.push(s.p);
        if (trail.length > 110) trail.shift();
        trail.forEach((p, i) => {
          const q = v.project(p);
          v.dot(q.x, q.y, 2.2, v.amber, (i / trail.length) * 0.85);
        });
        // Projection onto the equator
        const foot = [s.p[0], 0, s.p[2]];
        v.segment(s.p, foot, v.ink, 0.5, 0.9, [2, 3]);
        v.segment([0, 0, 0], foot, v.ink, 0.35, 0.9, [2, 3]);
        const tip = v.arrow([0, 0, 0], s.p, v.amber, 1, 1.8, 9);
        v.label("ψ", tip.x + 14, tip.y - 10, { color: v.amber, size: 12 });
        const c = v.project([0, 0, 0]);
        v.square(c.x, c.y, 5, v.ink, 1, 1, v.ink);
      },
      readout: () => {
        const p1 = Math.sin(theta / 2) ** 2;
        return `θ ${Math.round((theta * 180) / Math.PI)}° · φ ${Math.round(((phi * 180) / Math.PI) % 360)}° · P(|1⟩) ${p1.toFixed(2)}`;
      },
    };
  };

  /* 404 — a point sphere with a breach: one cap drifts away and returns. */
  SCENES.scatter = () => {
    const rand = random(404);
    const points = fibonacciSphere(820, 1).map((p) => ({ p, phase: rand(), speed: 0.6 + 0.8 * rand(), jitter: [rand() - 0.5, rand() - 0.5, rand() - 0.5] }));
    let lost = 0;
    return {
      fit: 1.6,
      dist: 8,
      camera: (t) => ({ yaw: 0.25 * t, pitch: 0.32 + 0.05 * Math.sin(0.3 * t) }),
      draw(v, t) {
        const breach = rotY([0.62, 0.55, 0.56], 0.15 * Math.sin(0.2 * t));
        const len = Math.hypot(...breach);
        const dir = scale(breach, 1 / len);
        const inCap = (p) => p[0] * dir[0] + p[1] * dir[1] + p[2] * dir[2] > 0.62;
        // Broken wireframe
        [-0.5, 0, 0.5].forEach((y) => {
          const ring = circleXZ(Math.sqrt(1 - y * y), y, 96);
          v.polyline(ring, { alpha: 0.42, back: 0.14, width: 0.9, skip: (i) => inCap(ring[i]) || inCap(ring[i - 1]) });
        });
        [0, Math.PI / 3, (2 * Math.PI) / 3].forEach((a) => {
          const ring = circleXY(1, 96).map((p) => rotY(p, a));
          v.polyline(ring, { alpha: 0.32, back: 0.12, width: 0.8, skip: (i) => inCap(ring[i]) || inCap(ring[i - 1]) });
        });
        lost = 0;
        for (const pt of points) {
          let p = pt.p;
          let alpha = 1,
            color = v.ink;
          if (inCap(p)) {
            const cycle = (t * 0.18 * pt.speed + pt.phase) % 1;
            const out = ease(cycle);
            p = add(scale(p, 1 + 1.4 * out), scale(pt.jitter, 0.9 * out));
            alpha = 1 - cycle;
            color = v.amber;
            if (cycle > 0.12) lost++;
          }
          const q = v.project(p);
          v.dot(q.x, q.y, 1.8 * q.s, color, alpha * (0.2 + 0.7 * v.depth(q.z, 1.2)));
        }
        const tip = v.project(scale(dir, 1.75));
        v.segment(scale(dir, 1.02), scale(dir, 1.7), v.amber, 0.8, 1, [3, 3]);
        v.label("PACKET LOSS", tip.x, tip.y - 12, { color: v.amber, size: 10 });
        const c = v.project([0, 0, 0]);
        v.square(c.x, c.y, 6, v.ink, 1, 1.2);
      },
      readout: () => `Route unresolved · ${String(lost).padStart(3, "0")} / ${points.length} points lost`,
    };
  };


  /* Scanner — quantum exposure of one account. data.state is
     "exposed" (public key visible or recoverable), "hidden" (only a hash of
     the key is public) or "contract" (no key pair at all). */
  SCENES.exposure = (data = {}) => {
    const state = ["exposed", "hidden", "contract"].includes(data.state) ? data.state : "exposed";
    const R = 1.1;
    const cap = scale([0.55, 0.62, 0.56], 1 / Math.hypot(0.55, 0.62, 0.56));
    const latitudes = [-0.66, -0.33, 0, 0.33, 0.66].map((y) => circleXZ(R * Math.sqrt(1 - y * y), R * y, 96));
    const meridians = [0, 1, 2, 3, 4, 5].map((k) => circleXY(R, 96).map((p) => rotY(p, (k * Math.PI) / 6)));
    const CAP = 0.58; // cosine of the opening's half-angle
    const inCap = (p) => state === "exposed" && (p[0] * cap[0] + p[1] * cap[1] + p[2] * cap[2]) / R > CAP;
    // Rim of the opening: a circle on the sphere around the cap direction.
    const u = scale([cap[2], 0, -cap[0]], 1 / Math.hypot(cap[2], cap[0]));
    const w = [cap[1] * u[2] - cap[2] * u[1], cap[2] * u[0] - cap[0] * u[2], cap[0] * u[1] - cap[1] * u[0]];
    const rimR = R * Math.sqrt(1 - CAP * CAP);
    const rim = Array.from({ length: 73 }, (_, i) => {
      const a = (i / 72) * TAU;
      return add(scale(cap, R * CAP), add(scale(u, rimR * Math.cos(a)), scale(w, rimR * Math.sin(a))));
    });
    return {
      fit: 1.8,
      fitX: 2.15,
      fitY: 1.66,
      dist: 11,
      camera: (t) => ({ yaw: 0.3 * t + 0.4, pitch: 0.3 }),
      draw(v, t) {
        const pulse = 0.5 + 0.5 * Math.sin(2.4 * t);
        if (state === "contract") {
          // Bytecode slabs and incoming calls: control lives in code, not a key.
          for (let k = 0; k < 3; k++) {
            const y = -0.5 + k * 0.5;
            const half = [0.95 - k * 0.12, 0.11, 0.62 - k * 0.06];
            const corners = [];
            for (let i = 0; i < 8; i++) corners.push([i & 1 ? half[0] : -half[0], y + (i & 2 ? half[1] : -half[1]), i & 4 ? half[2] : -half[2]]);
            v.box(corners, { alpha: 0.85, back: 0.25, width: 1.1 });
            for (let i = 0; i < 9; i++) {
              const x = -half[0] + ((i + 0.5) / 9) * 2 * half[0];
              v.segment([x, y + half[1], -half[2] * 0.6], [x, y + half[1], half[2] * 0.6 * (0.4 + 0.6 * ((i * 7 + k * 3) % 5) / 4)], v.ink, 0.28, 0.8);
            }
          }
          for (let i = 0; i < 3; i++) {
            const a = (i / 3) * TAU + 0.6 * t;
            const from = [Math.cos(a) * 1.85, 0.75 - i * 0.5, Math.sin(a) * 1.85];
            const to = [Math.cos(a) * 1.05, 0.5 - i * 0.5, Math.sin(a) * 0.72];
            v.arrow(from, to, v.green, 0.5 + 0.5 * pulse, 1.2, 6);
            const q = v.project(from);
            v.label("CALL", q.x, q.y - 10, { size: 9.5, color: v.green });
          }
          const top = v.project([0, 1.25, 0]);
          v.label("BYTECODE · NO KEY PAIR", top.x, top.y, { size: 10 });
          return;
        }
        const hidden = state === "hidden";
        const shell = hidden ? v.green : v.ink;
        latitudes.forEach((ring) => v.polyline(ring, { color: shell, alpha: hidden ? 0.75 : 0.5, back: 0.16, width: 0.9, skip: (i) => inCap(ring[i]) || inCap(ring[i - 1]) }));
        meridians.forEach((ring) => v.polyline(ring, { color: shell, alpha: hidden ? 0.6 : 0.4, back: 0.13, width: 0.85, skip: (i) => inCap(ring[i]) || inCap(ring[i - 1]) }));
        // The key at the centre
        const key = cubeCorners(0.2).map((p) => rotY(rotX(p, 0.7 * t), 0.9 * t));
        v.box(key, { color: hidden ? v.ink : v.amber, alpha: 1, back: 0.45, width: 1.4 });
        const c = v.project([0, 0, 0]);
        v.label("PK", c.x, c.y, { size: 10, color: hidden ? v.ink : v.amber });
        if (hidden) {
          const top = v.project([0, R * 1.22, 0]);
          v.label("KECCAK-256", top.x, top.y, { color: v.green });
          const low = v.project([0, -R * 1.25, 0]);
          v.label("ADDRESS = HASH(PK)", low.x, low.y, { size: 9.5 });
          return;
        }
        // Signatures around the account, each pointing back at the key.
        for (let i = 0; i < 7; i++) {
          const a = (i / 7) * TAU + 0.45 * t;
          const p = [Math.cos(a) * 1.75, 0.38 * Math.sin(2 * a + t), Math.sin(a) * 1.75];
          const q = v.project(p);
          const glow = 0.35 + 0.65 * Math.max(0, Math.sin(2.4 * t - i * 0.9));
          v.segment(p, [0, 0, 0], v.amber, 0.15 + 0.45 * glow, 1, [2, 3]);
          v.square(q.x, q.y, 6, v.amber, 0.6 + 0.4 * glow, 1.2);
          if (i === 0) v.label("σ → PK", q.x + 12, q.y - 10, { align: "left", size: 9.5, color: v.amber });
        }
        v.polyline(rim, { color: v.amber, alpha: 0.95, back: 0.4, width: 1.4 });
        const tip = v.project(scale(cap, 1.75));
        v.segment(scale(cap, R), scale(cap, 1.68), v.amber, 0.85, 1, [3, 3]);
        v.label("PUBLIC KEY VISIBLE", tip.x, tip.y - 10, { color: v.amber, size: 10 });
      },
      readout: () => ({ contract: "No key pair · code-controlled", hidden: "Key hidden behind Keccak-256", exposed: "Public key recoverable" })[state],
    };
  };

  /* Token — a spinning coin with the allocation ring around it. */
  SCENES.token = () => {
    const allocation = ((window.SITE && window.SITE.token && window.SITE.token.allocation) || [])
      .map((a) => ({ label: String(a.label || ""), percent: Number(a.percent) }))
      .filter((a) => a.label && a.percent > 0);
    const total = allocation.reduce((n, a) => n + a.percent, 0) || 1;
    const RIDGES = 56;
    const face = circleXY(1, 96);
    const hex = Array.from({ length: 7 }, (_, i) => {
      const a = (i / 6) * TAU + Math.PI / 2;
      return [Math.cos(a) * 0.56, Math.sin(a) * 0.56, 0];
    });
    const vee = [
      [-0.3, 0.26, 0],
      [0, -0.3, 0],
      [0.3, 0.26, 0],
    ];
    const rand = random(4663);
    const dust = Array.from({ length: 40 }, () => ({ a: rand() * TAU, r: 1.45 + 0.35 * rand(), y: (rand() - 0.5) * 0.5, s: 0.2 + 0.5 * rand() }));
    return {
      fit: 1.8,
      fitX: 2.45,
      fitY: 1.6,
      dist: 11,
      offsetY: 0.02,
      camera: () => ({ yaw: 0, pitch: 0.34 }),
      draw(v, t) {
        const spin = 0.65 * t;
        const tilt = 0.12 * Math.sin(0.4 * t);
        const place = (p, z) => rotZ(rotY([p[0], p[1] + 0.12, p[2] + z], spin), tilt);
        // Allocation ring
        const RING = 1.62;
        if (allocation.length) {
          let start = -Math.PI / 2;
          allocation.forEach((a, i) => {
            const span = (a.percent / total) * TAU;
            const n = Math.max(4, Math.round(span * 24));
            const pts = Array.from({ length: n + 1 }, (_, k) => {
              const ang = start + 0.03 + ((span - 0.06) * k) / n;
              return [Math.cos(ang) * RING, -0.55, Math.sin(ang) * RING];
            });
            const color = [v.ink, v.amber, v.green][i % 3];
            v.polyline(pts, { color, alpha: 0.95, back: 0.45, width: 3, backWidth: 2.4, dash: null });
            const mid = start + span / 2;
            const q = v.project([Math.cos(mid) * (RING + 0.32), -0.55, Math.sin(mid) * (RING + 0.32)]);
            v.label(`${Math.round(a.percent)}% ${a.label.toUpperCase()}`, q.x, q.y, { size: 9.5, color });
            start += span;
          });
        } else {
          v.polyline(circleXZ(RING, -0.55, 120), { alpha: 0.6, back: 0.3, width: 1.2, dash: [4, 4] });
          const q = v.project([0, -0.55, RING + 0.3]);
          v.label(window.SITE && window.SITE.ca ? "CONTRACT PUBLISHED · CHECK IT ON-CHAIN" : "ALLOCATION · TO BE ANNOUNCED", q.x, q.y + 4, { size: 9.5 });
        }
        v.dial(RING, -0.55, 96, { alpha: 0.35, inner: 1.03, outer: 1.05, majorOuter: 1.09, major: 8 });
        for (const d of dust) {
          const a = d.a + d.s * 0.4 * t;
          const q = v.project([Math.cos(a) * d.r, d.y - 0.2, Math.sin(a) * d.r]);
          v.dot(q.x, q.y, 1.6, v.ink, 0.25 + 0.5 * v.depth(q.z, 2));
        }
        // Coin: two faces, ridged edge and the hexagon mark
        const front = face.map((p) => place(p, 0.09));
        const back = face.map((p) => place(p, -0.09));
        v.polyline(back, { alpha: 0.55, back: 0.25, width: 1 });
        v.style(v.ink, 0.5, 0.8);
        v.ctx.beginPath();
        for (let i = 0; i < RIDGES; i++) {
          const a = (i / RIDGES) * TAU;
          const p = v.project(place([Math.cos(a), Math.sin(a), 0], 0.09));
          const q = v.project(place([Math.cos(a), Math.sin(a), 0], -0.09));
          v.ctx.moveTo(p.x, p.y);
          v.ctx.lineTo(q.x, q.y);
        }
        v.ctx.stroke();
        v.polyline(front, { alpha: 0.95, back: 0.35, width: 1.4 });
        v.polyline(face.map((p) => place(scale(p, 0.86), 0.09)), { alpha: 0.5, back: 0.2, width: 0.8 });
        const facing = Math.cos(spin) * Math.cos(tilt);
        const markAlpha = Math.max(0.12, Math.abs(facing));
        v.polyline(hex.map((p) => place(p, facing >= 0 ? 0.09 : -0.09)), { alpha: markAlpha, back: markAlpha * 0.5, width: 1.5, dash: null });
        v.polyline(vee.map((p) => place(p, facing >= 0 ? 0.09 : -0.09)), { color: v.amber, alpha: markAlpha, back: markAlpha * 0.5, width: 1.8, dash: null });
      },
      readout: (t) => `Spin ${String(Math.round(((0.65 * t * 180) / Math.PI) % 360)).padStart(3, "0")}° · ${allocation.length ? `${allocation.length} allocations` : window.SITE && window.SITE.ca ? "contract published" : "allocation TBA"}`,
    };
  };

  /* =====================================================================
     Mounting and the render loop
     ===================================================================== */
  function mount(figure) {
    const factory = SCENES[figure.dataset.scene];
    const stage = figure.querySelector(".scene-stage");
    if (!factory || !stage || figure.dataset.mounted) return;
    figure.dataset.mounted = "true";
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    stage.append(canvas);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const view = createView(ctx);
    const scene = factory({ ...figure.dataset });
    view.fit = scene.fit || 1.5;
    view.fitX = scene.fitX || 0;
    view.fitY = scene.fitY || 0;
    view.dist = scene.dist || 7;
    view.offsetY = scene.offsetY || 0;
    const readout = figure.querySelector("[data-readout]");
    const bar = figure.querySelector(".scene-bar");
    if (bar && window.Site?.motionToggle && !bar.querySelector(".motion-toggle")) bar.append(window.Site.motionToggle());
    let visible = false,
      frame = 0,
      last = 0,
      time = 0,
      lastReadout = 0,
      lite = false,
      lookX = 0,
      lookY = 0,
      targetX = 0,
      targetY = 0;
    const guard = frameGuard(() => {
      lite = true;
      figure.dataset.quality = "lite";
      resize();
    });
    figure.dataset.quality = "hd";

    function colors() {
      const cs = getComputedStyle(figure);
      const read = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
      view.ink = read("--ink", "#111");
      view.page = read("--surface", read("--page", "#fff"));
      view.muted = read("--muted", "#666");
      view.amber = read("--scene-amber", "#82551a");
      view.green = read("--scene-green", "#216242");
      const mono = read("--technical-font", "");
      view.font = `${mono || "ui-monospace"}, monospace`;
    }
    function draw(dt) {
      if (!reducedMotion.matches) time += dt;
      const k = 1 - Math.exp(-5 * Math.max(dt, 0.016));
      lookX += (targetX - lookX) * k;
      lookY += (targetY - lookY) * k;
      const cam = scene.camera ? scene.camera(time) : { yaw: 0, pitch: 0.3 };
      view.yaw = cam.yaw + 0.35 * lookX;
      view.pitch = cam.pitch + 0.16 * lookY;
      view.clear();
      view.ctx.save();
      scene.draw(view, time);
      view.ctx.restore();
      view.ctx.globalAlpha = 1;
      view.ctx.setLineDash([]);
      canvas.dataset.drawn = "true";
      const now = performance.now();
      if (readout && scene.readout && (now - lastReadout > 180 || !dt)) {
        readout.textContent = scene.readout(time);
        lastReadout = now;
      }
    }
    function tick(now) {
      frame = 0;
      if (!figure.isConnected) return teardown();
      const step = 1000 / (lite ? LITE_FPS : HD_FPS);
      if (!last || now - last >= step - 2) {
        const start = performance.now();
        draw(last ? Math.min(0.08, (now - last) / 1000) : step / 1000);
        guard(performance.now() - start, last ? now - last : 0, step);
        last = now;
      }
      schedule();
    }
    function schedule() {
      if (frame || !visible || document.hidden || reducedMotion.matches) return;
      frame = requestAnimationFrame(tick);
    }
    function still() {
      if (!visible) return;
      if (reducedMotion.matches && !time) time = scene.still || 3.2;
      draw(0);
    }
    function restart() {
      cancelAnimationFrame(frame);
      frame = last = 0;
      guard.reset();
      still();
      schedule();
    }
    function resize() {
      const { width, height } = stage.getBoundingClientRect();
      if (!width || !height) return;
      const ratio = lite ? Math.min(devicePixelRatio || 1, 1.5) : hdRatio(width, height, 6e6);
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      view.ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
      view.layout(width, height);
      still();
    }
    function pointer(e) {
      if (reducedMotion.matches || e.pointerType === "touch") return;
      const r = stage.getBoundingClientRect();
      targetX = clamp(((e.clientX - r.left) / r.width) * 2 - 1, -1, 1);
      targetY = clamp(((e.clientY - r.top) / r.height) * 2 - 1, -1, 1);
    }
    // Figures rendered into dynamic content (scan results) stop when removed.
    const life = new AbortController();
    const ro = new ResizeObserver(resize);
    const io = new IntersectionObserver(([entry]) => {
      if (!figure.isConnected) return teardown();
      visible = entry.isIntersecting;
      restart();
    });
    function teardown() {
      cancelAnimationFrame(frame);
      frame = 0;
      ro.disconnect();
      io.disconnect();
      life.abort();
    }
    stage.addEventListener("pointermove", pointer, { passive: true, signal: life.signal });
    stage.addEventListener("pointerleave", () => (targetX = targetY = 0), { signal: life.signal });
    ro.observe(stage);
    io.observe(stage);
    window.addEventListener(
      THEME_EVENT,
      () => {
        colors();
        still();
      },
      { signal: life.signal },
    );
    document.addEventListener("visibilitychange", restart, { signal: life.signal });
    reducedMotion.addEventListener("change", restart, { signal: life.signal });
    colors();
    resize();
    if (document.fonts) document.fonts.ready.then(still);
  }

  // Draw one frame of a scene into any 2D context, e.g. a share image.
  function drawStill(ctx, name, data, { x = 0, y = 0, w, h, t = 3.2, colors = {} }) {
    const factory = SCENES[name];
    if (!factory) return;
    const scene = factory({ ...(data || {}) });
    const view = createView(ctx);
    Object.assign(view, colors);
    view.fit = scene.fit || 1.5;
    view.fitX = scene.fitX || 0;
    view.fitY = scene.fitY || 0;
    view.dist = scene.dist || 7;
    view.offsetY = scene.offsetY || 0;
    view.layout(w, h);
    const cam = scene.camera ? scene.camera(t) : { yaw: 0, pitch: 0.3 };
    view.yaw = cam.yaw;
    view.pitch = cam.pitch;
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    scene.draw(view, t);
    ctx.restore();
  }
  const mountAll = (root = document) => root.querySelectorAll("figure.scene[data-scene]").forEach(mount);
  window.Scene3D = { mountAll, drawStill };

  function boot() {
    mountAll();
    // The 404 page shows the path that could not be resolved.
    document.querySelectorAll("[data-missing-path]").forEach((el) => {
      const S = window.SITE || {};
      const path = S.missingPath || (S.bundle || /^(file|content):$/.test(location.protocol) ? "/unknown" : location.pathname);
      try {
        el.textContent = decodeURIComponent(path);
      } catch {
        el.textContent = path;
      }
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
