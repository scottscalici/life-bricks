// Dinners from the loquesea meal planner (food/calendar.json in that repo),
// with each recipe's video or recipe link from food/meals.json.
// The planner saves by committing to main, so this reads GitHub, not the site.
// If loquesea is private, add a LOQUESEA_TOKEN secret: a GitHub token that can
// only read that one repo's contents.
const PATH = 'scottscalici/loquesea';
const PLAN = 'food/calendar.json';
const RECIPES = 'food/meals.json';

async function readFile(file, env) {
  const res = env.LOQUESEA_TOKEN
    ? await fetch(`https://api.github.com/repos/${PATH}/contents/${file}?ref=main`, {
        headers: { Authorization: `Bearer ${env.LOQUESEA_TOKEN}`, Accept: 'application/vnd.github.raw+json', 'User-Agent': 'life-bricks' }
      })
    : await fetch(`https://raw.githubusercontent.com/${PATH}/main/${file}`);
  if (!res.ok) throw Object.assign(new Error(file), { status: res.status });
  return res.json();
}

// A full https address, or '' for anything else (blank, a typo, http://...).
const httpsUrl = v => {
  if (typeof v !== 'string') return '';
  try { return new URL(v.trim()).protocol === 'https:' ? v.trim() : ''; } catch { return ''; }
};

// Recipe name -> its video, else its recipe link. The plan still loads if the
// recipe book doesn't; the dinners then just have no video.
async function recipeLinks(env) {
  const links = new Map();
  try {
    const recipes = await readFile(RECIPES, env);
    for (const r of Array.isArray(recipes) ? recipes : []) {
      if (typeof r?.name === 'string') links.set(r.name.trim(), httpsUrl(r.video) || httpsUrl(r.link));
    }
  } catch { /* no videos this time */ }
  return links;
}

export async function dinners(env) {
  const [plan, links] = await Promise.all([readFile(PLAN, env), recipeLinks(env)]);
  const byDate = new Map();
  for (const m of plan) {
    if (!m?.date || typeof m.meal !== 'string') continue;
    const sides = (Array.isArray(m.sides_included) ? m.sides_included : []).filter(s => typeof s === 'string' && s !== 'Main Dish');
    if (!byDate.has(m.date)) byDate.set(m.date, []);
    byDate.get(m.date).push({ meal: m.meal, sides, video: links.get(m.meal.trim()) || '' });
  }
  return byDate;
}
