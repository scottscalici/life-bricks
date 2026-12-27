// Dinners from the loquesea meal planner (food/calendar.json in that repo).
// The planner saves by committing to main, so this reads GitHub, not the site.
// If loquesea is private, add a LOQUESEA_TOKEN secret: a GitHub token that can
// only read that one repo's contents.
const PATH = 'scottscalici/loquesea';
const FILE = 'food/calendar.json';

export async function dinners(env) {
  const res = env.LOQUESEA_TOKEN
    ? await fetch(`https://api.github.com/repos/${PATH}/contents/${FILE}?ref=main`, {
        headers: { Authorization: `Bearer ${env.LOQUESEA_TOKEN}`, Accept: 'application/vnd.github.raw+json', 'User-Agent': 'life-bricks' }
      })
    : await fetch(`https://raw.githubusercontent.com/${PATH}/main/${FILE}`);
  if (!res.ok) throw Object.assign(new Error('meal plan'), { status: res.status });
  const byDate = new Map();
  for (const m of await res.json()) {
    if (!m?.date || typeof m.meal !== 'string') continue;
    const sides = (Array.isArray(m.sides_included) ? m.sides_included : []).filter(s => typeof s === 'string' && s !== 'Main Dish');
    if (!byDate.has(m.date)) byDate.set(m.date, []);
    byDate.get(m.date).push({ meal: m.meal, sides });
  }
  return byDate;
}
