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

// { ciclo, dia, status, note, classes: [{section, start, end}], meetings: [{start, end, type, label}] }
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

// Calendar-feed reading lives in calendar.js, which worker.js can use too.
export { addMinutes, eventsForDate } from './calendar.js';
