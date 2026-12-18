import { modelName, prettyDay, tokens, usd } from './format.js';
import type { Summary } from './summary.js';
import type { WasteReport } from './waste.js';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const GRADE_COLOR: Record<string, string> = {
  A: '#34d399',
  B: '#a3e635',
  C: '#facc15',
  D: '#fb923c',
  F: '#f87171',
};

export interface CardInput {
  period: string;
  summary: Summary;
  waste: WasteReport;
  showProjects: boolean;
}

/** A 1200×630 card: the size LinkedIn, X and GitHub use for link previews. */
export function wrappedSvg({ period, summary: s, waste: w, showProjects }: CardInput): string {
  const font = `font-family="Inter, 'SF Pro Display', 'Segoe UI', Roboto, system-ui, sans-serif"`;
  const grade = w.grade;
  const gradeColor = GRADE_COLOR[grade] ?? '#e5e7eb';
  const topModel = s.byModel[0] ? modelName(s.byModel[0].name) : '—';
  const busiest = s.busiestDay ? prettyDay(s.busiestDay.name) : '—';
  const hours = s.activeHours >= 1 ? `${Math.round(s.activeHours)} h` : `${Math.round(s.activeHours * 60)} min`;
  const topProject = showProjects && s.byProject[0] ? s.byProject[0].name : undefined;

  const stats: Array<[string, string]> = [
    [usd(s.cost), 'API-equivalent value'],
    [String(s.sessions), 'sessions'],
    [hours, 'with an agent'],
    [`${Math.round(s.cacheHitRate * 100)}%`, 'cache hit rate'],
  ];
  const statSvg = stats
    .map(([value, label], i) => {
      const x = 64 + i * 274;
      return `
    <rect x="${x}" y="330" width="250" height="128" rx="18" fill="#ffffff" fill-opacity="0.06" stroke="#ffffff" stroke-opacity="0.08"/>
    <text x="${x + 24}" y="392" ${font} font-size="44" font-weight="700" fill="#f8fafc">${esc(value)}</text>
    <text x="${x + 24}" y="430" ${font} font-size="20" fill="#94a3b8">${esc(label)}</text>`;
    })
    .join('');

  const details = [`Top model: ${topModel}`, `Busiest day: ${busiest}`, `${s.activeDays} active days`];
  if (topProject) details.push(`Top project: ${topProject}`);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0b1020"/>
      <stop offset="0.55" stop-color="#141a3a"/>
      <stop offset="1" stop-color="#2a1550"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.85" cy="0.15" r="0.6">
      <stop offset="0" stop-color="${gradeColor}" stop-opacity="0.22"/>
      <stop offset="1" stop-color="${gradeColor}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect width="1200" height="630" fill="url(#glow)"/>

  <text x="64" y="92" ${font} font-size="26" font-weight="600" fill="#a5b4fc" letter-spacing="1">MY AI CODING · ${esc(period.toUpperCase())}</text>
  <text x="60" y="222" ${font} font-size="124" font-weight="800" fill="#ffffff">${esc(tokens(s.tokens.total))}</text>
  <text x="64" y="270" ${font} font-size="28" fill="#cbd5e1">tokens sent to AI models</text>

  <circle cx="1030" cy="178" r="104" fill="none" stroke="${gradeColor}" stroke-width="10"/>
  <text x="1030" y="214" ${font} font-size="108" font-weight="800" fill="${gradeColor}" text-anchor="middle">${grade}</text>
  <text x="1030" y="318" ${font} font-size="22" fill="#cbd5e1" text-anchor="middle">waste grade · ${Math.round(w.share * 100)}% wasted</text>
${statSvg}

  <text x="64" y="512" ${font} font-size="22" fill="#cbd5e1">${esc(details.join('   ·   '))}</text>
  <line x1="64" y1="548" x2="1136" y2="548" stroke="#ffffff" stroke-opacity="0.1"/>
  <text x="64" y="590" ${font} font-size="22" font-weight="600" fill="#e2e8f0">npx tokdoctor wrapped</text>
  <text x="1136" y="590" ${font} font-size="22" fill="#94a3b8" text-anchor="end">github.com/ChandraChaan/tokdoctor</text>
</svg>
`;
}

/** Wraps the card in a page with a "Download PNG" button (the browser does the conversion). */
export function wrappedHtml(svg: string, title: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; gap: 20px; background: #070a14; color: #cbd5e1; font: 16px system-ui, sans-serif; }
  main { display: grid; gap: 18px; justify-items: center; padding: 32px 16px; }
  .card { width: min(1200px, 94vw); border-radius: 18px; overflow: hidden; box-shadow: 0 30px 80px rgba(0,0,0,.5); }
  .card svg { display: block; width: 100%; height: auto; }
  button { font: 600 16px system-ui, sans-serif; padding: 12px 22px; border-radius: 10px; border: 0; background: #818cf8; color: #0b1020; cursor: pointer; }
  p { margin: 0; color: #64748b; font-size: 14px; }
</style>
</head>
<body>
<main>
  <div class="card" id="card">${svg}</div>
  <button id="png">Download PNG</button>
  <p>Made on your machine. Nothing was uploaded.</p>
</main>
<script>
document.getElementById('png').onclick = () => {
  const svg = document.querySelector('#card svg');
  const data = new XMLSerializer().serializeToString(svg);
  const img = new Image();
  img.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = 2400; canvas.height = 1260;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, 2400, 1260);
    const a = document.createElement('a');
    a.download = 'tokdoctor-wrapped.png';
    a.href = canvas.toDataURL('image/png');
    a.click();
  };
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(data);
};
</script>
</body>
</html>
`;
}
