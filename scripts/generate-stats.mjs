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
    login
    repositories(first: 100, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
      totalCount
      nodes {
        name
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
      contributionCalendar {
        totalContributions
        weeks {
          contributionDays {
            date
            contributionCount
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

function computeLongestStreak(weeks) {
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
  return longest;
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
  return sorted
    .map((item) => ({ ...item, pct: (item.size / grandTotal) * 100 }))
    .filter((item) => item.pct >= 0.1)
    .slice(0, 6);
}

function buildTelemetrySvg(user, longestStreak, languages) {
  const cc = user.contributionsCollection;
  const totalContribs = cc.contributionCalendar.totalContributions;
  const commits = cc.totalCommitContributions + cc.restrictedContributionsCount;
  const prs = cc.totalPullRequestContributions;

  const stats = [
    { label: 'Contributions (12m)', value: totalContribs.toLocaleString('en-US') },
    { label: 'Commits (12m)', value: commits.toLocaleString('en-US') },
    { label: 'Pull requests', value: prs.toLocaleString('en-US') },
    { label: 'Longest streak', value: `${longestStreak} days` },
  ];

  const statRows = stats
    .map((s, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = 36 + col * 185;
      const y = 70 + row * 56;
      return `
  <g transform="translate(${x}, ${y})">
    <text x="0" y="0" class="sans" font-size="24" font-weight="600" letter-spacing="-0.5" fill="#f8fafc">${escapeXml(s.value)}</text>
    <text x="0" y="18" class="sans" font-size="11.5" fill="#64748b">${escapeXml(s.label)}</text>
  </g>`;
    })
    .join('');

  // Stacked language bar (width 368) in restrained purple shades
  const purplePalette = ['#a78bfa', '#7c3aed', '#c4b5fd', '#5b21b6', '#ddd6fe', '#4c1d95'];
  const barWidth = 368;
  const totalTopPct = languages.reduce((s, l) => s + l.pct, 0) || 100;
  let barCursor = 0;
  const barSegments = languages
    .map((lang, i) => {
      const color = purplePalette[i % purplePalette.length];
      const segW = Math.max(4, (lang.pct / totalTopPct) * barWidth);
      const seg = `<rect x="${barCursor.toFixed(1)}" y="0" width="${segW.toFixed(1)}" height="7" fill="${color}" />`;
      barCursor += segW;
      return seg;
    })
    .join('');

  const langLegend = languages
    .map((lang, i) => {
      const color = purplePalette[i % purplePalette.length];
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = 446 + col * 190;
      const y = 84 + row * 28;
      return `
  <g transform="translate(${x}, ${y})">
    <circle cx="4" cy="4" r="3.5" fill="${color}" />
    <text x="15" y="8" class="sans" font-size="12.5" font-weight="500" fill="#cbd5e1">${escapeXml(lang.name)}</text>
    <text x="172" y="8" text-anchor="end" class="mono" font-size="11.5" fill="#64748b">${lang.pct.toFixed(1)}%</text>
  </g>`;
    })
    .join('');

  return `<svg width="850" height="176" viewBox="0 0 850 176" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="GitHub overview and languages for ${escapeXml(USERNAME)}">
  <defs>
    <linearGradient id="cardBg" x1="0" y1="0" x2="850" y2="176" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#04060e" />
      <stop offset="100%" stop-color="#080b16" />
    </linearGradient>
    <clipPath id="barClip">
      <rect width="${barWidth}" height="7" rx="3.5" />
    </clipPath>
  </defs>

  <style>
    .sans { font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; }
    .mono { font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
  </style>

  <rect width="850" height="176" rx="14" fill="url(#cardBg)" />
  <rect x="0.5" y="0.5" width="849" height="175" rx="13.5" stroke="#ffffff" stroke-opacity="0.09" />

  <line x1="418" y1="26" x2="418" y2="150" stroke="#ffffff" stroke-opacity="0.07" />

  <text x="36" y="34" class="mono" font-size="10.5" letter-spacing="1.2" fill="#94a3b8">ACTIVITY</text>
  ${statRows}

  <text x="446" y="34" class="mono" font-size="10.5" letter-spacing="1.2" fill="#94a3b8">LANGUAGES</text>

  <g transform="translate(446, 52)" clip-path="url(#barClip)">
    <rect width="${barWidth}" height="7" fill="#111827" />
    ${barSegments}
  </g>

  ${langLegend}
</svg>
`;
}

async function main() {
  const user = await fetchGitHubData();
  const longestStreak = computeLongestStreak(user.contributionsCollection.contributionCalendar.weeks);
  const languages = computeLanguages(user.repositories.nodes);

  const outDir = path.resolve(process.cwd(), 'assets');
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, 'telemetry.svg'), buildTelemetrySvg(user, longestStreak, languages), 'utf8');

  console.log(`Generated telemetry.svg for ${USERNAME} (${languages.length} languages).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
