/* Landing page: hero sphere, ticker, quantum terminal, product explorer,
   protocol architecture, cryptographic workbench and closing ASCII field. */
(() => {
  "use strict";

  const { clamp, observeRect, esc, validAddress, morph, tablist, THEME_EVENT, hdRatio, frameGuard, HD_FPS } = window.Site;
  const SITE = window.SITE || {};
  const BRAND = SITE.brand || "Veriq Protocol";
  const SHORT = SITE.short || "Veriq";
  const HANDLE = SITE.handle || "veriq";
  // The OS setting or the site's own Pause button (see site.js).
  const reducedMotion = window.Site?.reducedMotion || matchMedia("(prefers-reduced-motion: reduce)");
  const TAU = Math.PI * 2;

  const smooth = (a, b, x) => {
    const t = clamp((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  };

  /* =====================================================================
     HD rendering
     The 3D canvases draw at the screen's full pixel density (up to 3×) and up
     to 60 frames per second. A canvas whose device cannot keep up switches
     itself back to the lighter settings: lower density and frame rate.
     ===================================================================== */
  /* =====================================================================
     Hero sphere
     ===================================================================== */
  const DITHER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  const DEG = Math.PI / 180;
  function ring(meridian, angle) {
    return Array.from({ length: 65 }, (_, i) => {
      const t = (i / 64) * TAU;
      return meridian
        ? [Math.cos(angle) * Math.cos(t), Math.sin(t), Math.sin(angle) * Math.cos(t)]
        : [Math.cos(t) * Math.cos(angle), Math.sin(angle), Math.sin(t) * Math.cos(angle)];
    });
  }
  const SPHERE_RINGS = [...[-60, -30, 0, 30, 60].map((a) => ring(false, a * DEG)), ...[0, 30, 60, 90, 120, 150].map((a) => ring(true, a * DEG))];

  function createSphereRenderer(canvas, ctx) {
    let radius = 1,
      width = 1,
      height = 1,
      cx = 0,
      cy = 0,
      dots = [],
      cell = 3,
      ink = "",
      page = "";
    return {
      palette(a, b) {
        ink = a;
        page = b;
      },
      resize(w, h, ratio, coarse) {
        width = w;
        height = h;
        radius = Math.min(0.352 * w, 0.365 * h);
        cx = 0.5 * w;
        cy = 0.5 * h;
        canvas.width = Math.max(1, Math.round(w * ratio));
        canvas.height = Math.max(1, Math.round(h * ratio));
        ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
        cell = Math.max(coarse ? 3.5 : 3, radius / (coarse ? 40 : 66));
        dots = [];
        const n = Math.floor(radius / cell);
        for (let row = -n; row <= n; row++)
          for (let col = -n; col <= n; col++) {
            const x = (col * cell) / radius;
            const y = (row * cell) / radius;
            const d = 1 - x * x - y * y;
            if (d <= 0.006) continue;
            dots.push({
              x,
              y,
              z: Math.sqrt(d),
              threshold: (DITHER[((row + n) % 4) * 4 + ((col + n) % 4)] + 0.5) / 16,
              mark: Math.abs(19 * col + 13 * row) % 23,
            });
          }
      },
      draw(s) {
        if (!ink || !page) return;
        const { yaw, tilt, theta, phi } = s;
        const ct = Math.cos(tilt),
          st = Math.sin(tilt),
          cyw = Math.cos(yaw),
          syw = Math.sin(yaw);
        const pointer = [Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi)];
        const project = ([x, y, z]) => {
          const e = z * cyw - x * syw;
          return [cx + radius * (x * cyw + z * syw), cy - radius * (y * ct - e * st), y * st + e * ct];
        };
        const line = (x1, y1, x2, y2) => {
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        };
        ctx.clearRect(0, 0, width, height);
        ctx.strokeStyle = ink;
        ctx.fillStyle = page;
        ctx.lineWidth = 1;
        ctx.globalAlpha = 0.91;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, TAU);
        ctx.fill();
        ctx.fillStyle = ink;
        const sweepY = -1.05 + 2.1 * s.sweep;
        for (const d of dots) {
          const { x, y, z, mark, threshold } = d;
          const ny = -y * ct + z * st;
          const nx = x * cyw - (y * st + z * ct) * syw;
          const wave = 0.047 * Math.sin(13 * nx + 8 * ny + 0.6 * s.time);
          const band = Math.max(0, 1 - 15 * Math.abs(sweepY - y));
          const reveal = clamp((s.resolve - (y + 1) * 0.34 - 0.16 * Math.abs(x)) * 4.5);
          const light = clamp(0.25 + -0.31 * nx + 0.39 * ny + 0.39 * z + wave + band * (0.16 + 0.16 * s.emphasis));
          if (light < threshold || reveal < 0.02) continue;
          const px = cx + x * radius;
          const py = cy + y * radius;
          const size = Math.min(0.86 * cell, cell * (0.35 + 0.5 * light));
          ctx.globalAlpha = reveal * (0.54 + 0.39 * light);
          if (mark < 2 && light > 0.57) {
            ctx.fillRect(px - 0.45 * size, py - 0.45, 0.9 * size, 0.9);
            if (mark === 1) ctx.fillRect(px - 0.45, py - 0.45 * size, 0.9, 0.9 * size);
          } else ctx.fillRect(px - size / 2, py - size / 2, size, size);
        }
        SPHERE_RINGS.forEach((pts, index) => {
          const p = pts.map(project);
          for (const front of [false, true]) {
            ctx.beginPath();
            for (let i = 1; i < p.length; i++) {
              const [x1, y1, z1] = p[i - 1];
              const [x2, y2, z2] = p[i];
              if (z1 + z2 >= 0 === front) {
                ctx.moveTo(x1, y1);
                ctx.lineTo(x2, y2);
              }
            }
            ctx.globalAlpha = (front ? (index === 2 ? 0.72 : 0.43) : 0.21) * s.resolve;
            ctx.lineWidth = front ? 0.92 : 0.64;
            ctx.setLineDash(front ? [] : [1, 3.6]);
            ctx.stroke();
          }
        });
        ctx.setLineDash([]);
        ctx.globalAlpha = 0.87;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, TAU);
        ctx.stroke();
        ctx.globalAlpha = 0.42;
        ctx.setLineDash([2, 4]);
        line(cx - 1.31 * radius, cy, cx + 1.31 * radius, cy);
        line(cx, cy - 1.25 * radius, cx, cy + 1.25 * radius);
        ctx.setLineDash([]);
        ctx.globalAlpha = 0.64;
        for (let i = 0; i < 72; i++) {
          const a = (i / 72) * TAU;
          const c = Math.cos(a),
            sn = Math.sin(a);
          const r1 = 1.029 * radius;
          const r2 = radius * (i % 6 === 0 ? 1.082 : 1.045);
          line(cx + c * r1, cy + sn * r1, cx + c * r2, cy + sn * r2);
        }
        const [ax, ay, az] = project(pointer);
        ctx.globalAlpha = s.resolve;
        ctx.strokeStyle = page;
        ctx.lineWidth = 4.4;
        line(cx, cy, ax, ay);
        ctx.strokeStyle = ink;
        ctx.lineWidth = 1.45 + 0.4 * s.emphasis;
        ctx.setLineDash(az < 0 ? [3, 2] : []);
        line(cx, cy, ax, ay);
        ctx.setLineDash([]);
        ctx.fillStyle = page;
        ctx.fillRect(ax - 3.5, ay - 3.5, 7, 7);
        ctx.strokeRect(ax - 3.5, ay - 3.5, 7, 7);
        ctx.fillStyle = ink;
        ctx.fillRect(cx - 2, cy - 2, 4, 4);
        if (Math.abs(sweepY) < 0.98) {
          const half = radius * Math.sqrt(1 - sweepY * sweepY);
          ctx.globalAlpha = (0.29 + 0.47 * s.emphasis) * s.resolve;
          ctx.lineWidth = 1;
          ctx.setLineDash([2.5, 3.5]);
          line(cx - half, cy + sweepY * radius, cx + half, cy + sweepY * radius);
          ctx.setLineDash([]);
        }
        ctx.globalAlpha = 0.95;
        ctx.font = "500 11px 'IBM Plex Mono', monospace";
        ctx.textBaseline = "middle";
        ctx.textAlign = "center";
        for (const [label, x, y] of [
          ["+Z", cx, cy - 1.31 * radius],
          ["−Z", cx, cy + 1.31 * radius],
          ["−X", cx - 1.35 * radius, cy - 12],
          ["+X", cx + 1.35 * radius, cy - 12],
        ]) {
          ctx.fillStyle = page;
          ctx.fillRect(x - 10, y - 6, 20, 12);
          ctx.fillStyle = ink;
          ctx.fillText(label, x, y);
        }
        ctx.globalAlpha = 1;
      },
    };
  }

  function initSphere() {
    const stage = document.querySelector(".hero-sphere-stage");
    const canvas = stage?.querySelector("canvas");
    const ctx = canvas?.getContext("2d", { alpha: true });
    if (!stage || !canvas || !ctx) return null;
    const [thetaEl, phiEl] = document.querySelectorAll(".sphere-angles b");
    const renderer = createSphereRenderer(canvas, ctx);
    const coarse = matchMedia("(pointer: coarse)");
    let visible = false,
      frame = 0,
      last = 0,
      time = 0,
      targetX = 0,
      targetY = 0,
      lookX = 0,
      lookY = 0,
      focused = false,
      pulseUntil = 0,
      pulseFrom = 0,
      emphasis = 0,
      thetaText = "",
      phiText = "",
      lite = false;
    const guard = frameGuard(() => {
      lite = true;
      canvas.dataset.quality = "lite";
      resize();
    });
    canvas.dataset.quality = "hd";

    function draw(now, dt) {
      const reduced = reducedMotion.matches;
      if (!reduced) time += dt;
      const k = reduced ? 1 : 1 - Math.exp(-(5.5 * dt));
      lookX += (targetX - lookX) * k;
      lookY += (targetY - lookY) * k;
      emphasis += ((focused || now < pulseUntil ? 1 : 0) - emphasis) * k;
      const theta = Math.PI * (0.285 + 0.065 * Math.sin(0.36 * time) + 0.105 * lookY);
      const phi = 2.62 + 0.14 * time + 0.67 * lookX;
      const sweep = reduced
        ? -1
        : now < pulseUntil
          ? clamp((now - pulseFrom) / (pulseUntil - pulseFrom))
          : clamp((time % (focused ? 4.1 : 7.4)) / (focused ? 1.13 : 1.45));
      renderer.draw({
        time,
        theta,
        phi,
        sweep,
        emphasis,
        yaw: -0.12 + 0.104 * time + 0.62 * lookX,
        tilt: 0.2 + 0.095 * Math.sin(0.24 * time) + 0.32 * lookY,
        resolve: reduced ? 1 : clamp(0.38 + 1.12 * time),
      });
      canvas.dataset.drawn = "true";
      const t = `${Math.round((180 * theta) / Math.PI)}°`;
      const p = `${((Math.round((180 * phi) / Math.PI) % 360) + 360) % 360}°`;
      if (t !== thetaText && thetaEl) thetaEl.textContent = thetaText = t;
      if (p !== phiText && phiEl) phiEl.textContent = phiText = p;
    }
    function schedule() {
      if (frame || !visible || document.hidden || reducedMotion.matches) return;
      frame = requestAnimationFrame(tick);
    }
    function tick(now) {
      frame = 0;
      const step = 1000 / (lite ? (coarse.matches ? 25 : 36) : HD_FPS);
      if (!last || now - last >= step - 2) {
        const start = performance.now();
        draw(now, last ? Math.min(0.08, (now - last) / 1000) : step / 1000);
        guard(performance.now() - start, last ? now - last : 0, step);
        last = now;
      }
      schedule();
    }
    const redraw = () => visible && !document.hidden && draw(performance.now(), 0);
    function resize() {
      const { width, height } = stage.getBoundingClientRect();
      if (!width || !height) return;
      const small = coarse.matches || width < 350;
      const ratio = lite ? Math.min(devicePixelRatio || 1, small ? 1.25 : 1.65) : hdRatio(width, height, 6e6);
      renderer.resize(width, height, ratio, small);
      redraw();
    }
    function palette() {
      const cs = getComputedStyle(stage);
      renderer.palette(cs.getPropertyValue("--ink").trim(), cs.getPropertyValue("--page").trim());
      redraw();
    }
    function restart() {
      cancelAnimationFrame(frame);
      frame = last = 0;
      guard.reset();
      redraw();
      schedule();
    }
    function pointer(e) {
      if (reducedMotion.matches || (e.pointerType === "touch" && e.buttons === 0 && e.type !== "pointerdown")) return;
      const r = stage.getBoundingClientRect();
      targetX = clamp(((e.clientX - r.left) / r.width) * 2 - 1, -1, 1);
      targetY = clamp(((e.clientY - r.top) / r.height) * 2 - 1, -1, 1);
      schedule();
    }
    function release() {
      targetX = targetY = 0;
      redraw();
    }
    stage.addEventListener("pointermove", pointer, { passive: true });
    stage.addEventListener("pointerdown", pointer, { passive: true });
    ["pointerleave", "pointercancel", "pointerup", "blur"].forEach((t) => stage.addEventListener(t, release));
    stage.addEventListener("keydown", (e) => {
      const map = { ArrowLeft: [-0.3, 0], ArrowRight: [0.3, 0], ArrowUp: [0, -0.3], ArrowDown: [0, 0.3] };
      if (e.key === "Escape") return release();
      if (!map[e.key]) return;
      targetX = clamp(targetX + map[e.key][0], -1, 1);
      targetY = clamp(targetY + map[e.key][1], -1, 1);
      e.preventDefault();
      redraw();
      schedule();
    });
    new ResizeObserver(resize).observe(stage);
    palette();
    resize();
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      restart();
    }).observe(stage);
    window.addEventListener(THEME_EVENT, palette);
    document.addEventListener("visibilitychange", restart);
    reducedMotion.addEventListener("change", restart);
    coarse.addEventListener("change", resize);
    if (document.fonts) document.fonts.ready.then(redraw);

    // Signals from the hero scanner form.
    return (kind) => {
      if (kind === "focus" || kind === "blur") focused = kind === "focus";
      if (kind === "edit") targetX = clamp(targetX + 0.115, -0.45, 0.45);
      if (kind === "blur") targetX = targetY = 0;
      if (reducedMotion.matches || kind === "blur") return;
      const now = performance.now();
      if (kind !== "edit" || now >= pulseUntil) {
        pulseFrom = now - (kind === "submit" ? 420 : 120);
        pulseUntil = now + (kind === "submit" ? 530 : 690);
      }
      if (kind === "submit") {
        emphasis = 1;
        targetY = -0.42;
        draw(now, 0.018);
      }
      schedule();
    };
  }

  /* ---------- Hero backdrop video ----------
     A looping 3D data field behind the hero copy. The file loads only once the
     hero is on screen; it plays while the hero is visible and the tab is shown,
     and never starts for reduced motion or Save-Data, where the poster stays.
     Narrow screens get the 720p H.264 file; others get VP9 WebM when the browser
     plays it, else the 1080p H.264 file (a browser without H.264 gets WebM). */
  function initBackdrop() {
    const video = document.querySelector(".hero-backdrop-video");
    if (!video) return;
    video.muted = true; // iOS autoplays only videos that are muted as a property too
    const saveData = !!navigator.connection?.saveData;
    const narrow = matchMedia("(max-width: 900px)");
    const { srcWebm, srcMp4, srcMp4Small } = video.dataset;
    const mp4 = video.canPlayType('video/mp4; codecs="avc1.640028"') !== "";
    const webm = video.canPlayType('video/webm; codecs="vp9"') !== "";
    const source = () => {
      if (narrow.matches && srcMp4Small && mp4) return srcMp4Small;
      if (srcWebm && webm) return srcWebm;
      if (mp4 && (srcMp4 || srcMp4Small)) return srcMp4 || srcMp4Small;
      return srcWebm || srcMp4 || srcMp4Small || ""; // let the browser try; the poster stays if it cannot
    };
    let visible = false;
    const update = () => {
      if (visible && !document.hidden && !reducedMotion.matches && !saveData) {
        if (!video.getAttribute("src")) {
          const src = source();
          if (!src) return;
          video.preload = "auto";
          video.src = src;
        }
        video.play()?.catch(() => {});
      } else if (!video.paused) video.pause();
    };
    new IntersectionObserver(
      ([e]) => {
        visible = e.isIntersecting;
        update();
      },
      { rootMargin: "64px" },
    ).observe(video.parentElement);
    document.addEventListener("visibilitychange", update);
    reducedMotion.addEventListener?.("change", update);
  }

  function initHero() {
    initBackdrop();
    const signal = initSphere() || (() => {});
    const layout = document.querySelector(".scanner-hero-layout");
    if (layout?.parentElement) {
      observeRect(layout.parentElement, ({ top, height }) => layout.style.setProperty("--hero-scroll", String(clamp(-top / (0.8 * height)))));
    }

    const form = document.querySelector(".hero-wallet-scanner");
    const input = form?.querySelector("input");
    if (form && input) {
      const errorId = `${input.id}-error`;
      const setError = (msg) => {
        form.querySelector(".hero-wallet-error")?.remove();
        input.setAttribute("aria-invalid", String(!!msg));
        if (msg) {
          const p = document.createElement("p");
          p.className = "hero-wallet-error";
          p.id = errorId;
          p.setAttribute("role", "alert");
          p.textContent = msg;
          form.append(p);
          input.setAttribute("aria-describedby", errorId);
        } else input.removeAttribute("aria-describedby");
      };
      input.addEventListener("focus", () => signal("focus"));
      input.addEventListener("blur", () => signal("blur"));
      input.addEventListener("input", () => {
        if (form.querySelector(".hero-wallet-error")) setError("");
        signal("edit");
      });
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const address = window.Site.scanAddress(input.value);
        if (!address) {
          setError(input.value.trim() ? `Enter a valid ${window.Site.addressHint}.` : `Enter a ${window.Site.addressHint.replace(/ \(.*/, "")} to continue.`);
          input.focus();
          return;
        }
        input.value = address;
        signal("submit");
        window.Site.go(`/scanner?${new URLSearchParams({ address })}`);
      });
    }

    const contract = document.querySelector(".hero-contract");
    const copy = contract?.querySelector(".hero-contract-copy");
    const feedback = contract?.querySelector(".hero-contract-feedback");
    const ca = contract?.dataset.ca;
    if (copy && ca) {
      let busy = false;
      const icon = (done) =>
        `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" aria-hidden="true">${done ? '<path d="m3 8 3 3 7-7"></path>' : '<path d="M5.5 5.5h8v8h-8zM2.5 10V2.5H10"></path>'}</svg>`;
      copy.addEventListener("click", async () => {
        if (busy) return;
        busy = true;
        copy.setAttribute("aria-disabled", "true");
        let text;
        try {
          await navigator.clipboard.writeText(ca);
          text = "Copied";
          copy.innerHTML = icon(true);
        } catch {
          text = "Copy failed";
        }
        feedback.textContent = text;
        feedback.dataset.feedback = "true";
        setTimeout(() => {
          busy = false;
          copy.removeAttribute("aria-disabled");
          copy.innerHTML = icon(false);
          feedback.textContent = "";
          feedback.dataset.feedback = "false";
        }, 2200);
      });
    }

    const ticker = document.querySelector(".hero-utility-ticker");
    if (ticker) {
      new IntersectionObserver(([e]) => (ticker.dataset.visible = String(e.isIntersecting))).observe(ticker);
      const btn = ticker.querySelector(".hero-ticker-control");
      btn?.addEventListener("click", () => {
        const paused = ticker.dataset.paused !== "true";
        ticker.dataset.paused = String(paused);
        btn.setAttribute("aria-label", paused ? "Resume utility ticker" : "Pause utility ticker");
        btn.innerHTML = paused
          ? '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="m5 3 8 5-8 5Z" fill="currentColor"></path></svg>'
          : '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M5 3v10m6-10v10" fill="none" stroke="currentColor" stroke-width="1.4"></path></svg>';
      });
    }
  }

  /* =====================================================================
     Section headings
     ===================================================================== */
  function initHeadings() {
    if (reducedMotion.matches) return;
    document.querySelectorAll(".section-heading").forEach((h) => {
      const io = new IntersectionObserver(
        ([e]) => {
          if (e.isIntersecting) {
            h.dataset.entered = "";
            io.disconnect();
          }
        },
        { threshold: 0.25 },
      );
      io.observe(h);
    });
  }

  /* =====================================================================
     Closing ASCII field
     ===================================================================== */
  const GLYPHS = " .:-=+*%#@01";
  const RAMP = Array.from(" .:-=+*%#@", (c) => GLYPHS.indexOf(c));
  function hash(a, b) {
    const v = 43758.5453 * Math.sin(127.1 * a + 311.7 * b);
    return v - Math.floor(v);
  }
  function noise(x, y) {
    const ix = Math.floor(x),
      iy = Math.floor(y);
    const fx = smooth(0, 1, x - ix),
      fy = smooth(0, 1, y - iy);
    return (hash(ix, iy) * (1 - fx) + hash(ix + 1, iy) * fx) * (1 - fy) + (hash(ix, iy + 1) * (1 - fx) + hash(ix + 1, iy + 1) * fx) * fy;
  }

  function createAsciiField(canvas) {
    const ctx = canvas.getContext("2d");
    const atlas = document.createElement("canvas");
    const actx = atlas.getContext("2d");
    const tinted = document.createElement("canvas");
    const tctx = tinted.getContext("2d");
    if (!ctx || !actx || !tctx) return null;
    // Glyph atlas: one 24×32 cell per glyph, rendered `scale` times larger so
    // the characters stay sharp at high pixel densities.
    let scale = 0,
      inkColor = "";
    function buildAtlas(next) {
      if (next === scale) return;
      scale = next;
      atlas.width = tinted.width = 24 * scale * GLYPHS.length;
      atlas.height = tinted.height = 32 * scale;
      actx.fillStyle = "#fff";
      actx.font = `500 ${27 * scale}px monospace`;
      actx.textAlign = "center";
      actx.textBaseline = "middle";
      [...GLYPHS].forEach((c, i) => actx.fillText(c, (i + 0.5) * 24 * scale, 16.64 * scale));
      if (inkColor) tint(inkColor);
    }
    function tint(color) {
      inkColor = color;
      tctx.clearRect(0, 0, tinted.width, tinted.height);
      tctx.drawImage(atlas, 0, 0);
      tctx.globalCompositeOperation = "source-in";
      tctx.fillStyle = color;
      tctx.fillRect(0, 0, tinted.width, tinted.height);
      tctx.globalCompositeOperation = "source-over";
    }
    let w = 1,
      h = 1,
      cw = 1,
      ch = 1,
      cols = 0,
      rows = 0;
    return {
      resize(width, height, mobile, lite) {
        w = Math.max(1, width);
        h = Math.max(1, height);
        const ratio = lite
          ? Math.min(devicePixelRatio || 1, mobile ? 1.25 : 1.55, Math.sqrt(92e4 / (w * h)))
          : hdRatio(w, h, mobile ? 3e6 : 5e6);
        canvas.width = Math.round(w * ratio);
        canvas.height = Math.round(h * ratio);
        ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
        cw = Math.max(mobile ? 6.4 : 6.1, w / (mobile ? 74 : 112), h / (mobile ? 59 : 92));
        ch = 1.2 * cw;
        cols = Math.ceil(w / cw);
        rows = Math.ceil(h / ch);
        buildAtlas(Math.min(4, Math.max(1, Math.ceil((cw * ratio) / 24))));
      },
      setInk(color) {
        tint(color);
      },
      draw({ time, entrance, exit, pointerX, pointerY, influence }) {
        ctx.clearRect(0, 0, w, h);
        const t = 0.14 * time;
        for (let r = 0; r < rows; r++) {
          const v = ((r + 0.5) * ch) / h;
          const edge = smooth(0.015, 0.18, v) * (1 - smooth(0.89, 1, v));
          const reveal = smooth(0.3, 0.91, entrance + 0.21 * v);
          for (let c = 0; c < cols; c++) {
            const u = ((c + 0.5) * cw) / w;
            const dx = u - pointerX;
            const dy = v - pointerY;
            const pull = Math.exp(-(12 * (dx * dx + dy * dy * 1.5))) * influence;
            const y = v - dx * pull * 0.38 + 0.07 * exit;
            const x = u + dy * pull * 0.42 - 0.1 * exit;
            if (x < 0.08) continue;
            const n1 = noise(5.1 * x + 0.6, 5.8 * y - 0.39 * t);
            const n2 = noise(2.9 * x + 0.37 * t, 2.75 * y + 4.7) - 0.5;
            const phase = 6.4 * y - 0.9 - t;
            const ridgeA = Math.exp(-((x - (0.61 + 0.26 * Math.sin(phase) + 0.055 * Math.sin(10.8 * y + 1.8)) + 0.22 * n2) ** 2) / (0.03 + 0.013 * n1));
            const ridgeB = Math.exp(-((x - (0.79 - 0.24 * Math.sin(0.87 * phase + 0.63)) + 0.14 * n2) ** 2) / 0.031);
            const stripes = 0.5 + 0.5 * Math.sin(39 * x + 12 * y + 14 * n2 + 2 * Math.sin(11 * y - t));
            const energy =
              (0.82 * ridgeA + 0.43 * ridgeB) *
              (0.47 + 0.53 * smooth(0.2, 0.73, n1)) *
              (0.49 + 0.55 * stripes) *
              (0.48 + 0.52 * smooth(0.19, 0.6, noise(8.4 * x - 0.5 * t, 6.5 * y + 1.5))) *
              (smooth(0.03, 0.3, u) * edge * (1 - exit * (0.33 + 0.22 * v)));
            const level = smooth(0.092, 0.81, energy);
            const alpha = level * reveal;
            if (alpha < 0.028) continue;
            let glyph = Math.min(RAMP.length - 1, Math.max(1, Math.floor(10 * level)));
            glyph = level > 0.63 && (3 * r + 7 * c) % 37 === 0 ? (c % 2 ? 10 : 11) : RAMP[glyph];
            ctx.globalAlpha = Math.min(0.9, (0.24 + 0.79 * alpha) * smooth(0.017, 0.19, alpha));
            ctx.drawImage(tinted, 24 * scale * glyph, 0, 24 * scale, 32 * scale, c * cw, r * ch, cw, ch);
          }
        }
        ctx.globalAlpha = 1;
      },
    };
  }

  function initClosing() {
    const section = document.querySelector(".postq-closing");
    const canvas = section?.querySelector(".postq-closing-visual canvas");
    if (!section || !canvas) return;
    const mobile = matchMedia("(max-width: 760px), (pointer: coarse)");
    const state = { time: 2.7, entrance: 0, exit: 0, pointerX: 0.65, pointerY: 0.5, influence: 0 };
    let field = null,
      created = false,
      visible = false,
      frame = 0,
      last = 0,
      lastPointer = -Infinity,
      targetX = state.pointerX,
      targetY = state.pointerY,
      exitTarget = 0,
      rect = canvas.getBoundingClientRect(),
      stopScroll = null,
      lite = false;
    const guard = frameGuard(() => {
      lite = true;
      canvas.dataset.quality = "lite";
      resize();
    });
    canvas.dataset.quality = "hd";
    const still = () => field && visible && !document.hidden && field.draw({ ...state, entrance: 1, exit: 0, influence: 0 });
    const ink = () => {
      if (!field) return;
      field.setInk(getComputedStyle(section).getPropertyValue("--signal").trim());
      if (reducedMotion.matches) still();
    };
    const resize = () => {
      rect = canvas.getBoundingClientRect();
      field?.resize(rect.width, rect.height, mobile.matches, lite);
      if (reducedMotion.matches) still();
    };
    function tick(now) {
      frame = 0;
      const step = 1000 / (lite ? (mobile.matches ? 20 : 26) : HD_FPS);
      if (!last || now - last >= step - 2) {
        const dt = last ? Math.min(90, now - last) / 1000 : step / 1000;
        const gap = last ? now - last : 0;
        const start = performance.now();
        last = now;
        const k = 1 - Math.exp(-(6 * dt));
        const target = 1 - clamp((now - lastPointer - 180) / 1250);
        state.pointerX += (targetX - state.pointerX) * k;
        state.pointerY += (targetY - state.pointerY) * k;
        state.influence += (target - state.influence) * k;
        state.exit += (exitTarget - state.exit) * k;
        state.time += dt;
        state.entrance = clamp(state.entrance + 0.97 * dt);
        field?.draw(state);
        guard(performance.now() - start, gap, step);
      }
      schedule();
    }
    function schedule() {
      if (frame || !field || !visible || document.hidden || reducedMotion.matches) return;
      frame = requestAnimationFrame(tick);
    }
    function restart() {
      cancelAnimationFrame(frame);
      frame = last = 0;
      guard.reset();
      reducedMotion.matches ? still() : schedule();
    }
    new IntersectionObserver(
      ([e]) => {
        visible = e.isIntersecting;
        if (visible) {
          section.dataset.entered = "true";
          if (!created) {
            created = true;
            field = createAsciiField(canvas);
            resize();
            ink();
          }
          stopScroll ??= observeRect(section, (r) => {
            rect = canvas.getBoundingClientRect();
            exitTarget = clamp((-r.top / r.height - 0.12) / 0.68);
          });
        } else {
          stopScroll?.();
          stopScroll = null;
        }
        restart();
      },
      { threshold: 0.12 },
    ).observe(section);
    const move = (e) => {
      if (!visible || reducedMotion.matches || (e.pointerType === "touch" && e.type !== "pointerdown")) return;
      if (!rect.width || !rect.height) return;
      targetX = clamp((e.clientX - rect.left) / rect.width, -0.4, 1.3);
      targetY = clamp((e.clientY - rect.top) / rect.height, -0.3, 1.3);
      lastPointer = performance.now();
    };
    section.addEventListener("pointermove", move, { passive: true });
    section.addEventListener("pointerdown", move, { passive: true });
    section.addEventListener("pointerleave", () => (lastPointer = -Infinity));
    section.addEventListener("pointercancel", () => (lastPointer = -Infinity));
    new ResizeObserver(resize).observe(canvas);
    window.addEventListener(THEME_EVENT, ink);
    document.addEventListener("visibilitychange", restart);
    reducedMotion.addEventListener("change", restart);
    mobile.addEventListener("change", resize);
  }

  /* =====================================================================
     Quantum terminal ("cryptographic engine") + capability list
     ===================================================================== */
  const QT_STAGES = [
    { name: "Inspect", command: "inspect --public-key", process: "Inspect classical public key", pending: "Reading sample key", result: "Key inspected", category: "SECP256K1", note: "Classical public-key family", ready: 1840, duration: 3850 },
    { name: "Generate", command: "generate --pq-identity", process: "Generate independent PQ identity", pending: "Expanding sample matrix", result: "Key pair generated", category: "ML-DSA-44", note: "Commitment 8b31a6f2…", ready: 2090, duration: 4100 },
    { name: "Sign", command: "sign --message", process: "Construct cryptographic signature", pending: "Sampling challenge positions", result: "Signature built", category: "ML-DSA-44", note: "Challenge follows the message digest", ready: 1870, duration: 4150 },
    { name: "Verify", command: "verify --signature", process: "Verify cryptographic proof", pending: "Recomputing sample challenge", result: "Proof valid", category: "CHALLENGE MATCHED", note: "Sample challenge matched", ready: 2240, duration: 4750 },
  ];
  const QT_CHAINS = [
    { digit: 10, samples: ["39fd61c2", "9e0ac6f3", "8143d806"] },
    { digit: 13, samples: ["a6257f09", "51fb36ae", "70c1a91d"] },
    { digit: 7, samples: ["639abb2e", "b739c0d2", "973ebe8c"] },
    { digit: 11, samples: ["239710af", "d25aee43", "6c1b049d"] },
    { digit: 5, samples: ["1fd46977", "721a64bc", "b0e61af4"] },
    { digit: 9, samples: ["74b29dc5", "10e62f87", "d6c02431"] },
  ];

  function qtChainState(stage, elapsed, digit, index) {
    const speed = [31, 69, 56, 92][stage];
    const t = elapsed - 275 - index * [149, 79, 93, 107][stage];
    const from = stage === 3 ? digit + 1 : 0;
    const to = stage === 2 ? digit + 1 : 16;
    const head = from + clamp(Math.floor(t / speed), 0, to - from);
    const ready = t >= 0;
    const done = head === to;
    return {
      ready,
      done,
      head,
      active: ready && !done ? head : -1,
      selected: (stage === 2 && done) || stage === 3 ? digit : -1,
      accentFrom: stage === 3 ? from : stage === 1 && done ? to - 3 : 16,
    };
  }

  function qtPanelHtml(stage, elapsed) {
    const s = QT_STAGES[stage];
    const done = elapsed >= s.ready;
    const typed = s.command.slice(0, clamp(Math.floor(elapsed / 24), 0, s.command.length));
    const chains = QT_CHAINS.map(({ digit, samples }, i) => {
      const id = `c0${i}`;
      const st = qtChainState(stage, elapsed, digit, i);
      const value = st.done ? samples[stage === 2 ? 2 : +(stage !== 0)] : null;
      const matched = stage === 3 && st.done;
      const label = matched ? `matched sample ${value}` : value ? `sample output ${value}` : st.active >= 0 ? `step ${st.active + 1} in progress` : "waiting for sample output";
      const blocks = Array.from({ length: 16 }, (_, b) => {
        const state = b === st.active ? "active" : b < st.head ? (b >= st.accentFrom ? "verified" : "complete") : "waiting";
        return `<i class="qt-block" data-state="${state}" data-selected="${b === st.selected}"></i>`;
      }).join("");
      return `<li class="qt-chain-grid qt-chain" data-ready="${st.ready}" data-matched="${matched}" aria-label="Row ${id}, index ${digit.toString(16)}: ${label}"><span class="qt-chain-id" aria-hidden="true">${id}</span><span class="qt-chain-digit" aria-hidden="true">d=${st.ready ? digit.toString(16) : "–"}</span><span class="qt-track" aria-hidden="true">${blocks}</span><span class="qt-chain-value" aria-hidden="true">${value ?? "--------"}${matched ? "<i></i>" : ""}</span></li>`;
    }).join("");
    const steps = QT_STAGES.map(({ process }, i) => {
      const status = i < stage || (i === stage && done) ? "Done" : i === stage ? "Active" : "Waiting";
      return `<li data-status="${status.toLowerCase()}"${i === stage ? ' aria-current="step"' : ""}><span class="qt-process-index" aria-hidden="true">0${i + 1}</span><span>${process}</span><span class="qt-process-status"><i aria-hidden="true"></i>${status}</span></li>`;
    }).join("");
    return `<div class="qt-command"><code><span class="sr-only">${HANDLE}@security:~$ ${s.command}</span><span aria-hidden="true"><span class="qt-prompt">${HANDLE}@security:~$</span> ${typed}<i class="qt-cursor"></i></span></code></div><div class="qt-body"><div class="qt-chains" aria-label="Illustrative coefficient sampling"><div class="qt-chain-grid qt-chain-head" aria-hidden="true"><span>Row</span><span>Index</span><span>Coefficient sampling</span><span>Hex output</span></div><ul class="qt-chain-list">${chains}</ul></div><div class="qt-output"><span class="qt-output-label">Output</span><div class="qt-output-result"><strong data-key="${stage}-${done}" data-done="${done}" data-matched="${done && stage === 3}"><i aria-hidden="true"></i>${done ? s.result : s.pending}</strong><span>${done ? s.category : "In progress"}</span><small>${done ? s.note : "Sample data"}</small></div></div></div><div class="qt-process"><div class="qt-process-heading"><span>Process</span><span>Illustrative workflow</span></div><ol>${steps}</ol></div>`;
  }

  function initQuantum() {
    const terminal = document.querySelector(".quantum-terminal");
    const editorial = document.querySelector(".qs-editorial");
    if (!terminal) return;
    const panel = terminal.querySelector(".qt-panel");
    const tabsEl = terminal.querySelector(".qt-tablist");
    const [toggleBtn, replayBtn] = terminal.querySelectorAll(".qt-controls button");
    const capabilities = editorial ? [...editorial.querySelectorAll(".qs-capability")] : [];
    terminal.querySelector(".qt-title").innerHTML = `${HANDLE} — <span class="qt-title-extra">cryptographic </span>engine`;

    let stage = 0,
      sequence = 0,
      elapsed = 0,
      autoplay = true,
      visible = false,
      timer,
      startedAt = 0,
      preview = null,
      lastSequence = -1;
    const holds = new Set();
    const idle = () => autoplay && holds.size === 0 && preview === null;
    const active = () => visible && !document.hidden && !reducedMotion.matches;

    const tabs = tablist(tabsEl, { onSelect: (i) => api.select(i, true) });

    function render() {
      const s = QT_STAGES[stage];
      const reduced = reducedMotion.matches;
      const shown = reduced ? s.ready : Math.min(elapsed, s.ready);
      const running = active() && (elapsed < s.ready || idle());
      terminal.dataset.stage = s.name.toLowerCase();
      terminal.dataset.running = String(running);
      tabs.set(stage);
      panel.setAttribute("aria-labelledby", `${terminal.id}-tab-${stage}`);
      morph(panel, qtPanelHtml(stage, shown));
      if (toggleBtn) {
        toggleBtn.hidden = reduced;
        const on = autoplay && !reduced;
        if (toggleBtn.dataset.on !== String(on)) {
          toggleBtn.dataset.on = String(on);
          toggleBtn.setAttribute("aria-label", on ? "Pause autoplay" : "Resume autoplay");
          toggleBtn.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${on ? "M6 4v8m4-8v8" : "m6 4 6 4-6 4Z"}"></path></svg>`;
        }
      }
      const verified = stage === 3 && shown >= QT_STAGES[3].ready;
      capabilities.forEach((li, i) => {
        const selected = stage === i + 1;
        const state = selected ? (i === 2 && verified ? "verified" : "active") : "idle";
        li.dataset.state = state;
        li.querySelector("button")?.setAttribute("aria-pressed", String(selected));
        // Restart the glyph draw animation whenever a new run selects this capability.
        if (selected && sequence !== lastSequence) {
          const svg = li.querySelector(".qs-glyph");
          if (svg) svg.replaceWith(svg.cloneNode(true));
        }
      });
      lastSequence = sequence;
    }

    function schedule() {
      if (timer !== undefined || !active() || (elapsed >= QT_STAGES[stage].ready && !idle())) return;
      const s = QT_STAGES[stage];
      const goal = elapsed < s.ready ? s.ready : s.duration;
      const wait = elapsed < s.ready ? Math.min(44, goal - elapsed) : goal - elapsed;
      timer = setTimeout(tick, Math.max(1, wait));
      startedAt = performance.now();
    }
    function go(next) {
      stage = next;
      sequence++;
      elapsed = 0;
    }
    function tick() {
      timer = undefined;
      if (!active()) return;
      elapsed += performance.now() - startedAt;
      if (elapsed >= QT_STAGES[stage].duration && idle()) go((stage + 1) % QT_STAGES.length);
      render();
      schedule();
    }
    function halt(count = true) {
      if (count && timer !== undefined) elapsed += performance.now() - startedAt;
      clearTimeout(timer);
      timer = undefined;
    }
    function refresh() {
      halt();
      render();
      schedule();
    }

    const api = {
      select(i, force) {
        halt();
        if (force || stage !== i) go(i);
        autoplay = false;
        preview = null;
        render();
        schedule();
      },
      preview(i) {
        halt();
        preview ??= { stage, elapsed, sequence };
        if (stage !== i) go(i);
        render();
        schedule();
      },
      endPreview() {
        if (!preview) return;
        halt();
        if (!autoplay && sequence !== preview.sequence) {
          go(preview.stage);
          elapsed = preview.elapsed;
        }
        preview = null;
        render();
        schedule();
      },
      toggle() {
        autoplay = !autoplay;
        refresh();
      },
      hold(key, on) {
        if (holds.has(key) === on) return;
        on ? holds.add(key) : holds.delete(key);
        refresh();
      },
    };

    toggleBtn?.addEventListener("click", () => api.toggle());
    replayBtn?.addEventListener("click", () => api.select(stage, true));
    terminal.addEventListener("focusin", (e) => e.target.closest(".qt-tablist, .qt-panel") && api.hold("focus", true));
    terminal.addEventListener("focusout", (e) => {
      const next = e.relatedTarget;
      if (!(next instanceof HTMLElement && next.closest(".qt-tablist, .qt-panel")?.closest(".quantum-terminal") === terminal)) api.hold("focus", false);
    });
    panel.addEventListener("pointerenter", (e) => e.pointerType === "mouse" && api.hold("pointer", true));
    panel.addEventListener("pointerleave", (e) => e.pointerType === "mouse" && api.hold("pointer", false));

    if (editorial) {
      const io = new IntersectionObserver(
        ([e]) => {
          editorial.dataset.visible = String(e.isIntersecting);
          if (e.isIntersecting) editorial.dataset.entered = "true";
        },
        { threshold: 0.16 },
      );
      io.observe(editorial);
      const list = editorial.querySelector(".qs-capabilities");
      let hoverTimer;
      const clearHover = () => {
        clearTimeout(hoverTimer);
        hoverTimer = undefined;
      };
      capabilities.forEach((li, i) => {
        const btn = li.querySelector("button");
        btn.addEventListener("pointerenter", (e) => {
          if (e.pointerType !== "mouse") return;
          clearHover();
          hoverTimer = setTimeout(() => {
            hoverTimer = undefined;
            api.preview(i + 1);
          }, 165);
        });
        btn.addEventListener("pointerleave", (e) => e.pointerType === "mouse" && clearHover());
        btn.addEventListener("click", () => {
          clearHover();
          api.select(i + 1, false);
        });
      });
      list?.addEventListener("pointerleave", (e) => {
        if (e.pointerType !== "mouse") return;
        clearHover();
        api.endPreview();
      });
      list?.addEventListener("focusin", () => api.hold("capability-focus", true));
      list?.addEventListener("focusout", (e) => !list.contains(e.relatedTarget) && api.hold("capability-focus", false));
    }

    new IntersectionObserver(
      ([e]) => {
        visible = e.isIntersecting;
        refresh();
      },
      { threshold: 0.23 },
    ).observe(terminal);
    document.addEventListener("visibilitychange", refresh);
    reducedMotion.addEventListener("change", refresh);
    render();
  }

  /* =====================================================================
     Product explorer
     ===================================================================== */
  const PRODUCTS = [
    { name: "Identity", href: "/identity/", lead: "The foundation of post-quantum authorization.", detail: "An ML-DSA-44 key generated in your browser and linked to your wallet on Robinhood Chain." },
    { name: "Wallet", href: "/wallet/", lead: "Transfers your identity signs.", detail: "Send ETH or tokens from your wallet with an ML-DSA-44 signature that the registry checks on-chain." },
    { name: "Vault", href: "/vault/", lead: "Funds only your post-quantum key can move.", detail: "Deposits are held per identity and leave only with an ML-DSA-44 signature that the contract checks on-chain." },
    { name: "Scanner", href: "/scanner/", lead: "Understand your cryptographic exposure.", detail: `Check any Robinhood Chain address for public-key exposure, account type and linked ${SHORT} evidence.` },
    { name: "Verify", href: "/verify/", lead: "Independent cryptographic verification.", detail: "Check an identity, a published proof or a proof file against the registry, without connecting a wallet." },
  ];
  const PT_ENGINES = {
    Identity: { engine: "Identity constructor", command: "identity --generate", steps: ["Initialize key material", "Expand the public matrix", "Derive public commitment", "Prepare registration"], result: "IDENTITY GENERATED" },
    Wallet: { engine: "Attested transfer", command: "wallet --send", steps: ["Read registry nonce", "Sign Transfer digest (ML-DSA-44)", "Registry verifies on-chain", "Emit TransferAttested"], result: "TRANSFER ATTESTED" },
    Vault: { engine: "Withdrawal authorizer", command: "vault --authorize", steps: ["Prepare sample request", "Sign withdrawal digest", "Compare commitments", "Check nonce, expiry and balance"], result: "AUTHORIZATION MATCHED" },
    Scanner: { engine: "Wallet exposure scanner", command: "scan --wallet", steps: ["Inspect account", "Identify signature scheme", "Analyze public-key exposure", "Classify authorization"], result: "CLASSICAL CRYPTOGRAPHIC EXPOSURE" },
    Verify: { engine: "Proof verifier", command: "verify --proof", steps: ["Load sample signature", "Verify the signature", "Compare commitments", "Resolve verification"], result: "PROOF MATCHED" },
  };
  const PT_SAMPLE_ADDRESS = "0x7a3f...9e21";
  const PT_COMMITMENT = "8f21c0e4...a90c";
  const PT_TIMES = [880, 1840, 3420, 4480];
  const PT_HASHES = ["17d80344", "43e39d24", "91bf2dc3", "82bcafd4", "4cb7b96b", "e1a823cb"];
  const PT_STAGES = [
    { name: "Request", value: "Withdrawal" },
    { name: "PQ signature", value: "ML-DSA-44" },
    { name: "Verification", value: "On-chain" },
    { name: "Vault checks", value: "Nonce, expiry, balance" },
  ];
  const PT_LEAVES = [
    { label: "Prefix", value: "v1" },
    { label: "Key", value: "1312 B" },
    { label: "Digest", value: "32 B" },
    { label: "Sig", value: "2420 B" },
  ];
  const PT_LEAF_NAMES = ["Commitment prefix, veriq:v1:ml-dsa-44", "Public key, 1,312 bytes", "Message digest, 32 bytes", "Signature, 2,420 bytes"];
  const PT_LEAF_PATHS = ["M12.5 77 V66 H25 V58", "M37.5 77 V66 H25 V58", "M62.5 77 V66 H75 V58", "M87.5 77 V66 H75 V58"];
  const PT_BRANCH_PATHS = ["M25 42 V32 H50 V24", "M75 42 V32 H50 V24"];

  const timing = (at, duration, steps) =>
    [`--at: ${at}ms`, duration !== undefined ? `--duration: ${duration}ms` : "", steps !== undefined ? `--steps: ${steps}` : ""].filter(Boolean).join("; ");

  function ptData(fields, className = "") {
    return `<dl class="pt-data ${className}">${fields
      .map(({ label, value, at, tone, type }) => {
        const cls = type || at === undefined ? "" : ' class="pt-reveal"';
        const toneAttr = tone ? ` data-tone="${tone}"` : "";
        const style = at === undefined ? "" : ` style="${timing(at)}"`;
        const dd = type ? `<dd class="pt-type" style="${timing(at ?? 0, 330, value.length)}">` : "<dd>";
        return `<div${cls}${toneAttr}${style}><dt>${label}</dt>${dd}${tone ? '<i aria-hidden="true"></i>' : ""}${value}</dd></div>`;
      })
      .join("")}</dl>`;
  }
  const ptStatus = (at, done) =>
    `<span class="pt-status" aria-hidden="true"><span class="pt-status-active" style="${timing(at, done - at)}">Running</span><span class="pt-status-done" style="${timing(done)}">Done</span></span>`;

  const PT_SCENES = {
    Identity: () =>
      `<div class="pt-main"><div class="pt-workspace"><h5>Key generation sample</h5><table class="pt-chains" aria-label="Six illustrative rows of sampled key coefficients"><thead><tr><th scope="col">Row</th><th scope="col">Coefficient sampling</th><th scope="col">Output</th></tr></thead><tbody>${PT_HASHES.map((hash, c) => {
        const start = 1840 + 190 * c;
        const blocks = Array.from({ length: 14 }, (_, i) => `<i style="${timing(start + 43 * i, 240)}"></i>`).join("");
        return `<tr class="pt-reveal" style="${timing(920 + 110 * c)}"><th scope="row">c0${c}</th><td><span class="pt-blocks" aria-hidden="true">${blocks}</span></td><td><span class="pt-type" style="${timing(start + 610, 310, hash.length)}">${hash}</span></td></tr>`;
      }).join("")}</tbody></table></div><div class="pt-meta"><h5>Parameters</h5>${ptData([
        { label: "Scheme", value: "ML-DSA-44 (FIPS 204)" },
        { label: "Key generation", value: "In this browser" },
        { label: "Public key", value: "1,312 bytes" },
        { label: "Authorization", value: "Independent key material" },
        { label: "Public commitment", value: PT_COMMITMENT, at: 3900, type: true },
      ])}</div></div>`,
    Wallet: () =>
      `<div class="pt-main"><div class="pt-workspace"><h5>Account association</h5><div class="pt-wallet"><div class="pt-account"><h6>EVM account</h6>${ptData([
        { label: "Sample address", value: PT_SAMPLE_ADDRESS, at: 1100, type: true },
        { label: "Network", value: "Robinhood Chain", at: 1450 },
        { label: "Account type", value: "Standard wallet", at: 1600 },
        { label: "Registry link", value: "Registered", at: 4950, tone: "done" },
      ])}</div><div class="pt-association" role="img" aria-label="Account associated with independent ${SHORT} Identity"><i style="${timing(2220, 670)}"></i></div><div class="pt-account"><h6>${SHORT} Identity</h6>${ptData([
        { label: "Public commitment", value: "8f21...a90c", at: 1840, type: true },
        { label: "Scheme", value: "ML-DSA-44", at: 2230 },
        { label: "Association", value: "Linked on-chain", at: 2920, tone: "done" },
        { label: "Authorization", value: "Independent", at: 3590 },
      ])}</div></div></div><div class="pt-meta"><h5>Configuration</h5>${ptData([
        { label: "Association type", value: "Account linked to identity" },
        { label: "Wallet signatures", value: "ECDSA secp256k1" },
        { label: "Identity key storage", value: "Local", at: 4630 },
      ])}</div></div>`,
    Vault: () =>
      `<div class="pt-main"><div class="pt-workspace"><h5>Withdrawal authorization pipeline</h5><ol class="pt-pipeline" aria-label="Sample request, post-quantum signature, verification, and vault checks">${PT_STAGES.map(({ name, value }, d) => {
        const at = PT_TIMES[d];
        const done = PT_TIMES[d + 1] ?? 5500;
        const conduit = d < PT_STAGES.length - 1 ? `<span class="pt-conduit" aria-hidden="true"><i style="${timing(done - 350, 350)}"></i></span>` : "";
        return `<li><div class="pt-stage" style="${timing(at, done - at)}"><h6>${name}</h6><span class="pt-reveal" style="${timing(d === 3 ? 5160 : at + 120)}">${value}</span>${ptStatus(at, done)}</div>${conduit}</li>`;
      }).join("")}</ol></div><div class="pt-meta"><h5>Request context</h5>${ptData([
        { label: "Asset type", value: "ETH / ERC-20" },
        { label: "Operation", value: "Withdrawal request" },
        { label: "Authorization", value: "ML-DSA-44 signature" },
        { label: "Policy", value: "Independent authorization" },
        { label: "Proof", value: "Illustrative signature" },
      ])}</div></div>`,
    Scanner: () =>
      `<div class="pt-main"><div class="pt-workspace"><div class="pt-scan-head"><h5>Sample wallet inspection</h5><code class="pt-type" style="${timing(900, 360, PT_SAMPLE_ADDRESS.length)}">${PT_SAMPLE_ADDRESS}</code></div><div class="pt-scan-track" aria-hidden="true"><i style="${timing(1040, 4050)}"></i></div>${ptData(
        [
          { label: "Account classification", value: "Standard wallet", at: 1340 },
          { label: "Signature algorithm", value: "ECDSA secp256k1", at: 2090 },
          { label: "Public key exposure", value: "Exposed", at: 3600, tone: "exposure" },
          { label: "Post-quantum authorization", value: "Not detected", at: 4720, tone: "exposure" },
          { label: "Account inspection", value: "Completed", at: 5150, tone: "done" },
        ],
        "pt-findings",
      )}</div><div class="pt-meta"><h5>Inspection scope</h5>${ptData([
        { label: "Network", value: "Robinhood Chain" },
        { label: "Account source", value: "Example address" },
        { label: "Inspected data", value: "Signature scheme and public key" },
      ])}</div></div>`,
    Verify: (state) => {
      const leaf = state.hover ?? state.leaf;
      const branch = Math.floor(leaf / 2);
      return `<div class="pt-main"><div class="pt-workspace"><h5>Proof check</h5><div class="pt-tree" role="group" aria-label="Select an input to trace how it is checked"><svg class="pt-tree-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${PT_LEAF_PATHS.map((d) => `<path d="${d}"></path>`).join("")}${PT_BRANCH_PATHS.map((d) => `<path d="${d}"></path>`).join("")}<path class="pt-trace" d="${PT_LEAF_PATHS[leaf]}" style="${timing(1680, 660)}"></path><path class="pt-trace" d="${PT_BRANCH_PATHS[branch]}" style="${timing(2480, 700)}"></path></svg><div class="pt-tree-root pt-reveal" style="${timing(3060)}"><span>Identity proof</span><b>Accepted</b></div><div class="pt-tree-branches">${[["Commitment", "8f21…a90c"], ["Signature", "Valid"]].map(([n, h], c) => `<div class="pt-node pt-reveal" data-path="${branch === c}" style="${timing(2290 + 150 * c)}"><span>${n}</span><b>${h}</b></div>`).join("")}</div><div class="pt-tree-leaves">${PT_LEAVES.map((l, e) => `<button type="button" class="pt-node pt-reveal" data-leaf="${e}" data-path="${leaf === e}" aria-label="${PT_LEAF_NAMES[e]}" aria-pressed="${state.leaf === e}" style="${timing(1050 + 120 * e)}"><span>${l.label}</span><b>${l.value}</b></button>`).join("")}</div></div></div><div class="pt-meta"><h5>Commitment comparison</h5>${ptData([
        { label: "Proof type", value: "ML-DSA-44" },
        { label: "Signature", value: "Sample data" },
        { label: "Registered commitment", value: PT_COMMITMENT, at: 3570, type: true },
        { label: "Computed commitment", value: PT_COMMITMENT, at: 4060, type: true },
      ])}</div></div>`;
    },
  };

  function ptSceneInner(name, state) {
    const { command, steps, result } = PT_ENGINES[name];
    const workflow = steps
      .map((step, c) => {
        const done = PT_TIMES[c + 1] ?? 5500;
        return `<li><div class="pt-step-heading"><span class="pt-step-number" aria-hidden="true">0${c + 1}</span>${ptStatus(PT_TIMES[c], done)}</div><span>${step}</span></li>`;
      })
      .join("");
    return `<div class="pt-command"><code><span>${HANDLE}@security:~$</span> <b class="pt-type" style="${timing(160, 650, command.length)}">${command}</b></code></div>${PT_SCENES[name](state)}<ol class="pt-workflow" aria-label="Illustrative workflow steps">${workflow}</ol><div class="pt-result"><span>Output</span><strong class="pt-reveal" style="${timing(5500)}"><i aria-hidden="true"></i>${result}</strong></div>`;
  }

  function mountProductDemo(figure, name) {
    const reduced = reducedMotion.matches;
    figure.innerHTML = `<div class="pt" data-playing="false" data-product="${name}" role="group" aria-label="${SHORT} ${name} demonstration"><div class="pt-header"><h4><i aria-hidden="true"></i>${PT_ENGINES[name].engine}</h4><button type="button" class="pt-replay" aria-label="Replay product workflow"${reduced ? " hidden" : ""}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 7a5 5 0 1 1 1.4 4.5M3 3v4h4"></path></svg><span>Replay</span></button></div><div class="pt-scene"></div><div class="pt-caption">Illustrative product workflow</div></div>`;
    const root = figure.firstElementChild;
    const state = { run: 0, leaf: 0, hover: null };
    const paint = () => {
      const current = root.querySelector(".pt-scene");
      const key = String(state.run);
      if (current.dataset.run === key) return morph(current, ptSceneInner(name, state));
      const scene = document.createElement("div");
      scene.className = "pt-scene";
      scene.dataset.run = key;
      scene.innerHTML = ptSceneInner(name, state);
      current.replaceWith(scene);
    };
    paint();

    let visible = false,
      hovering = false,
      timer,
      startedAt = 0,
      remaining = 9600;
    const halt = () => {
      if (timer === undefined) return;
      clearTimeout(timer);
      remaining = Math.max(0, remaining - (performance.now() - startedAt));
      timer = undefined;
    };
    const update = () => {
      const playing = visible && !document.hidden && !reducedMotion.matches;
      root.dataset.playing = String(playing);
      root.querySelector(".pt-replay").hidden = reducedMotion.matches;
      if (!playing) return halt();
      if (remaining === 0) return idleReplay();
      if (timer === undefined) {
        startedAt = performance.now();
        timer = setTimeout(expire, remaining);
      }
    };
    const replay = () => {
      halt();
      remaining = 9600;
      state.run++;
      paint();
      update();
    };
    const expire = () => {
      halt();
      remaining = 0;
      if (!hovering && !root.contains(document.activeElement)) replay();
    };
    const idleReplay = () => {
      if (remaining > 0 || hovering || root.contains(document.activeElement)) return;
      if (visible && !document.hidden && !reducedMotion.matches) replay();
    };
    root.querySelector(".pt-replay").addEventListener("click", replay);
    root.addEventListener("pointerenter", (e) => (hovering = e.pointerType === "mouse"));
    root.addEventListener("pointerleave", () => {
      hovering = false;
      idleReplay();
    });
    root.addEventListener("focusout", (e) => {
      if (!(e.relatedTarget instanceof Node && root.contains(e.relatedTarget))) queueMicrotask(idleReplay);
    });
    if (name === "Verify") {
      root.addEventListener("click", (e) => {
        const leaf = e.target.closest("[data-leaf]");
        if (!leaf) return;
        state.leaf = Number(leaf.dataset.leaf);
        paint();
      });
      root.addEventListener("pointerover", (e) => {
        const leaf = e.target.closest("[data-leaf]");
        const next = leaf ? Number(leaf.dataset.leaf) : null;
        if (next !== state.hover) {
          state.hover = next;
          paint();
        }
      });
      root.addEventListener("pointerleave", () => {
        if (state.hover !== null) {
          state.hover = null;
          paint();
        }
      });
    }
    const io = new IntersectionObserver(
      ([e]) => {
        visible = e.isIntersecting;
        update();
      },
      { threshold: 0.15 },
    );
    io.observe(root);
    const onVisibility = () => update();
    document.addEventListener("visibilitychange", onVisibility);
    reducedMotion.addEventListener("change", replay);
    return () => {
      halt();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      reducedMotion.removeEventListener("change", replay);
    };
  }

  function initProducts() {
    const section = document.querySelector(".product-section");
    if (!section) return;
    const figure = section.querySelector(".product-figure");
    const note = section.querySelector(".product-instrument > .instrument-bar span:last-child");
    const panel = section.querySelector(".product-body");
    const label = section.querySelector(".product-panel-label > span");
    const info = section.querySelector(".product-information");
    let index = 0,
      pending = null,
      dispose = () => {};
    const tabs = tablist(section.querySelector(".product-tabs"), { onSelect: (i) => select(i) });

    function show(i) {
      index = i;
      const p = PRODUCTS[i];
      tabs.set(i);
      panel.setAttribute("aria-labelledby", `products-tab-${i}`);
      if (note) note.textContent = `0${i + 1} / 0${PRODUCTS.length}`;
      if (label) label.textContent = `${SHORT} ${p.name}`;
      const old = info.querySelector(".product-copy");
      const copy = document.createElement("div");
      copy.className = "product-copy";
      copy.innerHTML = `<div class="text-mask"><h3>${p.lead}</h3></div><div class="text-mask"><p>${p.detail}</p></div><a class="research-link" href="${p.href}">Explore ${p.name}<span aria-hidden="true">↗</span></a>`;
      old ? old.replaceWith(copy) : info.append(copy);
      dispose();
      dispose = mountProductDemo(figure, p.name);
    }
    function select(i) {
      if (pending) {
        pending.index = i;
        return;
      }
      if (i === index) return;
      if (document.hidden || reducedMotion.matches) return show(i);
      figure.dataset.switching = "true";
      const animation = figure.animate([{ clipPath: "inset(0)" }, { clipPath: "inset(0 0 100% 0)" }], { duration: 105, easing: "ease-in" });
      const job = { index: i, animation };
      pending = job;
      animation.finished.then(
        () => {
          if (pending !== job) return;
          pending = null;
          delete figure.dataset.switching;
          show(job.index);
        },
        () => {},
      );
    }
    const [prev, next] = section.querySelectorAll(".step-controls button");
    const step = (d) => select(((pending?.index ?? index) + d + PRODUCTS.length) % PRODUCTS.length);
    prev?.addEventListener("click", () => step(-1));
    next?.addEventListener("click", () => step(1));
    show(0);
  }

  /* =====================================================================
     Protocol architecture — exploded assembly (canvas port of the WebGL view)
     ===================================================================== */
  const ARCH_LAYERS = [
    { name: "Identity Layer", drawing: "Key structure", detail: "An ML-DSA-44 key generated in the browser is the identity; the registry records its SHA-256 commitment." },
    { name: "Authorization Layer", drawing: "Signature plane", detail: "ML-DSA-44 signatures over exact action digests authorize transfers, withdrawals and proofs." },
    { name: "Asset Layer", drawing: "Asset containment", detail: "The vault holds ETH and ERC-20 tokens that only the identity's signature can withdraw." },
    { name: "Verification Layer", drawing: "Proof topology", detail: "Anyone can check the signatures and proofs, on-chain or in the browser." },
    { name: "Robinhood Chain Layer", drawing: "Settlement mesh", detail: "Robinhood Chain, an EVM network, executes and settles the registry and vault contracts." },
  ];
  const range = (n, f) => Array.from({ length: n }, (_, c) => f(c));
  const archCircle = (r, n = 36, y = 0, phase = 0) =>
    range(n + 1, (b) => {
      const a = phase + (b / n) * TAU;
      return [Math.cos(a) * r, y, Math.sin(a) * r];
    });
  const archSquare = (a, y = 0) => [[-a, y, -a], [a, y, -a], [a, y, a], [-a, y, a], [-a, y, -a]];
  const archGrid = (a, n, y = 0) =>
    range(n + 1, (b) => {
      const e = -a + (b / n) * a * 2;
      return [[[e, y, -a], [e, y, a]], [[-a, y, e], [a, y, e]]];
    }).flat();
  const ARCH_DOTS = range(5, (a) => range(5, (b) => [0.58 * b - 1.16, 0.04, 0.58 * a - 1.16])).flat();
  const ARCH_ROOT = [0, 0.14, -0.93];
  const ARCH_BRANCH = [[-0.68, 0.08, -0.24], [0.68, 0.08, -0.24]];
  const ARCH_LEAF = [[-1.02, 0, 0.64], [-0.34, 0, 0.64], [0.34, 0, 0.64], [1.02, 0, 0.64]];
  const ARCH_GEOMETRY = [
    {
      structure: [archCircle(1.25), archCircle(1.38, 8), ...range(12, (a) => [archCircle(1.25, 12)[a], [0, 0.27, 0]])],
      detail: [archCircle(0.57, 6, 0.12), archCircle(0.96, 6, 0.02), archCircle(0.13, 4, 0.27)],
    },
    {
      structure: [...archGrid(1.12, 9), archSquare(1.31)],
      detail: [archSquare(0.91, 0.15), [[-1.1, 0.22, -0.48], [0.25, 0.22, -0.48], [0.25, 0.22, 0.48], [1.1, 0.22, 0.48]], archCircle(0.75, 4, 0.26)],
    },
    {
      structure: [archSquare(1.31), archSquare(1.31, 0.26), archSquare(1.02, 0.14), ...range(4, (a) => [archSquare(1.31)[a], archSquare(1.31, 0.26)[a]])],
      detail: [archSquare(0.78, 0.36), archSquare(0.42, 0.42), ...range(4, (a) => [archSquare(1.02, 0.14)[a], archSquare(0.42, 0.42)[a]])],
    },
    {
      structure: [archSquare(1.26), ...ARCH_BRANCH.map((a) => [ARCH_ROOT, a]), ...ARCH_LEAF.map((a, b) => [ARCH_BRANCH[Math.floor(b / 2)], a])],
      detail: [
        archCircle(0.16, 4, 0.15).map(([a, b, c]) => [a + ARCH_ROOT[0], b, c + ARCH_ROOT[2]]),
        ...ARCH_LEAF.map(([a, b, d]) => archCircle(0.12, 4, 0.08).map(([c, e, f]) => [a + c, e + b, d + f])),
      ],
    },
    {
      structure: [...archGrid(1.38, 8), archSquare(1.49)],
      detail: [
        ...ARCH_DOTS.map(([a, b, d]) => archCircle(0.049, 4, b).map(([x, y, z]) => [a + x, y, d + z])),
        [[-1.16, 0.06, -1.16], [0, 0.06, -1.16], [0, 0.06, 0], [1.16, 0.06, 0], [1.16, 0.06, 1.16]],
      ],
    },
  ];
  const ARCH_CORNERS = [[-1.25, 0, -1.25], [1.25, 0, -1.25], [1.25, 0, 1.25], [-1.25, 0, 1.25]];
  const archLift = (a, b) => (2 - a) * (0.27 + 0.85 * b);
  /* polylines → flat segment list [x1,y1,z1,x2,y2,z2, ...] */
  const archSegments = (lines) => lines.flatMap((line) => line.slice(1).flatMap((p, c) => [...line[c], ...p]));
  const ARCH_MESH = ARCH_GEOMETRY.map(({ structure, detail }) => ({ wire: archSegments(structure), marks: archSegments(detail) }));
  const ARCH_GUIDES = archSegments(ARCH_CORNERS.map(([a, , b]) => [[a, -1, b], [a, 1, b]]));

  function mountArchitecture(stage, onSelect) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    canvas.setAttribute("aria-hidden", "true");
    stage.append(canvas);
    const reduced = reducedMotion;
    let ratio = 1,
      lineWidth = 1,
      width = 0,
      height = 0,
      extent = 3.22,
      ink = "#000",
      visible = false,
      stopScroll,
      selected = -1,
      scroll = 0,
      progress = 0,
      rotation = 0,
      rotationTarget = 0,
      tilt = 0,
      tiltTarget = 0,
      frame = 0,
      last = 0;
    const wireAlpha = ARCH_MESH.map(() => 1);
    const markAlpha = ARCH_MESH.map(() => 1);
    let camera = null;

    function basis() {
      const px = 6.9 - 0.8 * progress,
        py = 5.25 + tilt - 0.85 * progress,
        pz = 8.5;
      let zx = px,
        zy = py + 0.035,
        zz = pz;
      const zl = Math.hypot(zx, zy, zz);
      zx /= zl;
      zy /= zl;
      zz /= zl;
      let xx = zz,
        xz = -zx;
      const xl = Math.hypot(xx, xz);
      xx /= xl;
      xz /= xl;
      /* y = z × x */
      const yx = zy * xz,
        yy = zz * xx - zx * xz,
        yz = -zy * xx;
      return { px, py, pz, xx, xz, yx, yy, yz, zx, zy, zz };
    }

    function strokeSegments(list, alpha, offsetX, offsetY, scaleY, cos, sin, cam, scale) {
      if (alpha <= 0.001) return;
      ctx.globalAlpha = alpha;
      const cx = width / 2,
        cy = height / 2;
      for (let i = 0; i < list.length; i += 6) {
        ctx.beginPath();
        for (let k = 0; k < 6; k += 3) {
          const lx = list[i + k] + offsetX,
            ly = list[i + k + 1] * scaleY + offsetY,
            lz = list[i + k + 2];
          const wx = lx * cos + lz * sin - cam.px,
            wy = ly - cam.py,
            wz = -lx * sin + lz * cos - cam.pz;
          const vx = wx * cam.xx + wz * cam.xz,
            vy = wx * cam.yx + wy * cam.yy + wz * cam.yz;
          const sx = cx + vx * scale,
            sy = cy - vy * scale;
          k ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy);
        }
        ctx.stroke();
      }
    }

    function render() {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (!width || !height) return;
      const cam = (camera = basis());
      const theta = rotation - 0.08 * progress;
      const cos = Math.cos(theta),
        sin = Math.sin(theta);
      const scale = height / (2 * extent);
      ctx.strokeStyle = ink;
      ctx.lineWidth = lineWidth;
      ctx.lineCap = "butt";
      strokeSegments(ARCH_GUIDES, 0.17 + 0.15 * progress, 0, 0, archLift(0, progress), cos, sin, cam, scale);
      ARCH_MESH.forEach(({ wire, marks }, e) => {
        const ox = selected === e ? 0.16 : 0;
        const oy = archLift(e, progress);
        strokeSegments(wire, wireAlpha[e], ox, oy, 1, cos, sin, cam, scale);
        strokeSegments(marks, markAlpha[e], ox, oy, 1, cos, sin, cam, scale);
      });
      ctx.globalAlpha = 1;
    }

    function tick(now) {
      frame = 0;
      const dt = last ? Math.min(60, now - last) : 16;
      last = now;
      const still = reduced.matches;
      const k = still ? 1 : 1 - Math.exp(-dt / 105);
      const d = still ? 1 : selected < 0 ? scroll : 1;
      const e = still ? 0 : rotationTarget + (selected < 0 ? 0 : (selected - 2) * 0.028);
      progress += (d - progress) * k;
      rotation += (e - rotation) * k;
      tilt += ((still ? 0 : tiltTarget) - tilt) * k;
      let moving = Math.abs(d - progress) + Math.abs(e - rotation) > 0.002;
      ARCH_MESH.forEach((_, i) => {
        const on = selected < 0 || selected === i;
        const w = on ? 0.78 : 0.16,
          m = on ? 0.98 : 0.19;
        wireAlpha[i] += (w - wireAlpha[i]) * k;
        markAlpha[i] += (m - markAlpha[i]) * k;
        moving ||= Math.abs(w - wireAlpha[i]) > 0.004;
      });
      render();
      if (moving || (Math.abs(tiltTarget - tilt) > 0.006 && !still)) schedule();
      else last = 0;
    }
    function schedule() {
      if (frame || !visible || document.hidden) return;
      frame = requestAnimationFrame(tick);
    }
    function resize() {
      const { clientWidth: w, clientHeight: h } = stage;
      if (!w || !h) return;
      // Lines keep the thickness they had at the original density (1.2× touch,
      // 1.65× desktop) while the canvas itself uses the screen's full density.
      const base = Math.min(devicePixelRatio || 1, matchMedia("(pointer: coarse)").matches ? 1.2 : 1.65);
      ratio = hdRatio(w, h, 6e6);
      lineWidth = Math.max(1, ratio / base);
      const aspect = w / h;
      extent = Math.max(3.22, 2.58 / aspect);
      width = Math.round(w * ratio);
      height = Math.round(h * ratio);
      canvas.width = width;
      canvas.height = height;
      render();
      schedule();
    }
    function color() {
      ink = getComputedStyle(stage).getPropertyValue("--ink").trim() || "#000";
      render();
      schedule();
    }
    function pointerNdc(e) {
      const r = stage.getBoundingClientRect();
      return [((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2];
    }
    function move(e) {
      if (e.pointerType === "touch" || reduced.matches) return;
      const [x, y] = pointerNdc(e);
      rotationTarget = 0.115 * x;
      tiltTarget = 0.4 * y;
      schedule();
    }
    function leave() {
      rotationTarget = tiltTarget = 0;
      schedule();
    }
    function pick(e) {
      const cam = camera || basis();
      const [nx, ny] = pointerNdc(e);
      const aspect = width / height || 1;
      const vx = nx * extent * aspect,
        vy = ny * extent;
      const ox = cam.px + cam.xx * vx + cam.yx * vy,
        oy = cam.py + cam.yy * vy,
        oz = cam.pz + cam.xz * vx + cam.yz * vy;
      const dx = -cam.zx,
        dy = -cam.zy,
        dz = -cam.zz;
      const theta = rotation - 0.08 * progress;
      const cos = Math.cos(theta),
        sin = Math.sin(theta);
      let best = -1,
        bestT = Infinity;
      ARCH_MESH.forEach((_, i) => {
        const planeY = archLift(i, progress);
        if (!dy) return;
        const t = (planeY - oy) / dy;
        if (t < 0.1 || t > 45 || t >= bestT) return;
        const qx = ox + dx * t,
          qz = oz + dz * t;
        const lx = qx * cos - qz * sin - (selected === i ? 0.16 : 0),
          lz = qx * sin + qz * cos;
        if (Math.abs(lx) <= 1.4 && Math.abs(lz) <= 1.4) {
          best = i;
          bestT = t;
        }
      });
      if (best >= 0) onSelect(best);
    }
    function visibility() {
      if (document.hidden) {
        cancelAnimationFrame(frame);
        frame = 0;
        last = 0;
      } else schedule();
    }
    const ro = new ResizeObserver(resize);
    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible && !stopScroll) {
        stopScroll = observeRect(stage, (r) => {
          scroll = clamp((0.9 * innerHeight - r.top) / (0.67 * Math.min(r.height, innerHeight)), 0, 1);
          schedule();
        });
        schedule();
      } else if (!visible) {
        cancelAnimationFrame(frame);
        frame = 0;
        last = 0;
        stopScroll?.();
        stopScroll = undefined;
      }
    });
    ro.observe(stage);
    io.observe(stage);
    stage.addEventListener("pointermove", move, { passive: true });
    stage.addEventListener("pointerleave", leave);
    stage.addEventListener("pointerup", pick);
    window.addEventListener(THEME_EVENT, color);
    document.addEventListener("visibilitychange", visibility);
    reduced.addEventListener("change", schedule);
    resize();
    color();
    return {
      select(i) {
        selected = i;
        schedule();
      },
    };
  }

  function initArchitecture() {
    const section = document.querySelector(".architecture-section");
    if (!section) return;
    const stage = section.querySelector(".architecture-stage");
    const note = section.querySelector(".architecture-instrument > .instrument-bar span:last-child");
    const panel = section.querySelector(".architecture-panel");
    const buttons = [...section.querySelectorAll(".layer-controls button")];
    let selected = -1,
      view = null;

    function select(i) {
      if (i === selected) return;
      selected = i;
      const layer = ARCH_LAYERS[i];
      if (note) note.textContent = layer ? layer.drawing : "System overview";
      buttons.forEach((b, k) => b.setAttribute("aria-pressed", String(k === 0 ? i < 0 : i === k - 1)));
      const copy = document.createElement("div");
      copy.className = "architecture-copy";
      copy.setAttribute("aria-live", "polite");
      copy.innerHTML = `<div class="text-mask"><h3>${layer ? layer.name : "From identity to settlement."}</h3></div><p>${layer ? layer.detail : `Select a layer to see its role in the ${esc(BRAND)} architecture.`}</p>`;
      panel.querySelector(".architecture-copy").replaceWith(copy);
      stage.querySelectorAll(".architecture-svg-layer").forEach((g, k) => g.setAttribute("data-selected", String(i < 0 || i === k)));
      view?.select(i);
    }
    buttons.forEach((b, k) => b.addEventListener("click", () => select(k - 1)));
    stage.addEventListener("click", (e) => {
      const g = e.target.closest?.(".architecture-svg-layer");
      if (g) select([...stage.querySelectorAll(".architecture-svg-layer")].indexOf(g));
    });
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        io.disconnect();
        const svg = stage.querySelector(".architecture-svg");
        view = mountArchitecture(stage, select);
        if (view) {
          svg?.remove();
          view.select(selected);
        }
      },
      { rootMargin: "180px" },
    );
    io.observe(stage);
  }

  /* =====================================================================
     Cryptographic workbench
     ===================================================================== */
  const WB_ALGORITHMS = [
    {
      id: "ecdsa",
      name: "secp256k1",
      subtitle: "ECDSA over the secp256k1 curve",
      description: "The elliptic-curve signature scheme every standard EVM wallet uses to authorize transactions on Robinhood Chain and Ethereum.",
      family: "Elliptic curve",
      approach: "Classical",
      publicKey: 33,
      signature: 65,
      state: "Stateless",
      relevance:
        `The scheme ${SHORT} leaves in place: the wallet keeps signing with it, and the Scanner checks whether its public key is already exposed. Sufficiently capable future quantum computers would threaten its underlying security assumptions.`,
      standard: "SEC 2 · secp256k1",
      source: "https://www.secg.org/sec2-v2.pdf",
      command: "inspect --scheme secp256k1",
      operations: ["Load message", "Read public key", "Read signature", "Compare signature"],
      result: "Signature matched",
      initial: 0,
    },
    {
      id: "wots-plus",
      name: "WOTS+",
      subtitle: "Winternitz One-Time Signature Plus",
      description: "A hash-based signature primitive that constructs digital signatures through sequential hash chains. Each WOTS+ signing key must be used only once.",
      family: "Hash-based",
      approach: "Post-quantum",
      state: "One-time key",
      detail: ["Foundation", "Hash chains"],
      relevance: `Shown for comparison. ${SHORT} does not use it: each WOTS+ key may sign only once.`,
      standard: "RFC 8391",
      source: "https://www.rfc-editor.org/rfc/rfc8391",
      command: "construct --scheme wots-plus",
      operations: ["Initialize sample chains", "Select signature fragments", "Continue hash chains", "Compare endpoints"],
      result: "Commitment reconstructed",
      initial: 0,
    },
    {
      id: "xmss",
      name: "XMSS",
      subtitle: "eXtended Merkle Signature Scheme",
      description: "A stateful hash-based signature scheme that combines one-time signatures with Merkle-tree authentication.",
      family: "Hash-based",
      approach: "Post-quantum",
      state: "Stateful",
      detail: ["Key structure", "Merkle tree"],
      relevance: `Shown for comparison. ${SHORT} does not use it: the signer must track which one-time keys are spent.`,
      standard: "RFC 8391",
      source: "https://www.rfc-editor.org/rfc/rfc8391",
      command: "verify --scheme xmss",
      operations: ["Select a sample leaf", "Read one-time fragment", "Build authentication path", "Compare public root"],
      result: "Root matched",
      initial: 2,
    },
    {
      id: "ml-dsa",
      name: "ML-DSA",
      subtitle: "Module-Lattice-Based Digital Signature Algorithm",
      description: "A standardized post-quantum digital signature scheme based on module-lattice cryptographic assumptions.",
      family: "Module-lattice-based",
      approach: "Post-quantum",
      state: "Stateless",
      parameter: "ML-DSA-44",
      publicKey: 1312,
      signature: 2420,
      relevance: `The scheme ${SHORT} uses. Keys sign in the browser, and the ${SHORT} contracts verify the signatures on-chain.`,
      standard: "FIPS 204",
      source: "https://csrc.nist.gov/pubs/fips/204/final",
      command: "inspect --scheme ml-dsa",
      operations: ["Load ML-DSA-44", "Reveal operand groups", "Read sample signature", "Compare sample relation"],
      result: "Sample verification complete",
      initial: 5,
    },
    {
      id: "slh-dsa",
      name: "SLH-DSA",
      subtitle: "Stateless Hash-Based Digital Signature Algorithm",
      description: "A standardized post-quantum signature scheme built from hash-based constructions without persistent one-time signing-key state.",
      family: "Hash-based",
      approach: "Post-quantum",
      state: "Stateless",
      parameter: "SLH-DSA-SHA2-128s",
      publicKey: 32,
      signature: 7856,
      relevance: `Shown for comparison. ${SHORT} does not use it: its signatures are about three times the size of ML-DSA-44's.`,
      standard: "FIPS 205",
      source: "https://csrc.nist.gov/pubs/fips/205/final",
      command: "inspect --scheme slh-dsa",
      operations: ["Load sample digest", "Read FORS path", "Traverse hypertree layers", "Compare public commitment"],
      result: "Hierarchical proof matched",
      initial: 1,
    },
  ];
  const wbNumber = new Intl.NumberFormat("en-US");
  const wbBytes = (n) => `${wbNumber.format(n)} bytes`;
  const wbStep = (p, a, b, n) => Math.max(0, Math.min(n, Math.floor(((p - a) * n) / (b - a))));
  const wbInspect = (cls, label, selected, index, inner) =>
    `<button type="button" class="${cls}" aria-label="${esc(label)}" aria-pressed="${selected}" data-inspect="${index}">${inner}</button>`;
  const wbReadout = (label, text) => `<p class="wb-readout"><strong>${label}</strong><span>${text}</span></p>`;
  const wbHeading = (a, b) => `<div class="wb-data-heading"><span>${a}</span><span>${b}</span></div>`;

  const WB_BYTE_GROUPS = [
    {
      title: "Message",
      size: "Fixed sample",
      sample: Array.from(`${SHORT}-01`.padEnd(8, " ").slice(0, 8), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")),
      explain: `The signed payload. These bytes show the fixed sample message ${esc(SHORT)}-01.`,
    },
    { title: "Public key", size: "33 bytes", sample: ["02", "8c", "25", "db", "74", "61", "f2", "96"], explain: "The compressed public key. An EVM address is the last 20 bytes of the Keccak-256 hash of the uncompressed key." },
    { title: "Signature", size: "65 bytes", sample: ["e7", "b1", "80", "6e", "3d", "94", "c8", "7a"], explain: "Illustrative signature prefix. An EVM signature is r and s (32 bytes each) plus a 1-byte recovery id v." },
  ];
  const WB_CHAINS = [
    [10, "4af19db7"],
    [7, "b5f37c04"],
    [9, "60c1d9a2"],
    [5, "2ae5806c"],
    [3, "7f310e9a"],
    [6, "c6db1a83"],
  ];
  const WB_MATRIX = [
    [17, -4, 8, 21],
    [2, 13, -7, 6],
    [-9, 4, 15, 3],
    [10, 7, -2, 11],
  ];
  const WB_VECTOR = [-2, 1, 0, 3];
  const WB_FIELDS = ["z", "c̃", "h"];
  const WB_LAYERS = [
    { title: "Message digest", values: ["M′", "IDX", "LEAF", "R"], note: "The digest provides inputs for selecting the sample paths below." },
    { title: "FORS", values: ["F₀", "F₁", "F₂", "PK"], note: "The illustrated FORS branches combine into a commitment for the hypertree." },
    { title: "Lower hypertree", values: ["OTS", "H₀", "H₁", "ROOT"], note: "A sample one-time signature and authentication path connect to a subtree root." },
    { title: "Upper hypertree", values: ["ROOT", "OTS", "PATH", "TOP"], note: "Further subtree layers carry verification toward the top of the hypertree." },
    { title: "Public commitment", values: ["SEED", "ROOT", "CMP", "PK"], note: "The sample reconstructed root is compared with the public commitment." },
  ];

  const WB_SCREENS = {
    ecdsa(p, sel) {
      const groups = WB_BYTE_GROUPS.map(({ title, size, sample }, h) => {
        const n = wbStep(p, 0.12 + 0.18 * h, 0.3 + 0.18 * h, sample.length);
        const bytes = sample.map((v, c) => `<i data-state="${c < n ? "filled" : c === n && n > 0 ? "active" : "idle"}">${c < n ? v : "··"}</i>`).join("");
        return wbInspect(
          "wb-byte-group",
          `${title}, ${size}`,
          sel === h,
          h,
          `<span class="wb-byte-caption"><strong>${title}</strong> <small>${size}</small></span><span class="wb-bytes" aria-hidden="true">${bytes}${h > 0 ? '<span class="wb-ellipsis">…</span>' : ""}</span>`,
        );
      }).join("");
      return `${wbHeading("Signature inspector", "Public inputs")}<div class="wb-byte-groups">${groups}</div><div class="wb-association" data-linked="${p > 0.76}"><i></i><span>Message + public key + signature</span><i></i></div>${wbReadout(WB_BYTE_GROUPS[sel].title, WB_BYTE_GROUPS[sel].explain)}`;
    },
    "wots-plus"(p, sel) {
      const rows = WB_CHAINS.map(([digit, hex], g) => {
        const h = wbStep(p, 0.11 + 0.025 * g, 0.43 + 0.018 * g, digit + 1) + wbStep(p, 0.49 + 0.025 * g, 0.8 + (5 - g) * 0.018, 12 - digit - 1);
        const blocks = Array.from({ length: 12 }, (_, d) => `<i data-selected="${d === digit}" data-state="${d < h ? (d > digit ? "complete" : "filled") : d === h && p > 0.11 ? "active" : "idle"}"></i>`).join("");
        return wbInspect(
          "wb-chain-row",
          `Chain c0${g}, illustrative digit ${digit.toString(16)}`,
          sel === g,
          g,
          `<span>c0${g}</span><span>d=${digit.toString(16)}</span><span class="wb-chain-blocks" aria-hidden="true">${blocks}</span><span>${h === 12 ? hex : "--------"}</span>`,
        );
      }).join("");
      return `${wbHeading("Hash chain inspector", "Abbreviated sample")}<div class="wb-chain-row wb-chain-labels" aria-hidden="true"><span>Chain</span><span>Digit</span><span>Hash progression</span><span>Output</span></div><div class="wb-chains">${rows}</div>${wbReadout(`Chain c0${sel}`, `Digit ${WB_CHAINS[sel][0].toString(16)} selects a sample fragment. Verification continues toward the endpoint.`)}`;
    },
    xmss(p, sel) {
      const used = (b) => b === 0 || (b === 2 && p === 1);
      const label = (b) => (used(b) ? "Used" : b === 2 && p > 0.15 ? "Selected" : "Unused");
      const branch = Math.floor(sel / 2);
      const leafX = [50, 150, 250, 350][sel];
      const branchX = branch ? 300 : 100;
      const leaves = [0, 1, 2, 3].map((a) => wbInspect("wb-tree-node wb-tree-leaf", `Leaf L0${a}, ${label(a)}`, sel === a, a, `L0${a}`)).join("");
      const states = [0, 1, 2, 3].map((a) => `<span data-selected="${sel === a}">L0${a} · ${label(a)}</span>`).join("");
      return `${wbHeading("Authentication path", "Illustrative leaves")}<div class="wb-tree" data-root="${p >= 0.79}"><svg viewBox="0 0 400 180" preserveAspectRatio="none" aria-hidden="true"><path d="M200 30V60H100V90M200 60H300V90M100 90v30H50v30m50-30h50v30m150-60v30h-50v30m50-30h50v30"></path><path class="wb-tree-trace" data-on="${p > 0.42}" d="M${leafX} 150v-30H${branchX}V90"></path><path class="wb-tree-trace" data-on="${p > 0.64}" d="M${branchX} 90V60H200V30"></path></svg><span class="wb-tree-node wb-tree-root">Public root</span><span class="wb-tree-node wb-tree-branch" data-inspected="${branch === 0}">Hash A</span><span class="wb-tree-node wb-tree-branch" data-inspected="${branch === 1}">Hash B</span>${leaves}</div><div class="wb-leaf-states" aria-label="Sample key usage">${states}</div>${wbReadout(
        `Leaf L0${sel} · ${label(sel)}`,
        used(sel) ? "This illustrative one-time key is marked used to show why signers must track state." : "The highlighted branch shows how this leaf connects to the shared public root.",
      )}`;
    },
    "ml-dsa"(p, sel) {
      const row = Math.floor(sel / 4),
        col = sel % 4;
      const shown = wbStep(p, 0.18, 0.64, 16),
        vec = wbStep(p, 0.35, 0.62, 4),
        fields = wbStep(p, 0.62, 0.81, 3);
      const cells = WB_MATRIX.flatMap((r, c) =>
        r.map((v, i) => {
          const k = 4 * c + i;
          return wbInspect(`wb-matrix-cell${c === row || i === col ? " wb-matrix-region" : ""}`, `Matrix row ${c + 1}, column ${i + 1}: ${v}`, sel === k, k, k < shown ? v : "·");
        }),
      ).join("");
      const vector = WB_VECTOR.map((v, c) => `<i data-selected="${col === c}">${c < vec ? v : "·"}</i>`).join("");
      const sig = WB_FIELDS.map((v, d) => `<i data-selected="${fields > d}">${fields > d ? v : "·"}</i>`).join("");
      return `${wbHeading("Computational matrix", "ML-DSA-44")}<div class="wb-matrix" aria-label="Illustrative operands and signature fields"><div class="wb-matrix-part"><span>Sample matrix A</span><div class="wb-matrix-cells">${cells}</div></div><span class="wb-matrix-operator" aria-hidden="true">×</span><div class="wb-matrix-part"><span>Vector</span><div class="wb-vector">${vector}</div></div><div class="wb-matrix-part wb-signature-schema"><span>Signature fields</span><div class="wb-vector">${sig}</div></div></div>${wbReadout(
        `Row ${row + 1} · column ${col + 1}`,
        "This sample coefficient is aligned with a vector entry to illustrate operand indexing. The signature fields are a separate sample representation.",
      )}`;
    },
    "slh-dsa"(p, sel) {
      const f = wbStep(p, 0.09, 0.9, WB_LAYERS.length);
      const layers = WB_LAYERS.map(({ title, values }, h) =>
        wbInspect(
          "wb-hash-layer",
          title,
          sel === h,
          h,
          `<span class="wb-layer-indicator" data-state="${h < f ? "complete" : h === f && p > 0 ? "active" : "idle"}" aria-hidden="true"></span><span>${title}</span><span class="wb-layer-blocks" aria-hidden="true">${values.map((v, c) => `<i data-path="${c === 2}" data-arrived="${h < f}">${h < f ? v : "·"}</i>`).join("")}</span>`,
        ),
      ).join("");
      return `${wbHeading("Hierarchical hash inspector", "Abbreviated layers")}<div class="wb-hypertree">${layers}</div>${wbReadout(WB_LAYERS[sel].title, WB_LAYERS[sel].note)}`;
    },
  };

  function wbTerminalInner(alg, p, sel) {
    const complete = p === 1;
    const op = Math.min(alg.operations.length - 1, Math.floor(p * alg.operations.length));
    const typed = alg.command.slice(0, Math.floor(130 * p));
    return `<div class="wb-command"><code><span class="sr-only">${HANDLE}@lab:~$ ${alg.command}</span><span aria-hidden="true"><span class="wb-prompt">${HANDLE}@lab:~$</span> ${typed}<i></i></span></code></div><div class="wb-screen">${WB_SCREENS[alg.id](p, sel)}</div><div class="wb-output"><span>Output</span><strong><i aria-hidden="true"></i>${complete ? alg.result : p > 0 ? "Execution in progress" : "Awaiting execution"}</strong></div><div class="wb-tools"><div><span>Operation</span><strong>${complete ? "Complete" : alg.operations[op]}</strong></div><button type="button" data-replay><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3 7.2a5 5 0 1 1 .65 3.55M3 3.5v4h4" fill="none" stroke="currentColor" stroke-width="1.2"></path></svg>Replay</button></div>`;
  }

  function wbSpecHtml(a) {
    const rows = [
      ["Cryptographic family", a.family],
      ["Security approach", a.approach],
      ["Parameter set", a.parameter],
      ["Public key", a.publicKey && wbBytes(a.publicKey)],
      ["Signature", a.signature ? wbBytes(a.signature) : "Parameter-dependent"],
      [a.id === "wots-plus" ? "Key usage" : "Signer state", a.state],
      ...(a.detail ? [a.detail] : []),
    ]
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
      .join("");
    return `<div class="wb-spec-heading"><h3>${a.name}</h3><p>${a.subtitle}</p></div><p class="wb-spec-description">${a.description}</p><dl class="wb-spec-values">${rows}</dl><div class="wb-relevance"><h4>Relevance to ${esc(BRAND)}</h4><p>${a.relevance}</p></div><a class="research-link" href="${a.source}">${a.standard}<span aria-hidden="true">↗</span></a>`;
  }

  /* One terminal instance per algorithm, mirroring the keyed component of the original. */
  function mountTerminal(body, alg, isSuspended) {
    const term = document.createElement("div");
    term.className = "wb-terminal";
    term.dataset.algorithm = alg.id;
    const old = body.querySelector(".wb-terminal");
    old ? old.replaceWith(term) : body.prepend(term);

    let sel = alg.initial,
      progress = 0,
      playing = false,
      elapsed = 0,
      startedAt = 0,
      timer,
      seen = false,
      inView = false,
      dispose = () => {};

    const paint = () => {
      term.dataset.playing = String(playing);
      term.dataset.complete = String(progress === 1);
      morph(term, wbTerminalInner(alg, progress, sel));
    };
    const inspect = (i) => {
      if (i === sel) return;
      sel = i;
      paint();
    };
    term.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-inspect]");
      if (btn) return inspect(Number(btn.dataset.inspect));
      if (e.target.closest("[data-replay]")) restart();
    });
    term.addEventListener("focusin", (e) => {
      const btn = e.target.closest("[data-inspect]");
      if (btn) inspect(Number(btn.dataset.inspect));
    });
    term.addEventListener("pointerover", (e) => {
      if (e.pointerType !== "mouse") return;
      const btn = e.target.closest("[data-inspect]");
      if (btn && !(e.relatedTarget instanceof Node && btn.contains(e.relatedTarget))) inspect(Number(btn.dataset.inspect));
    });

    /* progress clock: 3600 ms run, ticking every 82 ms while visible */
    function start() {
      let stopped = false;
      elapsed = 0;
      const halt = () => {
        if (timer === undefined) return;
        clearTimeout(timer);
        elapsed = Math.min(3600, elapsed + performance.now() - startedAt);
        timer = undefined;
      };
      const update = () => {
        if (stopped) return;
        const reduced = reducedMotion.matches;
        const run = inView && !isSuspended() && !document.hidden && !reduced && elapsed < 3600;
        if (!run) halt();
        progress = reduced ? 1 : elapsed / 3600;
        playing = run;
        paint();
        if (run && timer === undefined) {
          startedAt = performance.now();
          timer = setTimeout(tick, Math.min(82, 3600 - elapsed));
        }
      };
      const tick = () => {
        halt();
        update();
      };
      const r = term.getBoundingClientRect();
      inView = seen && r.bottom > 0 && r.top < innerHeight;
      const io = new IntersectionObserver(
        ([entry]) => {
          inView = entry.isIntersecting;
          seen ||= inView;
          update();
        },
        { threshold: 0.15 },
      );
      io.observe(term);
      document.addEventListener("visibilitychange", update);
      reducedMotion.addEventListener("change", update);
      update();
      return {
        update,
        stop() {
          stopped = true;
          halt();
          io.disconnect();
          document.removeEventListener("visibilitychange", update);
          reducedMotion.removeEventListener("change", update);
        },
      };
    }
    let clock = start();
    function restart() {
      clock.stop();
      clock = start();
    }
    dispose = () => clock.stop();
    return {
      dispose,
      resume: () => clock.update(),
    };
  }

  function initWorkbench() {
    const instrument = document.querySelector(".lab-instrument");
    if (!instrument) return;
    const body = instrument.querySelector(".lab-body");
    const spec = body.querySelector(".wb-specification");
    const footprint = [...instrument.querySelectorAll(".wb-footprint button")];
    const footprintIndex = WB_ALGORITHMS.flatMap((a, i) => (a.signature ? [i] : []));
    let index = 0,
      pending = null,
      suspended = false,
      terminal = null;
    const tabs = tablist(instrument.querySelector(".lab-tabs"), { onSelect: (i) => select(i), orientation: "vertical" });

    function show(i) {
      index = i;
      const alg = WB_ALGORITHMS[i];
      tabs.set(i);
      body.setAttribute("aria-labelledby", `lab-tab-${i}`);
      footprint.forEach((b, k) => b.setAttribute("aria-pressed", String(footprintIndex[k] === i)));
      terminal?.dispose();
      terminal = mountTerminal(body, alg, () => suspended);
      const aside = document.createElement("aside");
      aside.className = "wb-specification";
      aside.setAttribute("aria-label", "Technical specification");
      aside.innerHTML = wbSpecHtml(alg);
      body.querySelector(".wb-specification").replaceWith(aside);
    }
    function setSuspended(v) {
      suspended = v;
      body.setAttribute("aria-busy", String(v));
      terminal?.resume();
    }
    function select(i) {
      if (pending) {
        pending.index = i;
        return;
      }
      if (i === index) return;
      const screen = body.querySelector(".wb-screen");
      if (!screen || document.hidden || reducedMotion.matches) return show(i);
      const animation = screen.animate([{ clipPath: "inset(0)" }, { clipPath: "inset(0 0 96% 0)" }], { duration: 95, easing: "ease-in" });
      const job = { index: i, animation };
      pending = job;
      setSuspended(true);
      animation.finished.then(
        () => {
          if (pending !== job) return;
          pending = null;
          suspended = false;
          body.setAttribute("aria-busy", "false");
          show(job.index);
        },
        () => {},
      );
    }
    footprint.forEach((b, k) => b.addEventListener("click", () => select(footprintIndex[k])));
    void spec;
    show(0);
  }

  function boot() {
    initHero();
    initHeadings();
    initQuantum();
    initProducts();
    initArchitecture();
    initWorkbench();
    initClosing();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
