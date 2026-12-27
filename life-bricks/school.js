// /api/school?date=YYYY-MM-DD for Life Bricks: that day's A/B cycle, class
// periods and meetings, read from the Sitio de Español Firebase project
// (senorplus-1926c) through Firestore's REST API:
//   config/academic_year_YYYY_YYYY  { map: [{ fecha, ciclo, dia, status, note }] }
//   config/class_schedule           { blocks: [{ section: "1B", start, end }] }
//   schedule_overrides/{date}       { blocks: [...] }  one-day bell schedule changes
//                                   (optional: skipped if Firebase won't share it)
//   booking_slots (where date == ...)  meeting times and types from the spanish-school
//                                   scheduler. Who booked and their notes live in
//                                   `bookings`, which only the signed-in teacher can read.
// Classes are the sections whose trailing letter matches the day's cycle, plus
// your own prep/lunch/gym blocks from schedule.js.
import { MY_SCHEDULE } from './schedule.js';

const PROJECT = 'senorplus-1926c';
const BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const MEETING_LABELS = { AMES: 'AMES meeting', CAS: 'CAS interview', EE: 'Extended Essay' };

// Firestore REST wraps every value in its type ({ stringValue: "A" }); unwrap it.
function fromFirestore(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  if ('mapValue' in v) return fields(v.mapValue.fields);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFirestore);
  return null;
}
export function fields(f = {}) {
  return Object.fromEntries(Object.entries(f).map(([k, v]) => [k, fromFirestore(v)]));
}

function withKey(url, env) {
  return env.SENORPLUS_API_KEY ? `${url}${url.includes('?') ? '&' : '?'}key=${env.SENORPLUS_API_KEY}` : url;
}

// `optional` reads give up quietly when Firebase denies access (403), e.g.
// schedule_overrides, which Sitio de Español's rules don't make public.
async function getDoc(path, env, { optional = false } = {}) {
  const res = await fetch(withKey(`${BASE}/${path}`, env));
  if (res.status === 404 || (optional && res.status === 403)) return null;
  if (!res.ok) throw new Error(`Firestore ${path} (${res.status})`);
  return fields((await res.json()).fields);
}

// The rest of the school day still shows if meetings can't be read.
async function meetingsOn(date, env) {
  return meetingsBetween(date, date, env);
}

export async function meetingsBetween(first, last, env) {
  const res = await fetch(withKey(`${BASE}:runQuery`, env), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: 'booking_slots' }],
      where: { compositeFilter: { op: 'AND', filters: [['GREATER_THAN_OR_EQUAL', first], ['LESS_THAN_OR_EQUAL', last]].map(([op, day]) => (
        { fieldFilter: { field: { fieldPath: 'date' }, op, value: { stringValue: day } } })) } }
    } })
  });
  if (!res.ok) {
    console.error(`Firestore booking_slots (${res.status})`);
    return [];
  }
  return (await res.json()).filter(r => r.document).map(r => fields(r.document.fields));
}

// Same rule as the scheduler: school years start in July.
export function academicYearDoc(date) {
  const [y, m] = date.split('-').map(Number);
  return m >= 7 ? `academic_year_${y}_${y + 1}` : `academic_year_${y - 1}_${y}`;
}

const hhmm = mins => `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
const sectionKey = b => (b.section || '').trim().toUpperCase();

// `shared` (a Map) lets several dates reuse the two config reads; `slotsFor`
// supplies meetings already loaded for a range of dates.
export async function schoolDay(date, env, { shared = new Map(), slotsFor = null } = {}) {
  const once = path => {
    if (!shared.has(path)) shared.set(path, getDoc(path, env));
    return shared.get(path);
  };
  const [year, schedule, override, slots] = await Promise.all([
    once(`config/${academicYearDoc(date)}`),
    once('config/class_schedule'),
    getDoc(`schedule_overrides/${date}`, env, { optional: true }),
    slotsFor ? slotsFor(date) : meetingsOn(date, env)
  ]);
  const day = (year?.map || []).find(d => d.fecha === date) || null;
  const ciclo = day && (day.status || 'school') === 'school' && day.ciclo ? String(day.ciclo).toUpperCase() : null;

  // An override replaces only the sections it lists (see sitiodeespanol classSchedule.js).
  const overrides = new Map((override?.blocks || []).map(b => [sectionKey(b), b]));
  const blocks = (schedule?.blocks || []).map(b => overrides.get(sectionKey(b)) || b);
  overrides.forEach((b, k) => { if (!blocks.some(x => sectionKey(x) === k)) blocks.push(b); });
  const mine = ciclo ? MY_SCHEDULE.filter(b => b.cycles.includes(ciclo)) : [];
  const mySections = new Set(mine.map(sectionKey).filter(Boolean));
  const spanish = ciclo
    ? blocks.filter(b => b.start && b.end && sectionKey(b).endsWith(ciclo) && !mySections.has(sectionKey(b)))
        .map(b => ({ section: sectionKey(b), start: b.start, end: b.end, label: `Spanish ${sectionKey(b)}`, kind: 'spanish' }))
    : [];
  const classes = [...spanish, ...mine.map(b => ({ section: sectionKey(b), start: b.start, end: b.end, label: b.label, kind: b.kind }))]
    .sort((a, b) => a.start.localeCompare(b.start));

  const meetings = slots
    .filter(b => Number.isFinite(b.startMins) && Number.isFinite(b.endMins))
    .map(b => ({
      start: hhmm(b.startMins), end: hhmm(b.endMins),
      type: b.meetingType || '', label: MEETING_LABELS[b.meetingType] || b.meetingType || 'Meeting'
    }))
    .sort((a, b) => a.start.localeCompare(b.start));

  return { date, ciclo, dia: day?.dia ?? null, status: day ? (day.status || 'school') : null, note: day?.note || '', classes, meetings };
}
