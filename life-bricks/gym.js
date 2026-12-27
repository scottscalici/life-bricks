// Team Sports plans from the PE site's Firebase project (gym-class-hub).
// Reads pe_public, the student-safe copy the PE site saves for its public pages
// (pe_classes is admin-only). It has each day's unit and activity, but not goals
// or lesson steps. Asks for the calendar field only, so rosters aren't loaded.
import { fields } from './school.js';

const BASE = 'https://firestore.googleapis.com/v1/projects/gym-class-hub/databases/(default)/documents/pe_public';
export const GYM_SECTIONS = ['3A', '3B'];

// The planner fills every new day with these steps; they aren't a real plan.
const STOCK_STEPS = new Set(['floor spots & attendance', 'explain purpose', 'warmup / start workout', 'main activity', 'cool down & check out']);
const STOCK_DETAILS = new Set(['', 'default starting positions.', 'review goals for today.', 'check posted teams for tomorrow.']);
const clean = v => (typeof v === 'string' ? v.trim() : '');

export function gymPlan(day) {
  if (!day) return null;
  const steps = (day.lessonPlan?.timeline || [])
    .map(i => ({ time: clean(i?.time), activity: clean(i?.activity), details: clean(i?.details) }))
    .filter(i => i.activity && !(STOCK_STEPS.has(i.activity.toLowerCase()) && STOCK_DETAILS.has(i.details.toLowerCase())));
  const plan = { unit: clean(day.unitName), activity: clean(day.activity), goals: clean(day.lessonPlan?.goals), steps };
  return plan.unit || plan.activity || plan.goals || steps.length ? plan : null;
}

// { '3A': Map(date -> plan), '3B': ... }; throws if the PE site can't be read.
export async function gymPlans() {
  const entries = await Promise.all(GYM_SECTIONS.map(async id => {
    const res = await fetch(`${BASE}/${id}?mask.fieldPaths=masterCalendar`);
    if (!res.ok) throw Object.assign(new Error('PE site'), { status: res.status });
    const calendar = fields((await res.json()).fields).masterCalendar || [];
    return [id, new Map(calendar.filter(d => d?.ciclo === id.slice(-1)).map(d => [d.fecha, gymPlan(d)]))];
  }));
  return Object.fromEntries(entries);
}
