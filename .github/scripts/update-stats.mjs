#!/usr/bin/env node
// Regenerates the GitHub statistics graphics on the profile README from public GitHub data:
//   assets/stats-light.svg, assets/stats-dark.svg          figures + a calendar of the last year
//   assets/languages-light.svg, assets/languages-dark.svg  most-used languages by share of code
//
// Run every day by .github/workflows/update-stats.yml. To run it by hand:
//   node .github/scripts/update-stats.mjs
// Node 20 or newer, no dependencies. Uses GITHUB_TOKEN from the environment when present (higher rate limit).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------- settings you can change
const LOGIN = 'chrisholloway5';
// Copies of third-party code, left out so the language mix reflects my own work.
const EXCLUDE_REPOS = ['hmailserver-master', 'stablediffusion-main'];
const TOP_LANGUAGES = 6;      // smaller languages are grouped as "Other"
const SHOW_STARS = false;     // true adds a "Stars" figure
// ----------------------------------------------------------------------------------------

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ASSETS = path.join(ROOT, 'assets');
const TOKEN = process.env.GITHUB_TOKEN || '';
const cacheAt = process.argv.indexOf('--cache');
const CACHE = cacheAt > -1 ? path.resolve(process.argv[cacheAt + 1]) : null;   // development only: reuse saved responses

async function fetchText(url, isApi) {
  const key = CACHE && path.join(CACHE, url.replace(/[^a-z0-9]+/gi, '_').slice(-150) + '.txt');
  if (key && fs.existsSync(key)) return fs.readFileSync(key, 'utf8');
  const headers = { 'User-Agent': 'profile-readme-stats' };
  if (isApi) {
    headers.Accept = 'application/vnd.github+json';
    headers['X-GitHub-Api-Version'] = '2022-11-28';
    if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  }
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`${url} answered HTTP ${res.status}`);
  const body = await res.text();
  if (key) { fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(key, body); }
  return body;
}
const api = async (p) => JSON.parse(await fetchText(`https://api.github.com${p}`, true));

/** Reads the public contribution calendar: the yearly total and a level (0-4) for every day. */
function parseCalendar(html) {
  const total = html.match(/([\d,]+)\s+contributions?\s+in\s+the\s+last\s+year/i);
  const days = [];
  for (const m of html.matchAll(/<td\b[^>]*>/g)) {
    const date = m[0].match(/data-date="(\d{4}-\d{2}-\d{2})"/);
    const level = m[0].match(/data-level="(\d)"/);
    if (date && level) days.push({ date: date[1], level: Number(level[1]) });
  }
  days.sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!total || days.length < 300) throw new Error('could not read the contribution calendar');
  return { total: Number(total[1].replace(/,/g, '')), days };
}

/** With a token, read the calendar from the GraphQL API (the official route); otherwise from the public profile page. */
async function calendarFor(login) {
  if (TOKEN && !CACHE) {
    try {
      const res = await fetch("https://api.github.com/graphql", {
        method: "POST",
        headers: { "User-Agent": "profile-readme-stats", Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          query: "query($login:String!){user(login:$login){contributionsCollection{contributionCalendar{totalContributions weeks{contributionDays{date contributionLevel}}}}}}",
          variables: { login },
        }),
      });
      const cal = (await res.json()).data.user.contributionsCollection.contributionCalendar;
      const levels = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
      const days = cal.weeks.flatMap((w) => w.contributionDays.map((d) => ({ date: d.date, level: levels[d.contributionLevel] ?? 0 })));
      if (days.length >= 300) return { total: cal.totalContributions, days };
    } catch { /* fall through to the public page */ }
  }
  return parseCalendar(await fetchText(`https://github.com/users/${login}/contributions`, false));
}

async function collect() {
  const user = await api(`/users/${LOGIN}`);
  const repos = await api(`/users/${LOGIN}/repos?per_page=100&type=owner`);
  const own = repos.filter((r) => !r.fork);
  const languages = {};
  for (const repo of own.filter((r) => !EXCLUDE_REPOS.includes(r.name))) {
    const bytes = await api(`/repos/${LOGIN}/${repo.name}/languages`);
    for (const [name, n] of Object.entries(bytes)) languages[name] = (languages[name] || 0) + n;
  }
  const q = (s) => encodeURIComponent(s);
  const pulls = await api(`/search/issues?q=${q(`author:${LOGIN} type:pr`)}&per_page=1`);
  const commits = await api(`/search/commits?q=${q(`author:${LOGIN}`)}&per_page=1`);
  const calendar = await calendarFor(LOGIN);
  return {
    contributions: calendar.total,
    days: calendar.days,
    commits: commits.total_count,
    pulls: pulls.total_count,
    repos: user.public_repos,
    stars: own.reduce((n, r) => n + r.stargazers_count, 0),
    languages,
  };
}

// ---------------------------------------------------------------- drawing
const THEMES = {
  light: { ink: '#1d1729', muted: '#5d5672', accent: '#5f2dee', a: '#ab35f2', b: '#7a75ff', signal: '#4c1fd1', hair: '#d9d3e8',
    langs: ['#6d28d9', '#c026d3', '#2563eb', '#db2777', '#0e7490', '#7c6f9c'], other: '#b9b3c9' },
  dark: { ink: '#f4f2f9', muted: '#b0a9c0', accent: '#b882fc', a: '#b44bf5', b: '#8b87ff', signal: '#ffffff', hair: '#3a3350',
    langs: ['#a78bfa', '#e879f9', '#60a5fa', '#f472b6', '#22d3ee', '#a39bbd'], other: '#4a4560' },
};
const SANS = '"Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif';
const MONO = 'ui-monospace, "Cascadia Code", "SF Mono", Menlo, Consolas, monospace';
const fmt = (n) => n.toLocaleString('en-GB');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const r1 = (n) => Math.round(n * 10) / 10;
const tokens = (t) => `svg { --ink: ${t.ink}; --muted: ${t.muted}; --accent: ${t.accent}; --a: ${t.a}; --b: ${t.b}; --signal: ${t.signal}; --hair: ${t.hair}; }`;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function statsSvg(d, t) {
  const W = 1200;
  const figures = [
    { n: d.contributions, label: 'CONTRIBUTIONS', sub: 'in the last 12 months' },
    { n: d.commits, label: 'COMMITS', sub: 'in public repositories' },
    { n: d.pulls, label: 'PULL REQUESTS', sub: 'opened' },
    { n: d.repos, label: 'REPOSITORIES', sub: 'public' },
  ];
  if (SHOW_STARS) figures.push({ n: d.stars, label: 'STARS', sub: 'earned' });
  const colW = (W - 4) / figures.length;
  const figEls = figures.map((f, i) => {
    const x = r1(4 + i * colW);
    return `  <g class="fig" style="animation-delay:${r1(0.15 + i * 0.14)}s">
    <text class="num" x="${x}" y="62">${fmt(f.n)}</text>
    <text class="label" x="${x + 2}" y="96">${f.label}</text>
    <text class="sub" x="${x + 2}" y="124">${f.sub}</text>
  </g>
  <path class="rule" pathLength="1" style="animation-delay:${r1(0.45 + i * 0.14)}s" d="M${x + 4} 142 H${x + 76}"/>`;
  }).join('\n');

  // calendar: one column per week (Sunday first), one row per weekday
  const PITCH = 22.4, CELL = 17.4, X0 = 4, TOP = 190;
  const first = new Date(`${d.days[0].date}T00:00:00Z`);
  const offset = first.getUTCDay();
  const cols = [];
  d.days.forEach((day, i) => {
    const c = Math.floor((i + offset) / 7), r = (i + offset) % 7;
    (cols[c] = cols[c] || []).push({ ...day, r });
  });
  const levelOpacity = [0.55, 0.3, 0.52, 0.76, 1];
  const starts = [];
  cols.forEach((col, c) => {
    const month = Number(col[0].date.slice(5, 7)) - 1;
    if (!starts.length || starts[starts.length - 1].month !== month) starts.push({ c, month });
  });
  const monthEls = starts
    .filter((st, i) => (i === starts.length - 1 ? st.c <= cols.length - 3 : starts[i + 1].c - st.c >= 3))
    .map((st) => `<text class="mon" x="${r1(X0 + st.c * PITCH)}" y="${TOP - 10}">${MONTHS[st.month]}</text>`);
  const colEls = cols.map((col, c) => {
    const cells = col.map((day) => `<rect class="${day.level ? 'on' : 'off'}" x="${r1(X0 + c * PITCH)}" y="${r1(TOP + day.r * PITCH)}" width="${CELL}" height="${CELL}" rx="4" opacity="${levelOpacity[day.level]}"/>`).join('');
    return `    <g class="col" style="animation-delay:${(0.7 + c * 0.022).toFixed(3)}s">${cells}</g>`;
  }).join('\n');
  const gridW = cols.length * PITCH, gridH = 7 * PITCH;
  const H = Math.ceil(TOP + gridH + 4);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d">
  <title id="t">GitHub activity</title>
  <desc id="d">${fmt(d.contributions)} contributions in the last 12 months, ${fmt(d.commits)} commits in public repositories, ${fmt(d.pulls)} pull requests opened, ${fmt(d.repos)} public repositories, and a calendar of daily contributions over the last year.</desc>
  <defs>
    <linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0" y1="${TOP}" x2="0" y2="${H}">
      <stop class="sa" offset="0"/>
      <stop class="sb" offset="1"/>
    </linearGradient>
    <linearGradient id="gh" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${W}" y2="0">
      <stop class="sa" offset="0"/>
      <stop class="sb" offset="1"/>
    </linearGradient>
  </defs>
  <style>
    ${tokens(t)}
    .sa { stop-color: var(--a); } .sb { stop-color: var(--b); }
    .num { font: 700 64px ${SANS}; fill: var(--ink); font-variant-numeric: tabular-nums; }
    .label { font: 600 21px ${MONO}; letter-spacing: 3.6px; fill: var(--accent); }
    .sub { font: 400 22px ${SANS}; fill: var(--muted); }
    .mon { font: 600 17px ${MONO}; letter-spacing: 2px; fill: var(--muted); }
    .rule { fill: none; stroke: url(#gh); stroke-width: 5; stroke-linecap: round; }
    .on { fill: url(#g); }
    .off { fill: var(--hair); }
    .scan { fill: var(--signal); opacity: 0; }
    /* On a phone the graphic is small: enlarge the captions so they stay readable. */
    @media (max-width: 480px) { .label { font-size: 25px; letter-spacing: 2px; } .sub { font-size: 27px; } .mon { font-size: 22px; } }
    @media (prefers-reduced-motion: no-preference) {
      .fig { animation: rise .7s cubic-bezier(.2,.7,.2,1) both; }
      .rule { stroke-dasharray: 1; animation: draw .7s cubic-bezier(.55,.06,.2,1) both; }
      .col { animation: colin .5s cubic-bezier(.2,.7,.2,1) both; }
      .months { animation: fade .8s ease-out 1.2s both; }
      .scan { animation: scan 10s linear 2.6s infinite; }
      @keyframes rise { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: none; } }
      @keyframes draw { from { stroke-dashoffset: 1; } to { stroke-dashoffset: 0; } }
      @keyframes colin { from { opacity: 0; transform: translateY(9px); } to { opacity: 1; transform: none; } }
      @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
      @keyframes scan { 0% { transform: translateX(0); opacity: 0; } 3% { opacity: .55; } 40% { opacity: .55; } 43%, 100% { transform: translateX(${r1(gridW - 3)}px); opacity: 0; } }
    }
  </style>
${figEls}
  <g class="months">${monthEls.join('')}</g>
  <g>
${colEls}
  </g>
  <rect class="scan" x="${X0}" y="${TOP - 4}" width="3" height="${r1(gridH + 4)}" rx="1.5"/>
</svg>
`;
}

function languagesSvg(d, t) {
  const W = 1200, H = 150;
  const all = Object.entries(d.languages).sort((a, b) => b[1] - a[1]);
  const total = all.reduce((n, [, v]) => n + v, 0) || 1;
  const top = all.slice(0, TOP_LANGUAGES).map(([name, v], i) => ({ name, share: v / total, colour: t.langs[i % t.langs.length] }));
  const rest = all.slice(TOP_LANGUAGES).reduce((n, [, v]) => n + v, 0);
  if (rest > 0) top.push({ name: 'Other', share: rest / total, colour: t.other });
  const BX = 4, BW = W - 8, BY = 8, BH = 26;
  let x = BX;
  const segs = top.map((l, i) => {
    const w = l.share * BW;
    const el = `<rect class="seg" style="fill:${l.colour};animation-delay:${r1(0.2 + i * 0.16)}s" x="${r1(x)}" y="${BY}" width="${r1(w + 0.6)}" height="${BH}"/>`;
    x += w;
    return el;
  }).join('\n      ');
  const perRow = 4, colW = (W - 4) / perRow;
  const legend = top.map((l, i) => {
    const lx = r1(4 + (i % perRow) * colW), ly = 84 + Math.floor(i / perRow) * 46;
    return `  <g class="lg" style="animation-delay:${r1(0.5 + i * 0.09)}s">
    <circle cx="${lx + 9}" cy="${ly - 9}" r="9" style="fill:${l.colour}"/>
    <text class="name" x="${lx + 30}" y="${ly}">${esc(l.name)} <tspan class="pct">${(l.share * 100).toFixed(1)}%</tspan></text>
  </g>`;
  }).join('\n');
  const summary = top.map((l) => `${l.name} ${(l.share * 100).toFixed(1)}%`).join(', ');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d">
  <title id="t">Most-used languages</title>
  <desc id="d">Share of code by language across my own repositories: ${esc(summary)}.</desc>
  <defs>
    <clipPath id="bar"><rect x="${BX}" y="${BY}" width="${BW}" height="${BH}" rx="${BH / 2}"/></clipPath>
    <linearGradient id="sheen" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="white" stop-opacity="0"/>
      <stop offset=".5" stop-color="white" stop-opacity=".55"/>
      <stop offset="1" stop-color="white" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <style>
    ${tokens(t)}
    .seg { transform-box: fill-box; transform-origin: left center; }
    .name { font: 600 25px ${SANS}; fill: var(--ink); }
    .pct { font-weight: 400; fill: var(--muted); }
    .sheen { fill: url(#sheen); opacity: 0; }
    /* On a phone the graphic is small: enlarge the legend so it stays readable. */
    @media (max-width: 480px) { .name { font-size: 30px; } }
    @media (prefers-reduced-motion: no-preference) {
      .seg { animation: grow .8s cubic-bezier(.2,.7,.2,1) both; }
      .lg { animation: rise .6s cubic-bezier(.2,.7,.2,1) both; }
      .sheen { animation: sheen 8s ease-in-out 2.2s infinite; }
      @keyframes grow { from { transform: scaleX(0); } to { transform: scaleX(1); } }
      @keyframes rise { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
      @keyframes sheen { 0% { transform: translateX(0); opacity: 0; } 4% { opacity: 1; } 30% { opacity: 1; } 34%, 100% { transform: translateX(${W + 260}px); opacity: 0; } }
    }
  </style>
  <g clip-path="url(#bar)">
      ${segs}
      <rect class="sheen" x="-260" y="${BY}" width="260" height="${BH}"/>
  </g>
${legend}
</svg>
`;
}

// ---------------------------------------------------------------- run
try {
  const data = await collect();
  const out = {};
  for (const [name, theme] of Object.entries(THEMES)) {
    out[`stats-${name}.svg`] = statsSvg(data, theme);
    out[`languages-${name}.svg`] = languagesSvg(data, theme);
  }
  fs.mkdirSync(ASSETS, { recursive: true });
  let changed = 0;
  for (const [file, svg] of Object.entries(out)) {
    const target = path.join(ASSETS, file);
    if (fs.existsSync(target) && fs.readFileSync(target, 'utf8') === svg) continue;
    fs.writeFileSync(target, svg);
    changed++;
  }
  const langs = Object.entries(data.languages).sort((a, b) => b[1] - a[1]).slice(0, TOP_LANGUAGES).map(([n]) => n).join(', ');
  console.log(`contributions ${data.contributions}, commits ${data.commits}, pull requests ${data.pulls}, repositories ${data.repos}, stars ${data.stars}`);
  console.log(`top languages: ${langs}`);
  console.log(`${changed} file(s) updated`);
} catch (err) {
  // Nothing has been written at this point, so a failed run never replaces good graphics.
  console.error(`update-stats failed: ${err.message}`);
  process.exit(1);
}
