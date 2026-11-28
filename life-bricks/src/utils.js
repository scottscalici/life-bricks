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

// The events in an iCalendar feed (Cozi, Google) that happen on `currentDate`
// (YYYY-MM-DD), including simple repeating ones: [{ id, label, start, end, isAllDay }].
export function eventsForDate(rawText, currentDate) {
  if (!rawText || !rawText.includes("BEGIN:VCALENDAR")) return [];
  const cleanText = rawText.replace(/\r?\n[ \t]/g, '');
  const dateMatch = currentDate.replace(/-/g, ''); 
  const targetDateNum = parseInt(dateMatch);
  const targetDateObj = new Date(currentDate + "T12:00:00"); 
  const daysOfWeek = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  const targetDayStr = daysOfWeek[targetDateObj.getDay()];

  const vevents = cleanText.split("BEGIN:VEVENT");
  const parsedEvents = [];

  vevents.forEach(block => {
    const titleMatch = block.match(/SUMMARY(?:;[^:]*)?:([^\r\n]*)/);
    if (!titleMatch) return;
    const label = titleMatch[1].trim();
    const dtStartMatch = block.match(/DTSTART(?:;[^:]*)?:([^\r\n]*)/);
    const dtEndMatch = block.match(/DTEND(?:;[^:]*)?:([^\r\n]*)/);
    if (!dtStartMatch) return;

    const startString = toLocalStamp(dtStartMatch[1]);
    const endString = dtEndMatch ? toLocalStamp(dtEndMatch[1]) : startString;
    const startDateNum = parseInt(startString.substring(0, 8));
    const endDateNum = parseInt(endString.substring(0, 8));
    const timeRegex = /T(\d{2})(\d{2})/;
    let hasTime = false, start = null, end = null;
    const startTimeMatch = startString.match(timeRegex);
    
    if (startTimeMatch) {
      hasTime = true;
      start = `${startTimeMatch[1]}:${startTimeMatch[2]}`;
      const endTimeMatch = endString.match(timeRegex);
      if (endTimeMatch) { end = `${endTimeMatch[1]}:${endTimeMatch[2]}`; } else { end = addMinutes(start, 60); }
    }

    let isMatch = false;
    if (hasTime) {
      if (targetDateNum >= startDateNum && targetDateNum <= endDateNum) isMatch = true;
    } else {
      if (startDateNum === endDateNum && targetDateNum === startDateNum) isMatch = true;
      else if (targetDateNum >= startDateNum && targetDateNum < endDateNum) isMatch = true;
    }

    const rruleMatch = block.match(/RRULE(?:;[^:]*)?:([^\r\n]*)/);
    if (rruleMatch && !isMatch && targetDateNum >= startDateNum) {
      const rrule = rruleMatch[1];
      const freqMatch = rrule.match(/FREQ=([^;]+)/);
      const untilMatch = rrule.match(/UNTIL=(\d{8})/);
      const bydayMatch = rrule.match(/BYDAY=([^;]+)/);
      const freq = freqMatch ? freqMatch[1] : null;
      const until = untilMatch ? parseInt(untilMatch[1]) : 99999999;
      const bydays = bydayMatch ? bydayMatch[1].split(',') : [];

      if (targetDateNum <= until) {
        if (freq === 'DAILY') { isMatch = true; } 
        else if (freq === 'WEEKLY') {
          if (bydays.length === 0) {
              const startObj = new Date(startDateNum.toString().replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3T12:00:00'));
              if (startObj.getDay() === targetDateObj.getDay()) isMatch = true;
          } else if (bydays.some(day => day.includes(targetDayStr))) { isMatch = true; }
        } else if (freq === 'MONTHLY') {
            const startDayMatch = startDateNum.toString().substring(6, 8);
            const targetDayMatch = targetDateNum.toString().substring(6, 8);
            if (startDayMatch === targetDayMatch) isMatch = true;
            if (bydays.length > 0 && bydays.some(day => day.includes(targetDayStr))) isMatch = true;
        } else if (freq === 'YEARLY') {
            const startMonthDay = startDateNum.toString().substring(4, 8);
            const targetMonthDay = targetDateNum.toString().substring(4, 8);
            if (startMonthDay === targetMonthDay) isMatch = true;
        }
      }
    }

    const exdateLines = block.match(/EXDATE[^\r\n]*/g);
    if (exdateLines) {
      exdateLines.forEach(line => { if (line.includes(targetDateNum.toString())) isMatch = false; });
    }

    if (isMatch) { parsedEvents.push({ id: Math.random().toString(36).substr(2, 9), label, start, end, isAllDay: !hasTime }); }
  });
  return parsedEvents;
}
