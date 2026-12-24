import { useEffect, useRef } from "react";
import treeSourceImg from "./tree-source.jpg";
import treeSnowImg from "./tree-snow.webp";

/**
 * SnowTreePlate
 * Snow falls on the photographed field and settles on the grass and along the
 * branches. The settled snow is a layer baked from the photo itself
 * (scripts/bake-snow.py); a coarse coverage grid reveals it as it falls and
 * wipes it where a hand passes. What is wiped comes loose as powder, and the
 * powder gathers into a snowman standing where the visitor first touched the
 * field. Once finished, he parts under the hand and settles back.
 *
 * Drop this in as <SnowTreePlate />: it fills its nearest positioned ancestor.
 * All coordinates are fractions of the photo, so a resize loses nothing.
 */

const ASPECT = 3 / 4;
const HORIZON = 0.71;
const GRID_W = 48;
const GRID_H = 64;
const FLAKES = 230;
const GRAINS = 6400;
const SHADES = 12;

// Snowman, in units of his own scale: [radius, share of the grains]
const BALLS = [
  { r: 0.098, share: 0.5 },
  { r: 0.07, share: 0.3 },
  { r: 0.05, share: 0.2 },
];
const OVERLAP = 0.78; // how far each ball sits down into the one below

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const easeOutBack = (t) => 1 + 2.4 * (t - 1) ** 3 + 1.4 * (t - 1) ** 2;

// Powder shades, blue shadow to warm white
const PALETTE = Array.from({ length: SHADES }, (_, i) => {
  const t = i / (SHADES - 1);
  const mix = (a, b) => Math.round(a + (b - a) * t);
  return `rgb(${mix(104, 255)},${mix(120, 253)},${mix(150, 247)})`;
});

function makeGrains() {
  const grains = [];
  let start = 0;
  BALLS.forEach((ball, b) => {
    const count = Math.round(GRAINS * ball.share);
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = Math.sqrt(Math.random()) * (0.97 + Math.random() * 0.05);
      const dx = Math.cos(a) * d;
      const dy = Math.sin(a) * d;
      const dz = Math.sqrt(Math.max(0, 1 - d * d));
      const light = dx * -0.5 + dy * -0.62 + dz * 0.6;
      const shade = clamp(0.36 + light * 0.72 + (Math.random() - 0.5) * 0.16, 0, 1);
      grains.push({
        ball: b,
        dx,
        dy,
        shade: Math.round(shade * (SHADES - 1)),
        size: 0.75 + Math.random() * 0.6,
        state: 0, // 0 unused, 1 loose, 2 packed
        delay: 0,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
      });
    }
    ball.start = start;
    ball.count = count;
    start += count;
  });
  return grains;
}

export default function SnowTreePlate() {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const host = canvas.parentElement;
    const ctx = canvas.getContext("2d");
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    let raf = 0;
    let destroyed = false;
    let visible = false;
    let last = 0;

    // ---------- layout: cover the frame, like object-fit: cover ----------
    let W = 1;
    let H = 1;
    let ox = 0;
    let oy = 0;
    const layer = document.createElement("canvas"); // settled snow, masked
    const lctx = layer.getContext("2d");
    const scaled = document.createElement("canvas"); // the snow at display size
    let ticks = 0;

    function rescale() {
      if (!snow.complete || !snow.naturalWidth) return;
      scaled.width = canvas.width;
      scaled.height = canvas.height;
      const sctx = scaled.getContext("2d");
      sctx.imageSmoothingQuality = "high";
      sctx.drawImage(snow, ox * dpr, oy * dpr, W * dpr, H * dpr);
      ticks = 0;
    }

    function layout() {
      const w = host.clientWidth;
      const h = host.clientHeight;
      if (!w || !h) return;
      canvas.width = layer.width = Math.round(w * dpr);
      canvas.height = layer.height = Math.round(h * dpr);
      W = Math.max(w, h * ASPECT);
      H = W / ASPECT;
      ox = (w - W) / 2;
      oy = (h - H) / 2;
      rescale();
      if (still) draw(0);
    }

    // ---------- settled snow ----------
    const cover = new Float32Array(GRID_W * GRID_H).fill(still ? 1 : 0.68);
    const holds = new Float32Array(GRID_W * GRID_H); // how much snow can lie in a cell
    const mask = document.createElement("canvas");
    mask.width = GRID_W;
    mask.height = GRID_H;
    const mctx = mask.getContext("2d", { willReadFrequently: true });
    const maskPixels = mctx.createImageData(GRID_W, GRID_H);
    maskPixels.data.fill(255);

    const snow = new Image();
    snow.onload = () => {
      if (destroyed) return;
      mctx.drawImage(snow, 0, 0, GRID_W, GRID_H);
      const px = mctx.getImageData(0, 0, GRID_W, GRID_H).data;
      for (let i = 0; i < holds.length; i++) holds[i] = px[i * 4 + 3] / 255;
      rescale();
      if (still) draw(0);
    };
    snow.src = treeSnowImg;

    // Wipe a soft disc; returns how much snow came loose.
    function wipe(x, y, radius) {
      let loose = 0;
      const x0 = Math.max(0, Math.floor((x - radius) * GRID_W));
      const x1 = Math.min(GRID_W - 1, Math.ceil((x + radius) * GRID_W));
      const ry = radius * ASPECT;
      const y0 = Math.max(0, Math.floor((y - ry) * GRID_H));
      const y1 = Math.min(GRID_H - 1, Math.ceil((y + ry) * GRID_H));
      for (let gy = y0; gy <= y1; gy++) {
        for (let gx = x0; gx <= x1; gx++) {
          const d = Math.hypot((gx + 0.5) / GRID_W - x, ((gy + 0.5) / GRID_H - y) / ASPECT) / radius;
          if (d >= 1) continue;
          const i = gy * GRID_W + gx;
          const taken = cover[i] * (1 - d * d) * 0.4;
          cover[i] -= taken;
          loose += taken * holds[i];
        }
      }
      return loose;
    }

    // ---------- falling snow ----------
    const flakes = Array.from({ length: FLAKES }, () => {
      const z = Math.random() ** 1.6; // 0 far, 1 near
      return {
        z,
        x: Math.random(),
        y: Math.random(),
        land: HORIZON + 0.01 + z * 0.3,
        fall: 0.035 + z * 0.075 + Math.random() * 0.02,
        sway: 0.006 + Math.random() * 0.014,
        rate: 0.5 + Math.random() * 0.9,
        phase: Math.random() * 6.28,
        vx: 0,
        vy: 0,
      };
    });
    let wind = 0;

    // ---------- loose powder that just drops back ----------
    const puffs = [];
    function puff(x, y, vx, vy) {
      if (puffs.length > 420) puffs.shift();
      puffs.push({
        x: x + (Math.random() - 0.5) * 0.05,
        y: y + (Math.random() - 0.5) * 0.035,
        vx: vx * 0.35 + (Math.random() - 0.5) * 0.12,
        vy: vy * 0.25 - Math.random() * (y > HORIZON ? 0.2 : 0.03),
        land: Math.max(y, HORIZON) + Math.random() * 0.05,
        size: 0.7 + Math.random() * 1.1,
        life: 1,
      });
    }

    // ---------- the snowman ----------
    const grains = makeGrains();
    const site = { x: 0.3, y: 0.86, s: 1, set: false };
    let gathered = 0;
    let packed = [0, 0, 0];
    let dressed = 0; // seconds since the last grain packed

    if (still) {
      gathered = grains.length;
      packed = BALLS.map((b) => b.count);
      dressed = 10;
    }

    function choose(x, y) {
      site.set = true;
      if (y > HORIZON) {
        site.x = clamp(x, 0.2, 0.8);
        site.y = clamp(y + 0.03, 0.8, 0.94);
      }
      site.s = 0.85 + (site.y - 0.8) * 2.1; // nearer is larger
    }

    // Balls grow as they are rolled, each resting on the one below.
    // x and radius are fractions of width; y is a fraction of height.
    function ballsNow() {
      let base = site.y;
      return BALLS.map((ball, b) => {
        const share = packed[b] / ball.count;
        const r = ball.r * site.s * (0.4 + 0.6 * Math.sqrt(share));
        const cy = base - r * ASPECT * (b === 0 ? 0.92 : OVERLAP);
        base = cy - r * ASPECT * OVERLAP;
        return { x: site.x, y: cy, r };
      });
    }

    function gather(x, y, amount, vx, vy) {
      if (!site.set) choose(x, y);
      for (let i = 0; i < amount && gathered < grains.length; i++) {
        const g = grains[gathered++];
        g.state = 1;
        g.delay = 0.1 + Math.random() * 0.45;
        g.x = x + (Math.random() - 0.5) * 0.07;
        g.y = y + (Math.random() - 0.5) * 0.05;
        g.vx = vx * 0.4 + (Math.random() - 0.5) * 0.35;
        g.vy = vy * 0.3 - Math.random() * 0.3;
      }
    }

    // ---------- the hand ----------
    const hand = { x: -9, y: -9, vx: 0, vy: 0, on: false, down: false };
    const HAND = 0.085;

    function place(e) {
      const rect = canvas.getBoundingClientRect();
      return [(e.clientX - rect.left - ox) / W, (e.clientY - rect.top - oy) / H];
    }

    // Brush across the snow. `effort` is distance travelled, in frame widths.
    function brush(x, y, effort) {
      const loose = wipe(x, y, HAND);
      const inField = y > HORIZON;
      const amount = Math.min(60, loose * 26 * Math.min(1, effort * 14) + (inField ? effort * 560 : 0));
      const n = Math.floor(amount + Math.random());
      gather(x, y, n, hand.vx, hand.vy);
      for (let i = 0; i < n * 0.35; i++) puff(x, y, hand.vx, hand.vy);
    }

    function onDown(e) {
      const [x, y] = place(e);
      Object.assign(hand, { x, y, vx: 0, vy: 0, on: true, down: true });
      if (wipe(x, y, HAND) > 0.4 || y > HORIZON) {
        gather(x, y, 420, 0, 0);
        for (let i = 0; i < 40; i++) puff(x, y, 0, 0);
      }
    }
    function onMove(e) {
      const [x, y] = place(e);
      if (hand.on) {
        const dx = x - hand.x;
        const dy = y - hand.y;
        const effort = Math.hypot(dx, dy / ASPECT);
        hand.vx = clamp(dx * 30, -1.2, 1.2);
        hand.vy = clamp(dy * 30, -1.2, 1.2);
        wind = clamp(wind + dx * 0.5, -0.25, 0.25);
        const steps = clamp(Math.ceil(effort / (HAND * 0.6)), 1, 8);
        for (let i = 1; i <= steps; i++) {
          brush(hand.x + (dx * i) / steps, hand.y + (dy * i) / steps, effort / steps);
        }
      }
      hand.x = x;
      hand.y = y;
      hand.on = true;
    }
    function onUp(e) {
      hand.down = false;
      if (e.pointerType !== "mouse") hand.on = false;
    }
    function onLeave() {
      hand.on = hand.down = false;
    }

    // How far the hand displaces a point; strongest at its centre.
    function push(x, y, reach, strength) {
      if (!hand.on) return null;
      const dx = x - hand.x;
      const dy = (y - hand.y) / ASPECT;
      const d = Math.hypot(dx, dy);
      if (d > reach || d < 1e-4) return null;
      const f = (1 - d / reach) ** 2 * strength;
      return [(dx / d) * f, (dy / d) * f * ASPECT];
    }

    // ---------- step ----------
    function step(dt, t) {
      wind *= 0.985;

      for (let i = 0; i < cover.length; i++) cover[i] += (1 - cover[i]) * 0.09 * dt;

      for (const f of flakes) {
        const p = push(f.x, f.y, 0.16, 0.9);
        if (p) {
          f.vx += p[0] * dt * 9;
          f.vy += p[1] * dt * 9;
        }
        f.vx *= 0.95;
        f.vy *= 0.95;
        f.x += (Math.sin(t * f.rate + f.phase) * f.sway + wind * (0.3 + f.z) + f.vx) * dt;
        f.y += (f.fall + f.vy) * dt;
        if (f.y > f.land) {
          f.y = -0.02 - Math.random() * 0.05;
          f.x = Math.random();
          f.vx = f.vy = 0;
        }
        if (f.x < -0.03) f.x += 1.06;
        else if (f.x > 1.03) f.x -= 1.06;
      }

      for (let i = puffs.length - 1; i >= 0; i--) {
        const p = puffs[i];
        p.vy += 0.55 * dt;
        p.vx *= 0.97;
        p.vy *= 0.97;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.y > p.land) {
          p.y = p.land;
          p.vx = p.vy = 0;
          p.life -= dt * 1.4;
        }
        if (p.life <= 0) puffs.splice(i, 1);
      }

      const done = packed.every((n, b) => n >= BALLS[b].count);
      if (done) dressed += dt;
      const balls = ballsNow();
      const k = dt * 60;
      const damp = 0.86 ** k;
      for (let i = 0; i < gathered; i++) {
        const g = grains[i];
        if (g.delay > 0) {
          g.delay -= dt;
          g.vy += 0.5 * dt;
          g.x += g.vx * dt;
          g.y += g.vy * dt;
          continue;
        }
        const ball = balls[g.ball];
        let tx = ball.x + g.dx * ball.r;
        let ty = ball.y + g.dy * ball.r * ASPECT;
        if (done && dressed > 1.6) {
          const p = push(g.x, g.y, 0.13, 0.1);
          if (p) {
            tx += p[0];
            ty += p[1];
          }
        }
        // loose powder drifts in; packed powder holds its place
        const spring = (g.state === 2 ? 3.2 : 0.75) * k;
        g.vx = (g.vx + (tx - g.x) * spring) * damp;
        g.vy = (g.vy + (ty - g.y) * spring) * damp;
        g.x += g.vx * dt;
        g.y += g.vy * dt;
        if (g.state === 1 && Math.hypot(tx - g.x, ty - g.y) < 0.02) {
          g.state = 2;
          packed[g.ball]++;
        }
      }
    }

    // ---------- draw ----------
    const X = (x) => ox + x * W;
    const Y = (y) => oy + y * H;

    function drawSettled() {
      // the cover changes slowly, so re-mask it every third frame
      if (ticks++ % 3 === 0) {
        for (let i = 0; i < cover.length; i++) maskPixels.data[i * 4 + 3] = cover[i] * 255;
        mctx.putImageData(maskPixels, 0, 0);
        lctx.globalCompositeOperation = "copy";
        lctx.drawImage(scaled, 0, 0);
        lctx.globalCompositeOperation = "destination-in";
        lctx.drawImage(mask, ox * dpr, oy * dpr, W * dpr, H * dpr);
      }
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 0.86;
      ctx.drawImage(layer, 0, 0);
      ctx.restore();
    }

    function drawFlakes(near) {
      ctx.fillStyle = "#fff";
      for (const f of flakes) {
        if (f.z > 0.55 !== near) continue;
        ctx.globalAlpha = 0.4 + f.z * 0.5;
        ctx.beginPath();
        ctx.arc(X(f.x), Y(f.y), (0.0014 + f.z * 0.0036) * W, 0, 6.283);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    function drawSnowman() {
      const balls = ballsNow();
      const base = balls[0];
      const grown = packed[0] / BALLS[0].count;
      if (grown > 0.02) {
        // contact shadow, falling away from the light
        ctx.save();
        ctx.translate(X(site.x + base.r * 0.4), Y(site.y - 0.002));
        ctx.scale(base.r * 1.7 * W, base.r * 0.34 * W);
        const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
        g.addColorStop(0, "rgba(38,48,70,0.6)");
        g.addColorStop(1, "rgba(38,48,70,0)");
        ctx.fillStyle = g;
        ctx.fillRect(-1, -1, 2, 2);
        ctx.restore();
      }

      // each part pops in once the last grain has packed
      const pop = (at) => easeOutBack(clamp((dressed - at) / 0.45, 0, 1));
      const at = (b, dx, dy) => {
        let x = balls[b].x + dx * balls[b].r;
        let y = balls[b].y + dy * balls[b].r * ASPECT;
        const p = dressed > 1.6 ? push(x, y, 0.13, 0.07) : null;
        if (p) {
          x += p[0];
          y += p[1];
        }
        return [X(x), Y(y)];
      };

      // arms go behind the body
      if (dressed > 0.15) {
        const s = pop(0.15);
        ctx.strokeStyle = "#2b2019";
        ctx.lineCap = "round";
        for (const side of [-1, 1]) {
          const reach = (n) => 0.8 + (n - 0.8) * s;
          const [x0, y0] = at(1, side * 0.7, -0.1);
          const [x1, y1] = at(1, side * reach(1.6), -0.1 - 0.4 * s);
          const [x2, y2] = at(1, side * reach(2.25), -0.1 - (side < 0 ? 0.95 : 0.6) * s);
          const [x3, y3] = at(1, side * reach(2.15), -0.1 - (side < 0 ? 0.3 : 0.1) * s);
          ctx.lineWidth = Math.max(1, 0.0062 * W * site.s);
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          ctx.lineWidth *= 0.65;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x3, y3);
          ctx.stroke();
        }
      }

      // powder, batched by shade
      const unit = 0.004 * W * site.s;
      for (let s = 0; s < SHADES; s++) {
        ctx.fillStyle = PALETTE[s];
        for (let i = 0; i < gathered; i++) {
          const g = grains[i];
          if (g.shade !== s) continue;
          const d = unit * g.size;
          ctx.fillRect(X(g.x) - d / 2, Y(g.y) - d / 2, d, d);
        }
      }

      if (dressed <= 0) return;
      const r = balls[2].r * W;
      const dot = (b, dx, dy, size, when) => {
        const s = pop(when);
        if (dressed < when) return;
        const [x, y] = at(b, dx, dy);
        ctx.beginPath();
        ctx.arc(x, y, size * r * s, 0, 6.283);
        ctx.fill();
      };
      ctx.fillStyle = "#17130f";
      dot(2, -0.3, -0.24, 0.115, 0.5);
      dot(2, 0.34, -0.24, 0.115, 0.6);
      dot(1, 0.05, -0.3, 0.11, 0.9);
      dot(1, 0.07, 0.1, 0.11, 1.0);
      dot(1, 0.05, 0.5, 0.11, 1.1);
      for (let i = 0; i < 5; i++) {
        const a = (i - 2) / 2;
        dot(2, 0.04 + a * 0.36, 0.46 - a * a * 0.13, 0.05, 0.75 + i * 0.05);
      }

      if (dressed > 0.7) {
        const s = pop(0.7);
        const [x, y] = at(2, 0.02, 0.04);
        ctx.fillStyle = "#d9762b";
        ctx.beginPath();
        ctx.moveTo(x, y - r * 0.12);
        ctx.lineTo(x + r * 0.78 * s, y + r * 0.1);
        ctx.lineTo(x, y + r * 0.13);
        ctx.fill();
      }

      // scarf in the drawing's own gold
      if (dressed > 1.2) {
        const s = pop(1.2);
        const [x0, y0] = at(2, -0.74 * s, 0.7);
        const [xm, ym] = at(2, 0, 1.12);
        const [x1, y1] = at(2, 0.74 * s, 0.7);
        const [x2, y2] = at(2, 0.62, 0.7 + 1.15 * s);
        ctx.strokeStyle = "#b98a3e";
        ctx.lineWidth = r * 0.3;
        ctx.beginPath();
        ctx.moveTo(x1 - r * 0.18, y1 + r * 0.12);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.strokeStyle = "#d2a95f";
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(xm, ym, x1, y1);
        ctx.stroke();
      }
    }

    function draw() {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (scaled.width === canvas.width && snow.naturalWidth) drawSettled();
      drawFlakes(false);
      drawSnowman();
      ctx.fillStyle = "#f4f5f8";
      for (const p of puffs) {
        const d = p.size * 0.0042 * W;
        ctx.globalAlpha = p.life * 0.9;
        ctx.fillRect(X(p.x) - d / 2, Y(p.y) - d / 2, d, d);
      }
      ctx.globalAlpha = 1;
      drawFlakes(true);
    }

    function frame(now) {
      if (destroyed || !visible) return;
      const dt = Math.min(0.033, (now - last) / 1000 || 0.016);
      last = now;
      // a mouse held down, or a resting finger, keeps scooping
      if (hand.down && hand.y > HORIZON) {
        wipe(hand.x, hand.y, HAND * 0.8);
        gather(hand.x, hand.y, 12, 0, 0);
      }
      step(dt, now / 1000);
      draw();
      raf = requestAnimationFrame(frame);
    }

    if (still) {
      choose(0.3, 0.84);
      const balls = ballsNow();
      for (const g of grains) {
        g.x = balls[g.ball].x + g.dx * balls[g.ball].r;
        g.y = balls[g.ball].y + g.dy * balls[g.ball].r * ASPECT;
      }
    }

    layout();
    const ro = new ResizeObserver(layout);
    ro.observe(host);

    let io;
    if (!still) {
      // only run while on screen
      io = new IntersectionObserver(([entry]) => {
        cancelAnimationFrame(raf);
        visible = entry.isIntersecting;
        last = performance.now();
        if (visible) raf = requestAnimationFrame(frame);
      });
      io.observe(host);
      canvas.addEventListener("pointerdown", onDown);
      canvas.addEventListener("pointermove", onMove);
      canvas.addEventListener("pointerup", onUp);
      canvas.addEventListener("pointercancel", onLeave);
      canvas.addEventListener("pointerleave", onLeave);
    }

    return () => {
      destroyed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      io?.disconnect();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onLeave);
      canvas.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  return (
    <div style={{ position: "absolute", inset: 0, overflow: "hidden" }}>
      <img
        src={treeSourceImg}
        alt="A bare tree in an open field under falling snow"
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: "cover",
          filter: "saturate(0.55) brightness(0.62)",
          pointerEvents: "none",
        }}
      />
      <canvas
        ref={canvasRef}
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", touchAction: "pan-y" }}
      />
    </div>
  );
}
