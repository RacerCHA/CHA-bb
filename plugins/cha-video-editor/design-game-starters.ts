// Adapted from nexu-io/openmotion design-projects.ts at 05a28737. Apache-2.0, assets/design-game-upstream/LICENSE.
type DesignScenarioId = string;
export function starterFiles(
  scenario: DesignScenarioId,
  title: string,
  hasTokensCss: boolean,
): Record<string, string> {
  const safeTitle = title.replace(
    /[<>&"]/g,
    (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[ch]!,
  );
  const tokensLink = hasTokensCss
    ? '\n  <link rel="stylesheet" href="./tokens.css" />'
    : "";
  if (scenario === "deck") {
    return {
      "index.html": `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>${tokensLink}
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { width: 100%; height: 100%; background: #0f1115; color: #f4f5f7; font-family: system-ui, -apple-system, sans-serif; overflow: hidden; }
    .deck-stage { width: 100vw; height: 100vh; display: grid; place-items: center; }
    .slide { display: none; width: min(100vw, 177.78vh); height: min(100vh, 56.25vw); padding: 7%; background: #161922; border: 1px solid rgba(255,255,255,0.08); flex-direction: column; justify-content: space-between; }
    .slide.active { display: flex; }
    .eyebrow { font-size: 14px; letter-spacing: 0.14em; text-transform: uppercase; color: #7c9cff; }
    h1 { font-size: clamp(36px, 5vw, 72px); line-height: 1.08; letter-spacing: -0.025em; max-width: 16ch; }
    h2 { font-size: clamp(28px, 3.6vw, 52px); line-height: 1.15; letter-spacing: -0.02em; }
    p { font-size: clamp(16px, 1.8vw, 24px); line-height: 1.5; color: #b5bccb; max-width: 56ch; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 24px; margin-top: 32px; }
    .card { padding: 28px; border-radius: 16px; background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08); }
    .card strong { display: block; font-size: 28px; margin-bottom: 8px; color: #fff; }
    footer { display: flex; justify-content: space-between; font-size: 13px; color: #7e8699; }
    @media print {
      @page { size: 1920px 1080px; margin: 0; }
      html, body { height: auto; overflow: visible; }
      .deck-stage { display: block; width: auto; height: auto; }
      .slide { display: flex !important; width: 1920px; height: 1080px; page-break-after: always; break-after: page; }
    }
  </style>
</head>
<body>
  <main class="deck-stage" id="deck">
    <section class="slide active" data-screen-label="Cover">
      <div class="eyebrow">Slide Deck</div>
      <div>
        <h1>${safeTitle}</h1>
        <p style="margin-top:20px">Edit with your coding Agent via OpenMotion MCP, or switch to Code view for manual edits.</p>
      </div>
      <footer><span>${safeTitle}</span><span>01 / 03</span></footer>
    </section>
    <section class="slide" data-screen-label="Key Points">
      <div class="eyebrow">Overview</div>
      <div>
        <h2>Three pillars for this presentation</h2>
        <div class="grid">
          <div class="card"><strong>01 · Context</strong><p>Frame the core user problem and why now.</p></div>
          <div class="card"><strong>02 · Approach</strong><p>Show the product mechanics and clear proof points.</p></div>
          <div class="card"><strong>03 · Plan</strong><p>Share milestones, metrics and the immediate next step.</p></div>
        </div>
      </div>
      <footer><span>${safeTitle}</span><span>02 / 03</span></footer>
    </section>
    <section class="slide" data-screen-label="Next Steps">
      <div class="eyebrow">Summary</div>
      <div>
        <h2>Ready to refine with annotations</h2>
        <p style="margin-top:20px">Pin comments on any slide in Design Studio, then copy the brief to Codex or Claude Code to apply scoped revisions.</p>
      </div>
      <footer><span>${safeTitle}</span><span>03 / 03</span></footer>
    </section>
  </main>
  <script type="application/json" id="speaker-notes">["Open with the headline and establish the goal of the deck.", "Walk through each pillar concisely — pause on the key proof point.", "Close with the decision needed and next milestones."]</script>
  <script>
    (function () {
      const slides = Array.from(document.querySelectorAll('.slide'));
      let active = 0;
      function announce() {
        try { window.parent.postMessage({ type: 'od:slide-state', active, count: slides.length, protocolVersion: 1 }, '*'); } catch {}
      }
      function go(index) {
        active = Math.max(0, Math.min(slides.length - 1, index));
        slides.forEach((el, i) => el.classList.toggle('active', i === active));
        announce();
      }
      window.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); go(active + 1); }
        else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); go(active - 1); }
        else if (e.key === 'Home') { e.preventDefault(); go(0); }
        else if (e.key === 'End') { e.preventDefault(); go(slides.length - 1); }
      });
      window.addEventListener('message', (e) => {
        const msg = e.data;
        if (!msg || msg.type !== 'od:slide') return;
        if (msg.action === 'next') go(active + 1);
        else if (msg.action === 'prev') go(active - 1);
        else if (msg.action === 'first') go(0);
        else if (msg.action === 'last') go(slides.length - 1);
        else if (msg.action === 'go' && typeof msg.index === 'number') go(msg.index);
      });
      try { window.parent.postMessage({ type: 'od:deck-ready', capabilities: ['absolute-navigation', 'state-events'] }, '*'); } catch {}
      announce();
    })();
  </script>
</body>
</html>`,
    };
  }
  if (scenario === "document") {
    return {
      "index.html": `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>${tokensLink}
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 48px 24px; background: #f3f4f6; color: #111827; font-family: Georgia, 'Times New Roman', serif; line-height: 1.65; }
    article { max-width: 760px; margin: 0 auto; padding: 64px 72px; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 8px; }
    header { border-bottom: 2px solid #111827; padding-bottom: 20px; margin-bottom: 32px; }
    h1 { font-family: system-ui, -apple-system, sans-serif; font-size: 32px; margin: 0 0 8px; letter-spacing: -0.02em; }
    .meta { font-family: system-ui, sans-serif; font-size: 13px; color: #6b7280; }
    h2 { font-family: system-ui, sans-serif; font-size: 18px; margin: 28px 0 10px; }
    table { width: 100%; border-collapse: collapse; margin: 20px 0; font-family: system-ui, sans-serif; font-size: 14px; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #e5e7eb; }
    th { font-weight: 600; background: #f9fafb; }
    @media print {
      body { background: #fff; padding: 0; }
      article { border: 0; border-radius: 0; padding: 0; max-width: none; }
      thead { display: table-header-group; }
    }
  </style>
</head>
<body>
  <article>
    <header>
      <h1>${safeTitle}</h1>
      <div class="meta">Print-ready HTML document · Exportable to PDF from Design Studio</div>
    </header>
    <section>
      <h2>Executive Summary</h2>
      <p>Replace this section with your document brief using your coding Agent through OpenMotion MCP. Semantic headings, responsive tables and <code>@media print</code> pagination rules are already configured.</p>
    </section>
    <section>
      <h2>Key Figures</h2>
      <table>
        <thead><tr><th>Metric</th><th>Current</th><th>Target</th></tr></thead>
        <tbody>
          <tr><td>Primary outcome</td><td>—</td><td>—</td></tr>
          <tr><td>Timeline</td><td>—</td><td>—</td></tr>
        </tbody>
      </table>
    </section>
  </article>
</body>
</html>`,
    };
  }
  if (scenario === "live-artifact") {
    const sample = {
      title,
      updatedAt: new Date().toISOString(),
      metrics: [
        { label: "Active users", value: "12,480", delta: "+8.4%" },
        { label: "Conversion", value: "4.72%", delta: "+0.6%" },
        { label: "Latency (p95)", value: "142 ms", delta: "-18 ms" },
      ],
      items: [
        { name: "North America", status: "Healthy", value: "$48,200" },
        { name: "Europe", status: "Healthy", value: "$31,900" },
        { name: "Asia-Pacific", status: "Watching", value: "$24,600" },
      ],
    };
    return {
      "data.json": JSON.stringify(sample, null, 2),
      "provenance.json": JSON.stringify(
        { source: "local-data.json", refreshedAt: sample.updatedAt },
        null,
        2,
      ),
      "index.html": `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>${tokensLink}
  <style>
    * { box-sizing: border-box; margin: 0; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #0d1016; color: #f3f4f6; padding: 32px; }
    .wrap { max-width: 1080px; margin: 0 auto; display: grid; gap: 24px; }
    header { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 12px; }
    .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; }
    .card { background: #161b24; border: 1px solid #262d3d; border-radius: 14px; padding: 20px; }
    .label { font-size: 13px; color: #9aa3b5; }
    .val { font-size: 30px; font-weight: 700; margin: 8px 0 4px; }
    .delta { font-size: 13px; color: #5eead4; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; padding: 12px 14px; border-bottom: 1px solid #262d3d; font-size: 14px; }
    th { color: #9aa3b5; font-weight: 500; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <h1 id="title">${safeTitle}</h1>
      <span class="label" id="updated">Loading data.json…</span>
    </header>
    <section class="kpis" id="kpis"></section>
    <section class="card">
      <table><thead><tr><th>Segment</th><th>Status</th><th>Value</th></tr></thead><tbody id="rows"></tbody></table>
    </section>
  </div>
  <script>
    fetch('./data.json', { cache: 'no-store' }).then(r => r.json()).then(data => {
      document.getElementById('title').textContent = data.title || '${safeTitle}';
      document.getElementById('updated').textContent = 'Updated ' + (data.updatedAt || '');
      const kpis = document.getElementById('kpis');
      kpis.replaceChildren(...(data.metrics || []).map(m => {
        const d = document.createElement('div'); d.className = 'card';
        const l = document.createElement('div'); l.className = 'label'; l.textContent = m.label;
        const v = document.createElement('div'); v.className = 'val'; v.textContent = m.value;
        const t = document.createElement('div'); t.className = 'delta'; t.textContent = m.delta;
        d.append(l, v, t); return d;
      }));
      const rows = document.getElementById('rows');
      rows.replaceChildren(...(data.items || []).map(item => {
        const tr = document.createElement('tr');
        for (const val of [item.name, item.status, item.value]) {
          const td = document.createElement('td'); td.textContent = String(val); tr.append(td);
        }
        return tr;
      }));
    }).catch(() => { document.getElementById('updated').textContent = 'Could not load data.json'; });
  </script>
</body>
</html>`,
    };
  }
  if (scenario === "webgl") {
    return {
      "index.html": `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>${tokensLink}
  <style>
    * { box-sizing: border-box; margin: 0; }
    html, body { width: 100%; height: 100%; overflow: hidden; background: #090b10; color: #f8fafc; font-family: system-ui, sans-serif; }
    canvas { display: block; width: 100vw; height: 100vh; }
    .hud { position: fixed; left: 32px; bottom: 32px; pointer-events: none; }
    .hud h1 { font-size: 28px; letter-spacing: -0.02em; }
    .hud p { font-size: 14px; color: #cbd5e1; margin-top: 6px; }
  </style>
</head>
<body>
  <canvas id="gl"></canvas>
  <div class="hud"><h1>${safeTitle}</h1><p id="status">WebGL2 shader canvas — move pointer to interact.</p></div>
  <script>
    const canvas = document.getElementById('gl');
    const gl = canvas.getContext('webgl2');
    if (!gl) { document.getElementById('status').textContent = 'WebGL2 is unavailable in this browser.'; }
    else {
      const vs = gl.createShader(gl.VERTEX_SHADER);
      gl.shaderSource(vs, '#version 300 es\\nin vec2 p;void main(){gl_Position=vec4(p,0,1);}');
      gl.compileShader(vs);
      const fs = gl.createShader(gl.FRAGMENT_SHADER);
      gl.shaderSource(fs, '#version 300 es\\nprecision highp float;uniform vec2 u_res,u_ptr;uniform float u_t;out vec4 o;void main(){vec2 uv=gl_FragCoord.xy/u_res;float d=length(uv-u_ptr);float w=0.5+0.5*sin(uv.x*6.0+u_t+d*8.0);vec3 c=mix(vec3(0.06,0.09,0.18),vec3(0.24,0.52,0.96),w*exp(-d*1.4));o=vec4(c,1.0);}');
      gl.compileShader(fs);
      const prog = gl.createProgram(); gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
      const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,1,-1,-1,1,1,1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      const ptr = [0.5, 0.5];
      window.addEventListener('pointermove', e => { ptr[0] = e.clientX / innerWidth; ptr[1] = 1 - e.clientY / innerHeight; });
      const resize = () => { const dpr = Math.min(devicePixelRatio || 1, 2); canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr; gl.viewport(0, 0, canvas.width, canvas.height); };
      resize(); window.addEventListener('resize', resize);
      let raf = 0;
      const frame = (t) => {
        if (document.hidden) { raf = 0; return; }
        gl.useProgram(prog);
        gl.uniform2f(gl.getUniformLocation(prog, 'u_res'), canvas.width, canvas.height);
        gl.uniform2f(gl.getUniformLocation(prog, 'u_ptr'), ptr[0], ptr[1]);
        gl.uniform1f(gl.getUniformLocation(prog, 'u_t'), t * 0.001);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        raf = requestAnimationFrame(frame);
      };
      document.addEventListener('visibilitychange', () => { if (!document.hidden && !raf) raf = requestAnimationFrame(frame); });
      raf = requestAnimationFrame(frame);
    }
  </script>
</body>
</html>`,
    };
  }
  return {
    "index.html": `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>${tokensLink}
  <style>
    * { box-sizing: border-box; margin: 0; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f1115; color: #f4f5f7; min-height: 100vh; display: grid; place-items: center; padding: 32px; }
    main { max-width: 680px; text-align: center; display: grid; gap: 18px; }
    .badge { display: inline-block; margin: 0 auto; padding: 6px 14px; border-radius: 999px; font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; background: rgba(124,156,255,0.14); color: #9db7ff; }
    h1 { font-size: clamp(32px, 5vw, 56px); line-height: 1.08; letter-spacing: -0.025em; }
    p { font-size: 17px; line-height: 1.6; color: #a7b0c2; }
  </style>
</head>
<body>
  <main>
    <span class="badge">${scenario === "web-clone" ? "Website Clone" : scenario === "mobile-app" ? "Mobile App" : "Prototype"}</span>
    <h1>${safeTitle}</h1>
    <p>This design project is ready for your coding Agent. Use Copy to Agent in Design Studio so Codex or Claude Code can author and iterate on this page through OpenMotion MCP.</p>
  </main>
</body>
</html>`,
  };
}
