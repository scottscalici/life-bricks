// The parts of the school day that aren't in Sitio de Español's class schedule
// (which only lists Spanish sections): prep periods, lunch and gym (the PE app's
// classes 3A/3B don't store times). Kept here so it can't affect either app.
// `cycles` is which A/B days the block happens on; a `section` listed here
// replaces a Sitio de Español block with the same section, so nothing shows twice.
// Times are 24-hour HH:MM.
export const MY_SCHEDULE = [
  { cycles: ['A'], section: '1A', start: '07:15', end: '08:45', label: 'Prep 1A', kind: 'prep' },
  { cycles: ['A'], section: '2A', start: '08:51', end: '10:21', label: 'Prep 2A', kind: 'prep' },
  { cycles: ['B'], section: '2B', start: '08:51', end: '10:21', label: 'Prep 2B', kind: 'prep' },
  { cycles: ['A', 'B'], start: '10:27', end: '10:57', label: 'Lunch', kind: 'lunch' },
  { cycles: ['A'], section: '3A', start: '11:03', end: '12:32', label: 'Gym · Team Sports 3A', kind: 'gym' },
  { cycles: ['B'], section: '3B', start: '11:03', end: '12:32', label: 'Gym · Team Sports 3B', kind: 'gym' },
];
