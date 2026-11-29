export const CONFIG = {
  // Served by worker.js, which keeps the Cozi link as a Cloudflare secret.
  coziUrl: '/api/cozi',
  pixelsPerMinute: 2,
  dayStartHour: 7,
  totalHours: 15,
  weatherApiKey: import.meta.env.VITE_WEATHER_API_KEY || ''
};

// The passphrase matches the DASHBOARD_KEY secret in Cloudflare; this browser
// asks for it once. A wrong or changed one gets a 401: ask again and retry once.
function getDashboardKey(message = 'Life Bricks passphrase:') {
  let key = localStorage.getItem('dashboard_key');
  if (!key) {
    key = prompt(message);
    if (key) localStorage.setItem('dashboard_key', key.trim());
  }
  return key;
}

// Calls one of worker.js's passphrase-protected /api paths.
async function fetchWithKey(url) {
  const send = () => fetch(url, { headers: { 'X-Dashboard-Key': getDashboardKey() || '' } });
  let res = await send();
  if (res.status === 401) {
    localStorage.removeItem('dashboard_key');
    if (getDashboardKey("That passphrase didn't work. Life Bricks passphrase:")) res = await send();
  }
  return res;
}

export function fetchCozi() {
  return fetchWithKey(CONFIG.coziUrl);
}

// Your Google Calendar(s), from the GOOGLE_FEED_URL secret. 404 = not set up.
export function fetchGoogle() {
  return fetchWithKey('/api/google');
}

// { ciclo, dia, status, note, classes: [{section, start, end}], meetings: [{start, end, label, student, block, notes}] }
export async function fetchSchoolDay(date) {
  const res = await fetchWithKey(`/api/school?date=${date}`);
  const body = await res.text();
  let data = null;
  try { data = JSON.parse(body); } catch { /* worker.js sends plain-text errors */ }
  if (!res.ok) throw new Error((data && data.error) || body.trim() || `School info failed (${res.status})`);
  return data || {};
}
  
  export function getMinutesFromStart(timeStr) {
    if (!timeStr || !timeStr.includes(':')) return 0;
    const [h, m] = timeStr.split(':').map(Number);
    return ((h - CONFIG.dayStartHour) * 60) + m;
  }
  
  export function addMinutes(timeStr, minsToAdd) {
    if (!timeStr || !timeStr.includes(':')) return '00:00';
    const [h, m] = timeStr.split(':').map(Number);
    const date = new Date();
    date.setHours(h, m + minsToAdd);
    return date.toTimeString().slice(0, 5);
  }
  
  export function subtractMinutes(timeStr, minsToSubtract) {
    if (!timeStr || !timeStr.includes(':')) return '00:00';
    const [h, m] = timeStr.split(':').map(Number);
    const date = new Date();
    date.setHours(h, m - minsToSubtract);
    return date.toTimeString().slice(0, 5);
  }
  
  export function format12Hour(timeStr) {
    if (!timeStr || !timeStr.includes(':')) return '';
    let [h, m] = timeStr.split(':').map(Number);
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${h}:${m.toString().padStart(2, '0')} ${ampm}`;
  }
  
  export function extractCoordinates(mapsLink) {
    if (!mapsLink) return null;
    const urlMatch = mapsLink.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (urlMatch) return { lat: urlMatch[1], lon: urlMatch[2] };
    const rawMatch = mapsLink.match(/^(-?\d+\.\d+)[,\s]+(-?\d+\.\d+)$/);
    if (rawMatch) return { lat: rawMatch[1], lon: rawMatch[2] };
    return null;
  }
  
  export function getLocalDateString(dateObj = new Date()) {
    return `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}-${String(dateObj.getDate()).padStart(2, '0')}`;
  }

// "20261201T150000Z" (UTC, common in Google feeds) -> "20261201T100000" in this
// browser's time zone; local and all-day stamps are returned unchanged.
function toLocalStamp(stamp) {
  const m = stamp.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (!m) return stamp;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// ---------- Saved places for calendar events ----------

// Words too common to tell places apart ("Dakota High School" vs "Dakota Gym").
const PLACE_STOPWORDS = new Set(['the', 'a', 'an', 'of', 'at', 'and', 'high', 'school', 'jr', 'junior', 'middle', 'elementary', 'center', 'centre']);
const placeWords = text => (text || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(w => w && !PLACE_STOPWORDS.has(w));

// The saved place (venue) a calendar event's location refers to: every main word
// of the place's name must appear in the location, e.g. "Dakota Gym" matches
// "Dakota High School (Main Gym)". The place with the most matching words wins.
export function matchVenue(location, venues) {
  const whereWords = placeWords(location);
  const where = new Set(whereWords);
  if (!where.size) return null;
  // Spacing differences don't matter: "Bootcamp" matches "Boot Camp" and vice versa.
  const squashed = whereWords.join('');
  // Most matching words wins; on a tie, the place named earlier in the location
  // ("Richards Middle School, Fraser" is Richards, not a place called "Fraser").
  let best = null, bestScore = 0, bestPos = Infinity;
  (venues || []).forEach(v => {
    const words = placeWords(v.name);
    const matches = words.length && (words.every(w => where.has(w)) || squashed.includes(words.join('')));
    if (!matches) return;
    const pos = Math.min(...words.map(w => { const i = whereWords.indexOf(w); return i < 0 ? Infinity : i; }));
    if (words.length > bestScore || (words.length === bestScore && pos < bestPos)) { best = v; bestScore = words.length; bestPos = pos; }
  });
  return best;
}

// ---------- iCalendar (Cozi, Google) ----------

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const DAY_MS = 86400000;
const stampDate = stamp => stamp.slice(0, 8);                          // "20261201T..." -> "20261201"
const toDate = ymd => new Date(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8), 12);
const dayNumber = d => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);

// One field of a VEVENT block: { params, value } or null.
function icsField(block, name) {
  const m = block.match(new RegExp(`(?:^|\n)${name}((?:;[^:\r\n]*)?):([^\r\n]*)`));
  return m ? { params: m[1], value: m[2].trim() } : null;
}
function icsFields(block, name) {
  return [...block.matchAll(new RegExp(`(?:^|\n)${name}((?:;[^:\r\n]*)?):([^\r\n]*)`, 'g'))].map(m => ({ params: m[1], value: m[2].trim() }));
}

// Does a repeating event (its RRULE) have an occurrence on `target` (a Date)?
// Handles DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, UNTIL, COUNT, BYDAY
// (including "2MO" = 2nd Monday, "-1FR" = last Friday) and BYMONTHDAY.
function repeatsOn(rule, first, target) {
  const parts = Object.fromEntries(rule.split(';').map(p => p.split('=')));
  const freq = parts.FREQ;
  const interval = Math.max(1, parseInt(parts.INTERVAL || '1', 10));
  const count = parts.COUNT ? parseInt(parts.COUNT, 10) : null;
  const until = parts.UNTIL ? stampDate(toLocalStamp(parts.UNTIL)) : null;
  const bydays = (parts.BYDAY || '').split(',').filter(Boolean).map(code => {
    const m = code.match(/^([+-]?\d+)?([A-Z]{2})$/);
    return m ? { nth: m[1] ? parseInt(m[1], 10) : null, dow: DAY_CODES.indexOf(m[2]) } : null;
  }).filter(Boolean);
  const monthDays = (parts.BYMONTHDAY || '').split(',').filter(Boolean).map(Number);
  if (until && dayNumber(target) > dayNumber(toDate(until))) return false;

  const firstDay = dayNumber(first);
  const weekStart = n => n - ((new Date(n * DAY_MS).getUTCDay() + 6) % 7);   // weeks start Monday
  const nthWeekdayMatches = (d, nth) => {
    if (nth > 0) return Math.ceil(d.getDate() / 7) === nth;
    const daysInMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    return Math.ceil((daysInMonth - d.getDate() + 1) / 7) === -nth;
  };
  const isOccurrence = d => {
    const n = dayNumber(d);
    if (n < firstDay) return false;
    const months = (d.getFullYear() - first.getFullYear()) * 12 + d.getMonth() - first.getMonth();
    if (freq === 'DAILY') return (n - firstDay) % interval === 0 && (!bydays.length || bydays.some(b => b.dow === d.getDay()));
    if (freq === 'WEEKLY') {
      if (((weekStart(n) - weekStart(firstDay)) / 7) % interval !== 0) return false;
      return bydays.length ? bydays.some(b => b.dow === d.getDay()) : d.getDay() === first.getDay();
    }
    if (freq === 'MONTHLY') {
      if (months % interval !== 0) return false;
      if (bydays.length) return bydays.some(b => b.dow === d.getDay() && (b.nth === null || nthWeekdayMatches(d, b.nth)));
      if (monthDays.length) return monthDays.includes(d.getDate());
      return d.getDate() === first.getDate();
    }
    if (freq === 'YEARLY') {
      if ((d.getFullYear() - first.getFullYear()) % interval !== 0 || d.getMonth() !== first.getMonth()) return false;
      return monthDays.length ? monthDays.includes(d.getDate()) : d.getDate() === first.getDate();
    }
    return false;
  };
  if (!isOccurrence(target)) return false;
  if (count === null) return true;
  // COUNT: is `target` within the first `count` occurrences? (Checks at most ~10 years of days.)
  let seen = 0;
  for (let n = firstDay; n <= dayNumber(target) && n - firstDay < 3700; n++) {
    if (isOccurrence(new Date(n * DAY_MS + DAY_MS / 2))) seen++;
    if (seen > count) return false;
  }
  return true;
}

// iCalendar text escapes commas, semicolons, backslashes and line breaks.
const icsText = v => (v || '').replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').trim();

// The events in an iCalendar feed (Cozi, Google) that happen on `currentDate`
// (YYYY-MM-DD): [{ id, label, start, end, isAllDay, location, people, description }]. Repeating events are
// expanded; a single date that was moved or cancelled in a series (a separate
// entry with RECURRENCE-ID) replaces that date's regular occurrence.
// With `explain` (an array), also records why each nearby event was shown or
// left out, for the ?check=calendars view.
export function eventsForDate(rawText, currentDate, explain = null) {
  if (!rawText || !rawText.includes("BEGIN:VCALENDAR")) return [];
  const cleanText = rawText.replace(/\r?\n[ \t]/g, '');
  const target = toDate(currentDate.replace(/-/g, ''));
  const targetNum = dayNumber(target);

  const events = cleanText.split("BEGIN:VEVENT").slice(1).map(block => block.split("END:VEVENT")[0]).map(block => {
    const summary = icsField(block, 'SUMMARY');
    const dtStart = icsField(block, 'DTSTART');
    if (!summary || !dtStart) return null;
    const dtEnd = icsField(block, 'DTEND');
    const recurrenceId = icsField(block, 'RECURRENCE-ID');
    return {
      uid: icsField(block, 'UID')?.value || '',
      label: icsText(summary.value),
      location: icsText(icsField(block, 'LOCATION')?.value),
      description: icsText(icsField(block, 'DESCRIPTION')?.value).slice(0, 200),
      // Guests (Google) / family members (Cozi): the CN= name, else the email before "@".
      people: [...new Set(icsFields(block, 'ATTENDEE').map(f => {
        const cn = f.params.match(/;CN="?([^";:]+)"?/i);
        return cn ? cn[1].trim() : f.value.replace(/^mailto:/i, '').split('@')[0];
      }).filter(Boolean))].join(', '),
      startStamp: toLocalStamp(dtStart.value),
      endStamp: dtEnd ? toLocalStamp(dtEnd.value) : null,
      rrule: icsField(block, 'RRULE')?.value || null,
      cancelled: (icsField(block, 'STATUS')?.value || '').toUpperCase() === 'CANCELLED',
      recurrenceDate: recurrenceId ? stampDate(toLocalStamp(recurrenceId.value)) : null,
      exdates: new Set(icsFields(block, 'EXDATE').flatMap(f => f.value.split(',')).map(v => stampDate(toLocalStamp(v.trim()))))
    };
  }).filter(Boolean);

  // "uid|date" for every single-date change to a repeating series.
  const changed = new Set(events.filter(e => e.recurrenceDate).map(e => `${e.uid}|${e.recurrenceDate}`));

  const parsedEvents = [];
  if (explain) explain.total = events.length;
  events.forEach(e => {
    if (e.cancelled) {
      if (explain) explain.push({ label: e.label, when: e.startStamp, rule: e.recurrenceDate ? `changed copy of ${e.recurrenceDate}` : (e.rrule || ''), shown: false, reason: 'cancelled' });
      return;
    }
    const startDate = stampDate(e.startStamp);
    const hasTime = /T\d{4}/.test(e.startStamp);
    const time = stamp => stamp && /T(\d{2})(\d{2})/.test(stamp) ? stamp.replace(/^.*T(\d{2})(\d{2}).*$/, '$1:$2') : null;
    const start = hasTime ? time(e.startStamp) : null;
    const end = hasTime ? (time(e.endStamp) || addMinutes(start, 60)) : null;

    let isMatch, reason = '';
    if (e.rrule && !e.recurrenceDate) {
      const todayStamp = currentDate.replace(/-/g, '');
      const repeats = repeatsOn(e.rrule, toDate(startDate), target);
      isMatch = repeats && !e.exdates.has(todayStamp) && !changed.has(`${e.uid}|${todayStamp}`);
      reason = !repeats ? 'repeat rule does not land on this day'
        : e.exdates.has(todayStamp) ? 'this date is skipped (EXDATE)'
        : changed.has(`${e.uid}|${todayStamp}`) ? 'replaced by a changed copy for this date' : '';
      if (explain && dayNumber(toDate(startDate)) <= targetNum) {
        explain.push({ label: e.label, when: e.startStamp, rule: e.rrule, shown: isMatch, reason: isMatch ? 'shown' : reason });
      }
    } else {
      // One-time event (or one changed date of a series), possibly spanning days.
      const first = dayNumber(toDate(startDate));
      const last = e.endStamp ? dayNumber(toDate(stampDate(e.endStamp))) : first;
      isMatch = hasTime ? targetNum >= first && targetNum <= last
        : (first === last ? targetNum === first : targetNum >= first && targetNum < last);
      if (explain && Math.abs(first - targetNum) <= 7) {
        explain.push({ label: e.label, when: e.startStamp, rule: e.recurrenceDate ? `changed copy of ${e.recurrenceDate}` : '', shown: isMatch,
          reason: isMatch ? 'shown' : (e.cancelled ? 'cancelled' : 'on a different day') });
      }
    }
    if (isMatch) parsedEvents.push({ id: Math.random().toString(36).substr(2, 9), label: e.label, start, end, isAllDay: !hasTime, location: e.location, people: e.people, description: e.description });
  });
  return parsedEvents;
}
