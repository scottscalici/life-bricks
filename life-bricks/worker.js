// Cloudflare Worker for Life Bricks. The built app (dist/) is served as-is;
// only /api/* and /mcp/* run code.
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
// meetings from the Sitio de Español Firebase project (see school.js).
// It needs the same passphrase.
//
// /mcp/<BOARD_KEY> is a read-only connector for Claude (see mcp.js).
import { schoolDay } from './school.js';
import { handleMcp } from './mcp.js';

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

// A name for a feed link that's safe to show: Google links contain the
// calendar's id (often an email address) before the private part.
function feedLabel(url, i) {
  const m = url.match(/\/calendar\/ical\/([^/]+)\//);
  return m ? `calendar ${i + 1} (${decodeURIComponent(m[1])})` : `calendar ${i + 1}`;
}

// Fetches the iCalendar feed(s) in the secret `varName`. 404 = not set up.
// Each link loads on its own: a broken one is reported in the X-Feed-Problems
// header (JSON list) instead of hiding the calendars that work.
async function handleFeed(request, env, varName, name) {
  if (!env.DASHBOARD_KEY) return text('Life Bricks passphrase is not set up yet.', 500);
  if (!sameKey(request.headers.get('x-dashboard-key') || '', env.DASHBOARD_KEY)) return text('Wrong passphrase', 401);
  const urls = feedUrls(env[varName]);
  if (!urls.length) return text(`${name} is not set up on this site yet (add the ${varName} secret).`, 404);
  const results = await Promise.all(urls.map(async (url, i) => {
    const label = urls.length > 1 ? feedLabel(url, i) : 'feed';
    try {
      const res = await fetch(url);
      if (!res.ok) return { problem: `${label} failed (${res.status}) - check its link` };
      const body = await res.text();
      if (!body.includes('BEGIN:VCALENDAR')) return { problem: `${label} didn't return a calendar - check its link` };
      return { body };
    } catch (e) {
      return { problem: `${label}: ${e.message}` };
    }
  }));
  const feeds = results.filter(r => r.body).map(r => r.body);
  const problems = results.filter(r => r.problem).map(r => r.problem);
  if (!feeds.length) return text(`${name} ${problems.join('; ')}`, 502);
  return new Response(feeds.join('\r\n'), { status: 200, headers: {
    'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Feed-Problems': encodeURIComponent(JSON.stringify(problems))
  } });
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
    if (pathname.startsWith('/mcp/')) {
      const key = pathname.slice(5).replace(/\/$/, '');
      if (!env.BOARD_KEY || env.BOARD_KEY.length < 24 || !sameKey(key, env.BOARD_KEY)) return text('Not found', 404);
      return handleMcp(request, env, { cozi: feedUrls(env.COZI_FEED_URL), google: feedUrls(env.GOOGLE_FEED_URL) });
    }
    // Claude looks here for a sign-in page; there isn't one.
    if (pathname.startsWith('/mcp') || pathname.startsWith('/.well-known/')) return text('Not found', 404);
    return env.ASSETS.fetch(request);
  }
};
