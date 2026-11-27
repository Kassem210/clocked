// Animated globe: spins, turns to a country, zooms in and lights it up.
// Uses d3-geo (loaded from a CDN on first use) and the world-atlas country shapes.
const LIBS = ["https://cdn.jsdelivr.net/npm/d3-array@3.2.4/dist/d3-array.min.js", "https://cdn.jsdelivr.net/npm/d3-geo@3.1.1/dist/d3-geo.min.js"];
const WORLD = "https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-110m.json";
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

let ready = null;
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}
// Turn TopoJSON into GeoJSON features (the small part of topojson-client we need).
function topoFeatures(topo, obj) {
  const t = topo.transform, arcs = topo.arcs.map(arc => {
    let x = 0, y = 0;
    return arc.map(p => t ? (x += p[0], y += p[1], [x * t.scale[0] + t.translate[0], y * t.scale[1] + t.translate[1]]) : p);
  });
  const ring = ids => { const out = []; ids.forEach((i, k) => { const a = i < 0 ? arcs[~i].slice().reverse() : arcs[i]; out.push(...(k ? a.slice(1) : a)); }); return out; };
  const geom = g => g.type === "Polygon" ? { type: "Polygon", coordinates: g.arcs.map(ring) }
    : g.type === "MultiPolygon" ? { type: "MultiPolygon", coordinates: g.arcs.map(p => p.map(ring)) } : null;
  return obj.geometries.map(g => ({ type: "Feature", id: g.id, properties: g.properties || {}, geometry: geom(g) })).filter(f => f.geometry);
}
export function loadWorld() {
  if (!ready) ready = (async () => {
    if (!window.d3?.geoOrthographic) for (const src of LIBS) await loadScript(src);
    const topo = await (await fetch(WORLD)).json();
    const features = topoFeatures(topo, topo.objects.countries);
    return { d3: window.d3, features };
  })();
  return ready;
}
export async function countryNames() {
  const { features } = await loadWorld();
  return [...new Set(features.map(f => f.properties.name).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

export function createGlobe(canvas) {
  let world = null, raf = 0, alive = true, last = performance.now();
  let rot = [-20, -18], k = 1, tween = null, spinning = true;
  let focus = null, lit = new Set(), glow = 0;
  const ctx = canvas.getContext("2d");

  loadWorld().then(w => { world = w; }).catch(() => { canvas.classList.add("globe-off"); });

  function size() {
    const dpr = Math.min(2, devicePixelRatio || 1), r = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    return { w, h, dpr };
  }
  function draw(now) {
    if (!alive) return;
    const dt = Math.min(64, now - last); last = now;
    if (tween) {
      const p = Math.min(1, (now - tween.t0) / tween.ms), e = ease(p);
      rot = [tween.r0[0] + (tween.r1[0] - tween.r0[0]) * e, tween.r0[1] + (tween.r1[1] - tween.r0[1]) * e];
      k = tween.k0 + (tween.k1 - tween.k0) * e;
      if (p >= 1) tween = null;
    } else if (spinning && !reduced) rot = [rot[0] + dt * 0.006, rot[1]];
    glow = focus ? Math.min(1, glow + dt / 600) : Math.max(0, glow - dt / 400);

    const { w, h, dpr } = size();
    ctx.clearRect(0, 0, w, h);
    const R = Math.min(w, h) * 0.42 * k, cx = w / 2, cy = h / 2;
    // atmosphere
    const halo = ctx.createRadialGradient(cx, cy, R * 0.96, cx, cy, R * 1.14);
    halo.addColorStop(0, "rgba(120,180,255,.35)"); halo.addColorStop(1, "rgba(120,180,255,0)");
    ctx.fillStyle = halo; ctx.beginPath(); ctx.arc(cx, cy, R * 1.14, 0, 7); ctx.fill();
    // ocean
    const sea = ctx.createRadialGradient(cx - R * .35, cy - R * .4, R * .1, cx, cy, R);
    sea.addColorStop(0, "#1f4f99"); sea.addColorStop(1, "#0a1f44");
    ctx.fillStyle = sea; ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.fill();

    if (world) {
      const { d3, features } = world;
      const proj = d3.geoOrthographic().scale(R).translate([cx, cy]).rotate(rot).clipAngle(90).precision(0.6);
      const path = d3.geoPath(proj, ctx);
      ctx.beginPath(); path(d3.geoGraticule10()); ctx.strokeStyle = "rgba(255,255,255,.07)"; ctx.lineWidth = dpr * .6; ctx.stroke();
      for (const f of features) {
        const name = f.properties.name, isFocus = name === focus, isLit = lit.has(name);
        ctx.beginPath(); path(f);
        ctx.fillStyle = isFocus ? `rgba(125,211,252,${0.55 + 0.45 * glow})` : isLit ? "#4f86e8" : "#2c63c4";
        ctx.fill();
        ctx.strokeStyle = "rgba(10,31,68,.9)"; ctx.lineWidth = dpr * .5; ctx.stroke();
      }
      if (focus && glow > 0) {
        const f = features.find(x => x.properties.name === focus);
        if (f) {
          ctx.save(); ctx.shadowColor = "rgba(125,211,252,.95)"; ctx.shadowBlur = 24 * dpr * glow;
          ctx.beginPath(); path(f); ctx.strokeStyle = `rgba(224,247,255,${glow})`; ctx.lineWidth = dpr * 1.6; ctx.stroke(); ctx.restore();
        }
      }
    }
    // soft shading on the night side
    const shade = ctx.createRadialGradient(cx - R * .4, cy - R * .45, R * .2, cx, cy, R * 1.02);
    shade.addColorStop(0, "rgba(255,255,255,.08)"); shade.addColorStop(.7, "rgba(0,0,0,0)"); shade.addColorStop(1, "rgba(0,0,0,.35)");
    ctx.fillStyle = shade; ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.fill();
    raf = requestAnimationFrame(draw);
  }
  raf = requestAnimationFrame(draw);

  function go(r1, k1, ms) {
    const wrap = a => ((a + 180) % 360 + 360) % 360 - 180;
    const r0 = [rot[0], rot[1]];
    r1 = [r0[0] + wrap(r1[0] - r0[0]), r1[1]];
    tween = reduced ? null : { t0: performance.now(), ms, r0, r1, k0: k, k1 };
    if (reduced) { rot = r1; k = k1; }
  }
  return {
    async focusCountry(name) {
      focus = name; spinning = false;
      const w = await loadWorld().catch(() => null); if (!w || focus !== name) return;
      const f = w.features.find(x => x.properties.name === name); if (!f) return;
      const [lon, lat] = w.d3.geoCentroid(f), area = w.d3.geoArea(f);
      go([-lon, -lat], Math.max(1.2, Math.min(6, 0.5 / Math.sqrt(area))), 1400);
    },
    showWorld(names = []) { focus = null; lit = new Set(names); spinning = true; go([rot[0], -18], 1, 1100); },
    destroy() { alive = false; cancelAnimationFrame(raf); }
  };
}
