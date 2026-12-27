// A read-only connector (MCP server) that lets Claude and the Morning board
// page read Life Bricks: family calendars plus the A/B school day.
//
// It lives at /mcp/<BOARD_KEY>. That address works like a password: anyone who
// has it can read these calendars, so keep it out of the repo. Changing the
// BOARD_KEY secret in Cloudflare shuts the old address off.
import { readFeed, eventsOn } from './src/calendar.js';
import { schoolDay, meetingsBetween } from './school.js';
import { gymPlans, GYM_SECTIONS } from './gym.js';
import { dinners } from './meals.js';

const ZONE = 'America/Detroit';
const MAX_DAYS = 14;

const TOOL = {
  name: 'get_days',
  title: 'Get days',
  description: 'Family calendar events (Cozi and Google) and the A/B school day, class times, meetings, Team Sports plans and planned dinners for up to 14 days in a row. Times are 24-hour Michigan time.',
  inputSchema: {
    type: 'object',
    properties: {
      start: { type: 'string', description: 'First day, YYYY-MM-DD. Leave out for today.' },
      days: { type: 'integer', minimum: 1, maximum: MAX_DAYS, description: 'How many days (default 7).' }
    }
  },
  annotations: { readOnlyHint: true, openWorldHint: false }
};

const eastern = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
});
const easternParts = d => Object.fromEntries(eastern.formatToParts(d).map(p => [p.type, p.value]));

// Cloudflare's clock is UTC, so turn "…T150000Z" stamps into Michigan time here.
export function toEastern(raw) {
  return raw.replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/g, (_, y, mo, d, h, mi, s) => {
    const p = easternParts(new Date(Date.UTC(+y, mo - 1, +d, +h, +mi, +s)));
    return `${p.year}${p.month}${p.day}T${p.hour}${p.minute}${p.second}`;
  });
}

function today() {
  const p = easternParts(new Date());
  return `${p.year}-${p.month}-${p.day}`;
}
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const isDate = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && addDays(s, 0) === s;

async function loadCalendar(urls, name, problems) {
  const lists = await Promise.all(urls.map(async (url, i) => {
    const label = urls.length > 1 ? `${name} calendar ${i + 1}` : name;
    try {
      const res = await fetch(url);
      const body = res.ok ? await res.text() : '';
      if (!body.includes('BEGIN:VCALENDAR')) { problems.push(`${label} did not load (${res.status})`); return []; }
      return readFeed(toEastern(body));
    } catch {
      problems.push(`${label} did not load`);   // never the error text: it can contain the private link
      return [];
    }
  }));
  // Kept apart: two feeds may reuse the same event ids.
  return lists;
}

export async function getDays(args, env, urls) {
  const start = args.start ?? today();
  const count = args.days ?? 7;
  if (!isDate(start)) throw new Error('start must be a date like 2027-01-04');
  if (!Number.isInteger(count) || count < 1 || count > MAX_DAYS) throw new Error(`days must be 1 to ${MAX_DAYS}`);
  const dates = Array.from({ length: count }, (_, i) => addDays(start, i));
  const problems = [];
  if (!urls.cozi.length) problems.push('Cozi is not set up');
  if (!urls.google.length) problems.push('Google Calendar is not set up');

  const shared = new Map();
  const why = e => (e?.status ? ` (${e.status})` : '');
  const [cozi, google, slots, gym, meals] = await Promise.all([
    loadCalendar(urls.cozi, 'Cozi', problems),
    loadCalendar(urls.google, 'Google', problems),
    meetingsBetween(start, dates[count - 1], env).catch(() => { problems.push('Meetings did not load'); return []; }),
    gymPlans().catch(e => { problems.push(`Team Sports plans did not load${why(e)}`); return {}; }),
    dinners(env).catch(e => { problems.push(`Meal plan did not load${why(e)}`); return null; })
  ]);
  const slotsFor = date => slots.filter(s => s.date === date);

  const days = await Promise.all(dates.map(async date => {
    const seen = new Set();
    const events = [];
    for (const [source, lists] of [['cozi', cozi], ['google', google]]) {
      for (const list of lists) for (const e of eventsOn(list, date)) {
        const key = `${e.label}|${e.start}`;   // Cozi repeats some Google events
        if (seen.has(key)) continue;
        seen.add(key);
        events.push({ title: e.label, start: e.start, end: e.end, allDay: e.isAllDay, place: e.location, people: e.people, source });
      }
    }
    events.sort((a, b) => (a.start || '').localeCompare(b.start || ''));
    let school = null;
    try { school = await schoolDay(date, env, { shared, slotsFor }); }
    catch { if (!problems.includes('School calendar did not load')) problems.push('School calendar did not load'); }
    const plans = {};
    for (const id of GYM_SECTIONS) { const p = gym[id]?.get(date); if (p) plans[id] = p; }
    return { date, school, events, plans, dinners: meals ? meals.get(date) || [] : null };
  }));
  return { days, problems };
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export async function handleMcp(request, env, urls) {
  if (request.method !== 'POST') return new Response('Use POST', { status: 405, headers: { Allow: 'POST' } });
  let msg;
  try { msg = await request.json(); } catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Not JSON' } }, 400); }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.method !== 'string') return json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Not a request' } }, 400);
  if (msg.id === undefined) return new Response(null, { status: 202 });
  const ok = result => json({ jsonrpc: '2.0', id: msg.id, result });

  if (msg.method === 'initialize') {
    const known = ['2025-11-25', '2025-06-18', '2025-03-26'];
    const asked = msg.params?.protocolVersion;
    return ok({ protocolVersion: known.includes(asked) ? asked : known[1], capabilities: { tools: {} }, serverInfo: { name: 'Life Bricks', version: '1.0.0' } });
  }
  if (msg.method === 'ping') return ok({});
  if (msg.method === 'tools/list') return ok({ tools: [TOOL] });
  if (msg.method === 'tools/call') {
    if (msg.params?.name !== TOOL.name) return json({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'No such tool' } });
    try { return ok({ content: [{ type: 'text', text: JSON.stringify(await getDays(msg.params.arguments || {}, env, urls)) }] }); }
    catch (e) { return ok({ content: [{ type: 'text', text: e.message }], isError: true }); }
  }
  return json({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Unknown method' } });
}
