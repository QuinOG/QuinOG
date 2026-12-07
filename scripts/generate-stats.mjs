import fs from 'node:fs/promises';
import path from 'node:path';

const USERNAME = process.env.GITHUB_USERNAME || 'QuinOG';
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;

if (!TOKEN) {
  console.error('Missing GITHUB_TOKEN or GH_TOKEN environment variable.');
  process.exit(1);
}

const QUERY = `
query($login: String!) {
  user(login: $login) {
    name
    login
    followers { totalCount }
    repositories(first: 100, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
      totalCount
      nodes {
        name
        stargazerCount
        forkCount
        languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
          edges {
            size
            node {
              name
              color
            }
          }
        }
      }
    }
    contributionsCollection {
      totalCommitContributions
      restrictedContributionsCount
      totalPullRequestContributions
      totalIssueContributions
      contributionCalendar {
        totalContributions
        weeks {
          firstDay
          contributionDays {
            date
            contributionCount
            weekday
          }
        }
      }
    }
  }
}
`;

async function fetchGitHubData() {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      'User-Agent': 'QuinOG-Profile-Generator',
    },
    body: JSON.stringify({ query: QUERY, variables: { login: USERNAME } }),
  });

  if (!res.ok) {
    throw new Error(`GitHub GraphQL error: ${res.status} ${await res.text()}`);
  }

  const json = await res.json();
  if (json.errors) {
    throw new Error(`GraphQL errors: ${JSON.stringify(json.errors)}`);
  }
  return json.data.user;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function computeStreaks(weeks) {
  const days = weeks.flatMap((w) => w.contributionDays);
  let longest = 0;
  let running = 0;

  for (const d of days) {
    if (d.contributionCount > 0) {
      running += 1;
      if (running > longest) longest = running;
    } else {
      running = 0;
    }
  }

  // Current streak: count backwards from today (allow today to be 0 if yesterday was active)
  let current = 0;
  let idx = days.length - 1;
  if (idx >= 0 && days[idx].contributionCount === 0) {
    idx -= 1;
  }
  while (idx >= 0 && days[idx].contributionCount > 0) {
    current += 1;
    idx -= 1;
  }

  return { current, longest, days };
}

function computeLanguages(repos) {
  const totals = new Map();
  for (const repo of repos) {
    for (const edge of repo.languages.edges) {
      const name = edge.node.name;
      const color = edge.node.color || '#a78bfa';
      const prev = totals.get(name) || { name, color, size: 0 };
      prev.size += edge.size;
      totals.set(name, prev);
    }
  }

  const sorted = [...totals.values()].sort((a, b) => b.size - a.size);
  const grandTotal = sorted.reduce((sum, item) => sum + item.size, 0) || 1;
  const top = sorted
    .map((item) => ({
      ...item,
      pct: (item.size / grandTotal) * 100,
    }))
    .filter((item) => item.pct >= 0.1)
    .slice(0, 6);

  return top;
}

function buildTelemetrySvg(user, streaks, languages) {
  const cc = user.contributionsCollection;
  const totalContribs = cc.contributionCalendar.totalContributions;
  const commits = cc.totalCommitContributions + cc.restrictedContributionsCount;
  const prs = cc.totalPullRequestContributions;
  const publicRepos = user.repositories.totalCount;
  const stars = user.repositories.nodes.reduce((s, r) => s + r.stargazerCount, 0);

  const metrics = [
    { label: 'CONTRIBUTIONS (12M)', value: totalContribs.toLocaleString('en-US'), accent: '#5eead4' },
    { label: 'COMMITS (12M)', value: commits.toLocaleString('en-US'), accent: '#a78bfa' },
    { label: 'PULL REQUESTS', value: prs.toLocaleString('en-US'), accent: '#60a5fa' },
    { label: 'LONGEST STREAK', value: `${streaks.longest}d`, accent: '#facc15' },
    { label: 'CURRENT STREAK', value: `${streaks.current}d`, accent: '#5eead4' },
    { label: 'PUBLIC REPOS', value: `${publicRepos}${stars > 0 ? ` · ${stars}★` : ''}`, accent: '#a78bfa' },
  ];

  const metricTiles = metrics
    .map((m, i) => {
      const col = i % 3;
      const row = Math.floor(i / 3);
      const x = 28 + col * 130;
      const y = 64 + row * 72;
      return `
    <g transform="translate(${x}, ${y})">
      <rect width="120" height="60" rx="11" fill="#0b1020" stroke="#ffffff" stroke-opacity="0.08" />
      <rect x="12" y="11" width="18" height="2.5" rx="1.25" fill="${m.accent}" />
      <text x="12" y="34" class="font-sans" font-size="20" font-weight="700" fill="#f5f7ff">${escapeXml(m.value)}</text>
      <text x="12" y="50" class="font-mono" font-size="8.2" letter-spacing="0.7" fill="#7b859d">${escapeXml(m.label)}</text>
    </g>`;
    })
    .join('');

  // Stacked language bar (width 368)
  const barWidth = 368;
  const totalTopPct = languages.reduce((s, l) => s + l.pct, 0) || 100;
  let barCursor = 0;
  const barSegments = languages
    .map((lang) => {
      const segW = Math.max(4, (lang.pct / totalTopPct) * barWidth);
      const seg = `<rect x="${barCursor.toFixed(1)}" y="0" width="${segW.toFixed(1)}" height="10" fill="${lang.color}" />`;
      barCursor += segW;
      return seg;
    })
    .join('');

  const langLegend = languages
    .map((lang, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = 454 + col * 188;
      const y = 104 + row * 32;
      return `
    <g transform="translate(${x}, ${y})">
      <circle cx="5" cy="5" r="4.2" fill="${lang.color}" />
      <text x="16" y="9" class="font-sans" font-size="12.5" font-weight="600" fill="#e2e8f0">${escapeXml(lang.name)}</text>
      <text x="172" y="9" text-anchor="end" class="font-mono" font-size="11.5" fill="#7b859d">${lang.pct.toFixed(1)}%</text>
    </g>`;
    })
    .join('');

  const stamp = new Date().toISOString().slice(0, 10);

  return `<svg width="850" height="236" viewBox="0 0 850 236" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="GitHub telemetry and language breakdown for ${escapeXml(USERNAME)}">
  <defs>
    <linearGradient id="panelBg" x1="0" y1="0" x2="850" y2="236" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#050814" />
      <stop offset="100%" stop-color="#090d1c" />
    </linearGradient>
    <clipPath id="langBarClip">
      <rect width="${barWidth}" height="10" rx="5" />
    </clipPath>
  </defs>

  <style>
    .font-sans { font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; }
    .font-mono { font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
  </style>

  <rect width="850" height="236" rx="16" fill="url(#panelBg)" />
  <rect x="0.5" y="0.5" width="849" height="235" rx="15.5" stroke="#ffffff" stroke-opacity="0.1" />

  <!-- Vertical divider -->
  <line x1="432" y1="24" x2="432" y2="212" stroke="#ffffff" stroke-opacity="0.08" />

  <!-- Left header -->
  <text x="28" y="34" class="font-mono" font-size="10.5" letter-spacing="1.4" fill="#a78bfa">GITHUB TELEMETRY</text>
  <text x="28" y="51" class="font-sans" font-size="12" fill="#7b859d">Rolling 12-month activity across ${escapeXml(USERNAME)}</text>

  ${metricTiles}

  <!-- Right header -->
  <text x="454" y="34" class="font-mono" font-size="10.5" letter-spacing="1.4" fill="#5eead4">LANGUAGE DISTRIBUTION</text>
  <text x="454" y="51" class="font-sans" font-size="12" fill="#7b859d">Non-fork public repositories by byte share</text>

  <!-- Stacked bar -->
  <g transform="translate(454, 68)" clip-path="url(#langBarClip)">
    <rect width="${barWidth}" height="10" fill="#111827" />
    ${barSegments}
  </g>

  ${langLegend}

  <!-- Footer stamp -->
  <text x="822" y="216" text-anchor="end" class="font-mono" font-size="9.5" fill="#64748b">AUTO-SYNCED ${stamp} · GITHUB ACTIONS</text>
</svg>
`;
}

function levelColor(count, maxCount) {
  if (count === 0) return '#0f1426';
  const ratio = count / Math.max(1, maxCount);
  if (ratio <= 0.25) return '#2e1065';
  if (ratio <= 0.5) return '#5b21b6';
  if (ratio <= 0.75) return '#8b5cf6';
  return '#d8b4fe';
}

function buildActivitySvg(user) {
  const calendar = user.contributionsCollection.contributionCalendar;
  const weeks = calendar.weeks.slice(-52);
  const allDays = weeks.flatMap((w) => w.contributionDays);
  const maxCount = Math.max(1, ...allDays.map((d) => d.contributionCount));

  const startX = 48;
  const startY = 58;
  const cell = 11.5;
  const gap = 3.4;
  const step = cell + gap;

  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  let lastMonth = -1;
  const monthLabels = [];
  const cells = [];

  weeks.forEach((week, wIdx) => {
    const x = startX + wIdx * step;
    const firstDate = new Date(`${week.firstDay}T00:00:00Z`);
    const m = firstDate.getUTCMonth();
    if (m !== lastMonth && wIdx < weeks.length - 1) {
      monthLabels.push(
        `<text x="${x.toFixed(1)}" y="48" class="font-mono" font-size="9.5" fill="#7b859d">${monthNames[m]}</text>`
      );
      lastMonth = m;
    }

    week.contributionDays.forEach((day) => {
      const y = startY + day.weekday * step;
      const fill = levelColor(day.contributionCount, maxCount);
      cells.push(
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${cell}" height="${cell}" rx="2.6" fill="${fill}"><title>${day.date}: ${day.contributionCount} contributions</title></rect>`
      );
    });
  });

  const legendColors = ['#0f1426', '#2e1065', '#5b21b6', '#8b5cf6', '#d8b4fe'];
  const legendSwatches = legendColors
    .map(
      (c, i) =>
        `<rect x="${736 + i * 14}" y="18" width="10" height="10" rx="2.2" fill="${c}" />`
    )
    .join('');

  return `<svg width="850" height="178" viewBox="0 0 850 178" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="52-week contribution heatmap for ${escapeXml(USERNAME)}">
  <defs>
    <linearGradient id="actBg" x1="0" y1="0" x2="850" y2="178" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#050814" />
      <stop offset="100%" stop-color="#080c1a" />
    </linearGradient>
  </defs>

  <style>
    .font-sans { font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; }
    .font-mono { font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
  </style>

  <rect width="850" height="178" rx="16" fill="url(#actBg)" />
  <rect x="0.5" y="0.5" width="849" height="177" rx="15.5" stroke="#ffffff" stroke-opacity="0.1" />

  <text x="24" y="27" class="font-mono" font-size="10.5" letter-spacing="1.4" fill="#60a5fa">CONTRIBUTION MATRIX</text>
  <text x="184" y="27" class="font-sans" font-size="12" fill="#7b859d">${calendar.totalContributions.toLocaleString('en-US')} contributions in the last 52 weeks</text>

  <text x="728" y="26.5" text-anchor="end" class="font-mono" font-size="9" fill="#64748b">LESS</text>
  ${legendSwatches}
  <text x="812" y="26.5" class="font-mono" font-size="9" fill="#64748b">MORE</text>

  <!-- Weekday labels -->
  <text x="24" y="${(startY + 1 * step + 9).toFixed(1)}" class="font-mono" font-size="9" fill="#64748b">Mon</text>
  <text x="24" y="${(startY + 3 * step + 9).toFixed(1)}" class="font-mono" font-size="9" fill="#64748b">Wed</text>
  <text x="24" y="${(startY + 5 * step + 9).toFixed(1)}" class="font-mono" font-size="9" fill="#64748b">Fri</text>

  ${monthLabels.join('\n  ')}
  ${cells.join('\n  ')}
</svg>
`;
}

async function main() {
  const user = await fetchGitHubData();
  const streaks = computeStreaks(user.contributionsCollection.contributionCalendar.weeks);
  const languages = computeLanguages(user.repositories.nodes);

  const outDir = path.resolve(process.cwd(), 'assets');
  await fs.mkdir(outDir, { recursive: true });

  await fs.writeFile(path.join(outDir, 'telemetry.svg'), buildTelemetrySvg(user, streaks, languages), 'utf8');
  await fs.writeFile(path.join(outDir, 'activity.svg'), buildActivitySvg(user), 'utf8');

  console.log(
    `Generated telemetry.svg and activity.svg for ${USERNAME} (${user.contributionsCollection.contributionCalendar.totalContributions} contributions, ${languages.length} languages).`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
