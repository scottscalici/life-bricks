// Cloudflare Worker for Life Bricks. The built app (dist/) is served as-is;
// only /api/cozi, /api/google and /api/school run code.
//
// /api/cozi returns the family Cozi calendar. Its private link lives in the
// COZI_FEED_URL secret, never in the repo. Anyone holding the link can read the
// calendar, so this only answers requests carrying the DASHBOARD_KEY
// passphrase in the X-Dashboard-Key header.
//
// /api/google returns your Google Calendar the same way, from the
// GOOGLE_FEED_URL secret: the calendar's "Secret address in iCal format".
// Several calendars can be listed, separated by spaces or commas.
//
// /api/school?date=YYYY-MM-DD returns that day's A/B cycle, class periods and
// meetings from the Sitio de Español Firebase project (see school.js). Meetings
// include student emails, so it needs the same passphrase.
import { schoolDay } from './school.js';

function text(body, status, type = 'text/plain') {
  return new Response(body, { status, headers: { 'Content-Type': type, 'Cache-Control': 'no-store' } });
}

// Compare without stopping at the first different character.
function sameKey(given, expected) {
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i];
  return diff === 0;
}

// webcal:// is how calendar apps hand out these links; it's plain https underneath.
const feedUrls = value => String(value || '').split(/[\s,]+/).filter(Boolean).map(u => u.replace(/^webcal:/i, 'https:'));

// Fetches the iCalendar feed(s) in the secret `varName`. 404 = not set up.
async function handleFeed(request, env, varName, name) {
  if (!env.DASHBOARD_KEY) return text('Life Bricks passphrase is not set up yet.', 500);
  if (!sameKey(request.headers.get('x-dashboard-key') || '', env.DASHBOARD_KEY)) return text('Wrong passphrase', 401);
  const urls = feedUrls(env[varName]);
  if (!urls.length) return text(`${name} is not set up on this site yet (add the ${varName} secret).`, 404);
  const feeds = await Promise.all(urls.map(async url => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${name} feed failed (${res.status})`);
    return res.text();
  })).catch(e => e);
  if (feeds instanceof Error) return text(feeds.message, 502);
  return text(feeds.join('\r\n'), 200, 'text/calendar; charset=utf-8');
}

async function handleSchool(request, env) {
  if (!env.DASHBOARD_KEY) return text('Life Bricks passphrase is not set up yet.', 500);
  if (!sameKey(request.headers.get('x-dashboard-key') || '', env.DASHBOARD_KEY)) return text('Wrong passphrase', 401);
  const date = new URL(request.url).searchParams.get('date') || '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return text('Use ?date=YYYY-MM-DD', 400);
  try {
    return text(JSON.stringify(await schoolDay(date, env)), 200, 'application/json');
  } catch (e) {
    return text(JSON.stringify({ error: e.message }), 502, 'application/json');
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/cozi') return handleFeed(request, env, 'COZI_FEED_URL', 'Cozi');
    if (pathname === '/api/google') return handleFeed(request, env, 'GOOGLE_FEED_URL', 'Google Calendar');
    if (pathname === '/api/school') return handleSchool(request, env);
    return env.ASSETS.fetch(request);
  }
};
