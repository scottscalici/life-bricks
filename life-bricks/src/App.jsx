import { useState, useEffect } from 'react'
import { collection, getDocs, getDocsFromServer, doc, setDoc, query, where, addDoc, updateDoc, deleteDoc } from 'firebase/firestore'

// Firebase calls wait forever when the phone can't reach Firebase; give up after
// 15 seconds with a message instead of a button that silently does nothing.
const withTimeout = (promise, what) => Promise.race([promise, new Promise((_, reject) =>
  setTimeout(() => reject(new Error(`couldn't reach Firebase while ${what} (no answer in 15s)`)), 15000))]);
import { db } from './firebase'
import { CONFIG, addMinutes, subtractMinutes, getLocalDateString, fetchCozi, fetchGoogle, fetchSchoolDay, format12Hour, eventsForDate, matchVenue } from './utils'
import Brick from './components/Brick'
import { CustomBrickModal, EnrichmentModal } from './components/Modals'

function App() {
  const [currentDate, setCurrentDate] = useState(getLocalDateString());
  const [coziEvents, setCoziEvents] = useState([]);
  const [schoolDay, setSchoolDay] = useState(null);   // A/B day, classes and meetings from Sitio de Español
  const [schoolError, setSchoolError] = useState('');
  const [calendarError, setCalendarError] = useState('');
  const [savedDataError, setSavedDataError] = useState('');   // Firebase reads (places, custom bricks, Cozi details)
  // ?check=calendars lists every nearby calendar event and why it was shown or left out.
  const checkCalendars = new URLSearchParams(window.location.search).get('check') === 'calendars';
  const [calendarCheck, setCalendarCheck] = useState([]);
  const [customEvents, setCustomEvents] = useState([]);
  const [enrichments, setEnrichments] = useState({});
  const [selectedCozi, setSelectedCozi] = useState(null);
  
  const [venues, setVenues] = useState([]);
  const [isAddingVenue, setIsAddingVenue] = useState(false);
  const [venueForm, setVenueForm] = useState({ id: '', name: '', mapsLink: '', defaultTravelMins: '' });

  const [subEventsList, setSubEventsList] = useState([]);
  const defaultDraft = { title: '', start: '08:00', end: '09:30', location: '', notes: '', travelTime: 0, arrivalBuffer: 0, isChained: false };
  const [draftEvent, setDraftEvent] = useState(defaultDraft);
  const [editingId, setEditingId] = useState(null);

  const [isCustomModalOpen, setIsCustomModalOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState({ title: '', start: '16:00', end: '17:00', notes: '', isChained: false });

  const changeDate = (days) => {
    const [y, m, d] = currentDate.split('-').map(Number);
    const newDate = new Date(y, m - 1, d + days);
    setCurrentDate(getLocalDateString(newDate));
  };

  // School day (A/B, classes, meetings) loads on its own so a slow Firebase read
  // doesn't hold it up; a late answer for a day you've moved off is ignored.
  useEffect(() => {
    let current = true;
    setSchoolDay(null);
    setSchoolError('');
    fetchSchoolDay(currentDate)
      .then(data => { if (current) setSchoolDay(data); })
      .catch(err => { console.error(err); if (current) setSchoolError(err.message); });
    return () => { current = false; };
  }, [currentDate]);

  // Calendars load on their own so slow Firebase reads don't hold them up;
  // a late answer for a day you've moved off is ignored.
  useEffect(() => {
    let current = true;
    const loadCalendars = async () => {
      // Calendars: Cozi, plus Google Calendar if its feed is set up (worker.js).
      // Problems are shown in the header instead of failing silently.
      const problems = [];
      const checks = [];
      const loadFeed = async (fetcher, name) => {
        try {
          const res = await fetcher();
          const text = await res.text();
          if (res.status === 404 && name === 'Google Calendar') return [];   // not set up: optional
          if (!res.ok) { problems.push(`${name}: ${text.trim() || res.status}`); return []; }
          // Some of several calendar links failed while others worked.
          try {
            JSON.parse(decodeURIComponent(res.headers.get('X-Feed-Problems') || '%5B%5D')).forEach(p => problems.push(`${name} ${p}`));
          } catch { /* ignore a malformed header */ }
          const explain = checkCalendars ? [] : null;
          const found = eventsForDate(text, currentDate, explain);
          if (explain) checks.push({ name, total: explain.total || 0, rows: explain });
          return found;
        } catch (err) {
          console.error(err);
          problems.push(`${name}: ${err.message}`);
          return [];
        }
      };
      const [cozi, google] = await Promise.all([loadFeed(fetchCozi, 'Cozi'), loadFeed(fetchGoogle, 'Google Calendar')]);
      // Cozi can include some Google events too; show each one once.
      const seen = new Set(cozi.map(ev => `${ev.label}|${ev.start}`));
      if (!current) return;
      setCoziEvents([
        ...cozi.map(ev => ({ ...ev, color: 'orange', isCozi: true })),
        ...google.filter(ev => !seen.has(`${ev.label}|${ev.start}`)).map(ev => ({ ...ev, color: 'teal', isCozi: true }))
      ]);
      setCalendarError(problems.join(' · '));
      setCalendarCheck(checks);
    };
    loadCalendars();
    return () => { current = false; };
  }, [currentDate]);

  useEffect(() => {
    const fetchEverything = async () => {
      const problems = [];
      try {
        const venueSnap = await withTimeout(getDocsFromServer(collection(db, "venues")), "loading places");
        setVenues(venueSnap.docs.map(doc => ({ id: doc.id, ...doc.data() })));
      } catch (err) { console.error(err); problems.push(`places: ${err.message}`); }

      try {
        const q = query(collection(db, "enrichments"), where("date", "==", currentDate));
        const querySnapshot = await getDocs(q);
        const enrichMap = {};
        querySnapshot.forEach((doc) => {
          const data = doc.data();
          enrichMap[data.coziRef] = data.subEvents || (data.specificEvent ? [data.specificEvent] : []);
        });
        setEnrichments(enrichMap);
      } catch (err) { console.error(err); problems.push(`event details: ${err.message}`); }

      try {
        const customQ = query(collection(db, "custom_bricks"), where("date", "==", currentDate));
        const customSnap = await getDocs(customQ);
        setCustomEvents(customSnap.docs.map(doc => ({ id: doc.id, ...doc.data() })));
      } catch (err) { console.error(err); problems.push(`your bricks: ${err.message}`); }
      setSavedDataError(problems.join(' · '));

    };
    fetchEverything();
  }, [currentDate]);

  const handleSaveCustomBrick = async () => { 
    if (!customDraft.title) return alert("Enter a title");
    try {
      const safeDraft = { 
        ...customDraft, location: customDraft.location || '', notes: customDraft.notes || '', errandTitle: customDraft.errandTitle || '', travelTime: Number(customDraft.travelTime) || 0, arrivalBuffer: Number(customDraft.arrivalBuffer) || 0, errandDuration: Number(customDraft.errandDuration) || 0, hasReturnErrand: !!customDraft.hasReturnErrand, isChained: !!customDraft.isChained
      };
      if (customDraft.id) {
        const docRef = doc(db, "custom_bricks", customDraft.id);
        await updateDoc(docRef, safeDraft);
        setCustomEvents(customEvents.map(ev => ev.id === customDraft.id ? { ...safeDraft } : ev));
      } else {
        const newEvent = { ...safeDraft, date: currentDate, color: 'custom' };
        const docRef = await addDoc(collection(db, "custom_bricks"), newEvent);
        setCustomEvents([...customEvents, { id: docRef.id, ...newEvent }]);
      }
      setIsCustomModalOpen(false);
      setCustomDraft({ title: '', start: '16:00', end: '17:00', notes: '', isChained: false });
    } catch (e) { alert("Failed to save custom brick."); }
  };

  const handleDeleteCustomBrick = async (id) => {
    if (!window.confirm("Delete this custom brick?")) return;
    try {
      await deleteDoc(doc(db, "custom_bricks", id));
      setCustomEvents(customEvents.filter(ev => ev.id !== id));
      setIsCustomModalOpen(false);
      setCustomDraft({ title: '', start: '16:00', end: '17:00', notes: '', isChained: false });
    } catch (e) { alert("Failed to delete brick."); }
  };

  const openModal = (parentEvt, specificSubEvent = null) => {
    const existingSubs = enrichments[parentEvt.label] || [];
    setSubEventsList(existingSubs);
    setIsAddingVenue(false);
    setSelectedCozi(parentEvt);
    if (specificSubEvent) {
      setDraftEvent({ ...defaultDraft, ...specificSubEvent });
      setEditingId(specificSubEvent.id);
    } else if (existingSubs.length === 1) {
      setDraftEvent({ ...defaultDraft, ...existingSubs[0] });
      setEditingId(existingSubs[0].id);
    } else {
      setDraftEvent({ ...defaultDraft, title: parentEvt.label, start: parentEvt.start || defaultDraft.start, end: parentEvt.end || defaultDraft.end });
      setEditingId(null);
    }
  };

  const handleAddDraftToList = () => { 
    if (!draftEvent.title) return alert("Please enter a title for the event.");
    const safeDraft = { ...draftEvent, location: draftEvent.location || '', notes: draftEvent.notes || '', errandTitle: draftEvent.errandTitle || '', travelTime: Number(draftEvent.travelTime) || 0, arrivalBuffer: Number(draftEvent.arrivalBuffer) || 0, errandDuration: Number(draftEvent.errandDuration) || 0, hasReturnErrand: !!draftEvent.hasReturnErrand, isChained: !!draftEvent.isChained };
    if (editingId) {
      setSubEventsList(subEventsList.map(item => item.id === editingId ? { ...safeDraft, id: editingId } : item));
      setEditingId(null);
    } else {
      setSubEventsList([...subEventsList, { ...safeDraft, id: Date.now().toString(), color: 'blue' }]);
    }
    setDraftEvent({ ...defaultDraft, start: addMinutes(draftEvent.end, 30), end: addMinutes(draftEvent.end, 150), location: draftEvent.location });
  };

  const handleEditFromList = (ev) => { setDraftEvent({ ...defaultDraft, ...ev }); setEditingId(ev.id); setIsAddingVenue(false); };
  const handleRemoveFromList = (id) => { setSubEventsList(subEventsList.filter(ev => ev.id !== id)); if (editingId === id) { setDraftEvent({ ...defaultDraft }); setEditingId(null); } };

  const handleSaveEnrichment = async () => { 
    if (!selectedCozi) return;
    let listToSave = [...subEventsList];
    if (draftEvent.title && draftEvent.title.trim() !== '') {
      const safeDraft = { ...draftEvent, location: draftEvent.location || '', notes: draftEvent.notes || '', errandTitle: draftEvent.errandTitle || '', travelTime: Number(draftEvent.travelTime) || 0, arrivalBuffer: Number(draftEvent.arrivalBuffer) || 0, errandDuration: Number(draftEvent.errandDuration) || 0, hasReturnErrand: !!draftEvent.hasReturnErrand, isChained: !!draftEvent.isChained };
      if (editingId) { listToSave = listToSave.map(item => item.id === editingId ? { ...safeDraft, id: editingId } : item); } 
      else { listToSave = [...listToSave, { ...safeDraft, id: Date.now().toString(), color: 'blue' }]; }
    }
    const safeLabel = selectedCozi.label.replace(/[^a-zA-Z0-9]/g, '_');
    const docId = `${currentDate}_${safeLabel}_override`;
    try {
      await setDoc(doc(db, "enrichments", docId), { date: currentDate, coziRef: selectedCozi.label, subEvents: listToSave });
      setEnrichments(prev => ({ ...prev, [selectedCozi.label]: listToSave }));
      setSelectedCozi(null); 
    } catch (error) { alert("Failed to save."); }
  };

  const handleSaveNewVenue = async () => {
    if (!venueForm.id || !venueForm.name) return alert("Please provide a short ID and a Display Name.");
    const cleanId = venueForm.id.toLowerCase().replace(/[^a-z0-9]/g, '_');
    const defaultMins = Number(venueForm.defaultTravelMins) || 0; 
    try {
      await withTimeout(setDoc(doc(db, "venues", cleanId), { name: venueForm.name, mapsLink: venueForm.mapsLink, defaultTravelMins: defaultMins }), "saving the place");
      setVenues(prevVenues => {
        const venueExists = prevVenues.some(v => v.id === cleanId);
        if (venueExists) { return prevVenues.map(v => v.id === cleanId ? { id: cleanId, name: venueForm.name, mapsLink: venueForm.mapsLink, defaultTravelMins: defaultMins } : v); } 
        else { return [...prevVenues, { id: cleanId, name: venueForm.name, mapsLink: venueForm.mapsLink, defaultTravelMins: defaultMins }]; }
      });
      setDraftEvent({ ...draftEvent, location: cleanId, travelTime: defaultMins });
      setIsAddingVenue(false);
      setVenueForm({ id: '', name: '', mapsLink: '', defaultTravelMins: '' });
    } catch (error) { alert("Failed to save venue: " + error.message); }
  };

  const hourLines = Array.from({ length: CONFIG.totalHours }).map((_, i) => {
    const hour = CONFIG.dayStartHour + i;
    const displayHour = hour === 12 ? '12 PM' : hour > 12 ? `${hour - 12} PM` : `${hour} AM`;
    return (
      <div key={hour} style={{ position: 'absolute', top: `${i * 60 * CONFIG.pixelsPerMinute}px`, width: '100%', borderTop: '1px dashed #ccc', color: '#888', fontSize: '0.8rem', paddingTop: '2px' }}>{displayHour}</div>
    );
  });

  const timeToMins = (timeStr) => {
    if (!timeStr) return 0;
    const [h, m] = timeStr.split(':').map(Number);
    return h * 60 + m;
  };

// Who's going and the event's notes, for calendar (Cozi/Google) bricks.
const calendarNotes = evt => [evt.people && `👥 ${evt.people}`, evt.description].filter(Boolean).join(' · ');

// THE NEW LOOK-AHEAD CHAINING ENGINE
const allDayBlocks = [];
const allMainEvents = [];

// Step 1: Flatten everything AND fix missing titles
customEvents.forEach(evt => allMainEvents.push({ ...evt, label: evt.title, source: 'custom' }));

coziEvents.forEach(evt => {
  const subs = enrichments[evt.label];
  if (subs && subs.length > 0) {
    // THE FIX: Properly map the title so it doesn't render blank!
    subs.forEach((sub, index) => allMainEvents.push({ ...sub, label: sub.title || evt.label, source: 'cozi', parentEvt: evt, originalId: `${evt.id}-${index}` }));
  } else {
    // A calendar location that names a saved place gets its precise map link,
    // weather and drive time (see matchVenue).
    const place = matchVenue(evt.location, venues);
    if (evt.isAllDay) {
      allDayBlocks.push(<Brick key={evt.id} date={currentDate} start={evt.start} end={evt.end} label={evt.label} color={evt.color} isCozi={evt.isCozi} isAllDay={evt.isAllDay} notes={calendarNotes(evt)} venueName={place ? place.name : (evt.location || null)} mapsLink={place ? place.mapsLink : (evt.location || null)} onClick={() => openModal(evt)} />);
    } else {
      allMainEvents.push({ ...evt, source: 'cozi', originalId: evt.id, place });
    }
  }
});

// Step 2: Sort Chronologically
allMainEvents.sort((a, b) => timeToMins(a.start) - timeToMins(b.start));

// Calendar events at saved places drive from home by default, except:
// - At school (the UAIS place) on a school day, up to an hour after the last
//   period: you're already there, so no "Leave by" (the drive home stays).
// - Back-to-back ones (the next starts within 2 hours of this one ending) chain:
//   same place = stay there; a different place = drive straight over, but only
//   when both list the same people (otherwise it's someone else's ride).
//   Only the last one in a chain gets the drive home.
const drivesTo = e => e.source === 'cozi' && !e.parentEvt && Number(e.place?.defaultTravelMins) > 0;
const isSchoolPlace = place => /^uais/.test(place?.id || '') || (place?.name || '').trim().toUpperCase() === 'UAIS';
const schoolEndMins = Math.max(-1, ...(schoolDay?.classes || []).map(c => timeToMins(c.end)));
const samePeople = (a, b) => !!a.people && !!b.people && a.people === b.people;
allMainEvents.forEach((evt, i) => {
  if (!drivesTo(evt)) return;
  evt.homeMins = Number(evt.place.defaultTravelMins);
  if (evt.travelTime === undefined) {
    const atSchoolAlready = isSchoolPlace(evt.place) && schoolEndMins >= 0 && timeToMins(evt.start) <= schoolEndMins + 60;
    evt.travelTime = atSchoolAlready ? 0 : evt.homeMins;
  }
  const next = allMainEvents[i + 1];
  const gap = next ? timeToMins(next.start) - timeToMins(evt.end) : -1;
  const sameRide = next && (next.place?.id === evt.place.id || samePeople(evt, next));
  if (next && drivesTo(next) && sameRide && gap >= 0 && gap <= 120) {
    next.isChained = true;
    // Same place: no drive. Different place: we don't know the drive between
    // the two, so use the next place's drive time from home as an estimate.
    next.travelTime = next.place.id === evt.place.id ? 0 : Number(next.place.defaultTravelMins);
  }
});

// Step 3: Look Ahead & Build Smart Groups
const groupedItems = [];

allMainEvents.forEach((evt, i) => {
  const isCalendarEvent = evt.source === 'cozi' && !evt.parentEvt;
  if (isCalendarEvent && !(Number(evt.place?.defaultTravelMins) > 0)) {
     groupedItems.push({ groupStart: evt.start, groupEnd: evt.end, blocks: [{ ...evt, blockType: 'cozi', originalId: evt.originalId, venueData: evt.place || null }] });
     return;
  }

  // Calendar events use the matched place's saved drive time.
  const venueData = isCalendarEvent ? evt.place : venues.find(v => v.id === evt.location);
  const travelMins = Number(evt.travelTime) || 0;
  const bufferMins = Number(evt.arrivalBuffer) || 0;
  const leeway = travelMins > 0 ? 5 : 0;
  const totalPrepMins = travelMins + bufferMins + leeway;
  const transitStart = totalPrepMins > 0 ? subtractMinutes(evt.start, totalPrepMins) : null;

  const isChainedFromPrev = evt.isChained;
  const nextEvt = allMainEvents[i + 1];
  const isChainedToNext = nextEvt ? nextEvt.isChained : false;

  // Calendar events drive home from their place even when they arrived from another event.
  const homeMins = isCalendarEvent ? evt.homeMins : travelMins;
  let returnTotalMins = homeMins > 0 ? homeMins + 5 : 0;
  if (evt.hasReturnErrand) returnTotalMins += (Number(evt.errandDuration) || 0);
  const returnEnd = returnTotalMins > 0 ? addMinutes(evt.end, returnTotalMins) : null;

  const blocks = [];

  // 1. Departure Block
  if (totalPrepMins > 0) {
    if (isChainedFromPrev) {
       blocks.push({ id: `${evt.id || evt.originalId}-dep`, source: evt.source, blockType: 'transit', start: transitStart, end: evt.start, label: `🚗 Drive to ${venueData ? venueData.name : 'next'} (${isCalendarEvent ? '~' : ''}${travelMins}m)`, color: 'grey', parentEvt: evt.parentEvt || evt, subEvt: evt.source === 'cozi' ? evt : null });
    } else {
       blocks.push({ id: `${evt.id || evt.originalId}-dep`, source: evt.source, blockType: 'transit', start: transitStart, end: evt.start, label: `🚗 Leave by ${format12Hour(transitStart)}${venueData ? ` → ${venueData.name}` : ''}${travelMins ? ` (${travelMins}m)` : ''}`, color: 'grey', parentEvt: evt.parentEvt || evt, subEvt: evt.source === 'cozi' ? evt : null });
    }
  }

  // 2. Main Event Block
  blocks.push({ ...evt, blockType: isCalendarEvent ? 'cozi' : (evt.source === 'custom' ? 'custom' : 'main-sub'), venueData });

  // 3. Gap Link OR Return Trip
  let blockEndStr = evt.end;

  if (isChainedToNext) {
    // Calculate when the next event's prep actually begins
    const nextTravelMins = Number(nextEvt.travelTime) || 0;
    const nextBufferMins = Number(nextEvt.arrivalBuffer) || 0;
    const nextLeeway = nextTravelMins > 0 ? 5 : 0;
    const nextTotalPrep = nextTravelMins + nextBufferMins + nextLeeway;
    const nextTransitStart = nextTotalPrep > 0 ? subtractMinutes(nextEvt.start, nextTotalPrep) : nextEvt.start;

    // THE FIX: Detect if there is a gap between this event and the next one
    const gapMins = timeToMins(nextTransitStart) - timeToMins(evt.end);

    if (gapMins > 0) {
      const isSameVenue = (evt.place && nextEvt.place) ? evt.place.id === nextEvt.place.id : (evt.location === nextEvt.location && evt.location !== '');
      const gapLabel = isSameVenue ? `⏳ Remain at venue` : `⏳ Free time / Hang out`;
      
      blocks.push({ id: `${evt.id || evt.originalId}-gap`, source: evt.source, blockType: 'transit', start: evt.end, end: nextTransitStart, label: gapLabel, color: 'grey', parentEvt: evt.parentEvt || evt, subEvt: evt.source === 'cozi' ? evt : null });
      blockEndStr = nextTransitStart;
    }
  } else if (returnTotalMins > 0) {
    const returnLabel = evt.hasReturnErrand ? `🛑 ${evt.errandTitle || 'Errand'} + 🏠 Home ~${format12Hour(returnEnd)}` : `🏠 Home ~${format12Hour(returnEnd)}`;
    blocks.push({ id: `${evt.id || evt.originalId}-ret`, source: evt.source, blockType: 'transit', start: evt.end, end: returnEnd, label: returnLabel, color: 'grey', parentEvt: evt.parentEvt || evt, subEvt: evt.source === 'cozi' ? evt : null });
    blockEndStr = returnEnd;
  }

  groupedItems.push({
    groupStart: transitStart || evt.start,
    groupEnd: blockEndStr,
    blocks: blocks
  });
});

  // School periods (classes, prep, lunch, gym) are full-width background blocks;
  // anything that happens during one is drawn inside it, slightly indented.
  const CLASS_STYLE = { spanish: ['📚', 'blue'], gym: ['🏀', 'green'], prep: ['📝', 'grey'], lunch: ['🥪', 'grey'] };
  const periods = (schoolDay?.classes || []).map((c, i) => {
    const [icon, color] = CLASS_STYLE[c.kind] || ['📚', 'blue'];
    return { id: `class-${c.section || c.kind}-${i}`, start: c.start, end: c.end, label: `${icon} ${c.label || `Class ${c.section}`}`, color };
  });
  // Meetings are ordinary bricks, so they nest inside the period they fall in.
  (schoolDay?.meetings || []).forEach((m, i) => groupedItems.push({
    groupStart: m.start, groupEnd: m.end,
    blocks: [{ blockType: 'meeting', id: `meeting-${i}`, start: m.start, end: m.end, label: `🗓️ ${m.label}${m.student ? ` · ${m.student.split('@')[0]}` : ''}`, color: 'purple',
      notes: [m.block && `Block: ${m.block}`, m.student, m.notes].filter(Boolean).join(' · '),
      details: `${m.label}\n${format12Hour(m.start)} – ${format12Hour(m.end)}${m.block ? ` (${m.block})` : ''}\n${m.student}${m.notes ? `\n\nNotes: ${m.notes}` : ''}` }]
  }));
  groupedItems.sort((a, b) => timeToMins(a.groupStart) - timeToMins(b.groupStart));

  const clusters = [];
  let currentCluster = [];
  let clusterEnd = 0;

  groupedItems.forEach(group => {
    const startMins = timeToMins(group.groupStart);
    const endMins = timeToMins(group.groupEnd);
    if (currentCluster.length > 0 && startMins >= clusterEnd) {
      clusters.push(currentCluster);
      currentCluster = [];
      clusterEnd = 0;
    }
    currentCluster.push(group);
    clusterEnd = Math.max(clusterEnd, endMins);
  });
  if (currentCluster.length > 0) clusters.push(currentCluster);

  const timelineBlocks = [];
  clusters.forEach(cluster => {
    const columns = [];
    cluster.forEach(group => {
      const startMins = timeToMins(group.groupStart);
      let placed = false;
      for (let i = 0; i < columns.length; i++) {
        const lastGroupInCol = columns[i][columns[i].length - 1];
        if (timeToMins(lastGroupInCol.groupEnd) <= startMins) {
          columns[i].push(group);
          group.column = i;
          placed = true;
          break;
        }
      }
      if (!placed) { group.column = columns.length; columns.push([group]); }
    });

    const numCols = columns.length;

    cluster.forEach(group => {
      // Columns share the space right of the time labels (50px) minus a 10px margin,
      // so the last one no longer runs off the screen. Inside a school period the
      // space starts 28px further in, leaving the period's edge and name visible.
      const gStart = timeToMins(group.groupStart), gEnd = timeToMins(group.groupEnd);
      const nested = periods.some(p => timeToMins(p.start) < gEnd && timeToMins(p.end) > gStart);
      const inset = 60 + (nested ? 28 : 0);
      const layoutProps = {
        left: `calc(${50 + (nested ? 28 : 0)}px + (100% - ${inset}px) * ${group.column / numCols})`,
        width: `calc((100% - ${inset}px) / ${numCols} - 4px)`
      };

      group.blocks.forEach(item => {
        if (item.blockType === 'custom') {
          timelineBlocks.push(<Brick key={item.originalId} date={currentDate} start={item.start} end={item.end} label={item.title} color="custom" isCozi={false} isAllDay={false} notes={item.notes} venueName={item.venueData ? item.venueData.name : null} mapsLink={item.venueData ? item.venueData.mapsLink : null} onClick={() => { setCustomDraft(item); setIsCustomModalOpen(true); }} layout={layoutProps} />);
        } else if (item.blockType === 'cozi') {
          timelineBlocks.push(<Brick key={item.originalId} date={currentDate} start={item.start} end={item.end} label={item.label} color={item.color} isCozi={item.isCozi} isAllDay={item.isAllDay} notes={calendarNotes(item)} venueName={item.venueData ? item.venueData.name : (item.location || null)} mapsLink={item.venueData ? item.venueData.mapsLink : (item.location || null)} venueData={item.venueData || null} onClick={() => openModal(item)} layout={layoutProps} />);
        } else if (item.blockType === 'transit') {
          const clickHandler = item.source === 'custom' ? () => { setCustomDraft(item.parentEvt); setIsCustomModalOpen(true); } : () => openModal(item.parentEvt, item.subEvt);
          timelineBlocks.push(<Brick key={item.id} date={currentDate} start={item.start} end={item.end} label={item.label} color={item.color} isCozi={false} isAllDay={false} type="transit" onClick={clickHandler} layout={layoutProps} />);
        } else if (item.blockType === 'meeting') {
          timelineBlocks.push(<Brick key={item.id} date={currentDate} start={item.start} end={item.end} label={item.label} color={item.color} isCozi={false} isAllDay={false} notes={item.notes} onClick={() => { if (item.details) alert(item.details); }} layout={layoutProps} />);
        } else if (item.blockType === 'main-sub') {
          // THE FIX: Tells Cozi events to look inside venueData for the map link and name!
          timelineBlocks.push(<Brick key={item.originalId || Math.random()} date={currentDate} start={item.start} end={item.end} label={item.label} color={item.color} isCozi={false} isAllDay={false} notes={item.notes} venueName={item.venueData ? item.venueData.name : item.location} mapsLink={item.venueData ? item.venueData.mapsLink : null} onClick={() => openModal(item.parentEvt, item.subEvt)} layout={layoutProps} />);
        }
      });
        });
  });

  periods.forEach(p => {
    timelineBlocks.unshift(<Brick key={p.id} date={currentDate} start={p.start} end={p.end} label={p.label} color={p.color} isCozi={false} isAllDay={false} layout={{ left: '50px', width: 'calc(100% - 60px)', zIndex: 2 }} />);
  });

  return (
    <div style={{ padding: '20px', fontFamily: 'sans-serif', backgroundColor: '#f4f4f4', minHeight: '100vh', position: 'relative' }}>
      
      <div style={{ marginBottom: '20px', backgroundColor: 'white', padding: '15px', borderRadius: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h2 style={{ margin: 0 }}>Life Bricks Dashboard</h2>
          {schoolDay?.ciclo && (
            <span style={{ display: 'inline-block', marginTop: '6px', background: '#3498db', color: 'white', borderRadius: '12px', padding: '2px 10px', fontSize: '0.8rem', fontWeight: 'bold' }}>
              Day {schoolDay.ciclo}{schoolDay.dia ? ` · #${schoolDay.dia}` : ''}{schoolDay.meetings?.length ? ` · ${schoolDay.meetings.length} meeting${schoolDay.meetings.length === 1 ? '' : 's'}` : ''}
            </span>
          )}
          {schoolDay && !schoolDay.ciclo && schoolDay.status && schoolDay.status !== 'school' && (
            <span style={{ display: 'inline-block', marginTop: '6px', background: '#95a5a6', color: 'white', borderRadius: '12px', padding: '2px 10px', fontSize: '0.8rem', fontWeight: 'bold' }}>
              No school{schoolDay.note ? ` · ${schoolDay.note}` : ''}
            </span>
          )}
          {schoolError && <div style={{ marginTop: '6px', color: '#c0392b', fontSize: '0.8rem' }}>Couldn't load school schedule: {schoolError}</div>}
          {calendarError && <div style={{ marginTop: '6px', color: '#c0392b', fontSize: '0.8rem' }}>Couldn't load calendar: {calendarError}</div>}
          {savedDataError && <div style={{ marginTop: '6px', color: '#c0392b', fontSize: '0.8rem' }}>Couldn't load saved data (Firebase): {savedDataError}</div>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button onClick={() => changeDate(-1)} style={{ padding: '8px 12px', border: '1px solid #ccc', borderRadius: '4px', cursor: 'pointer', backgroundColor: '#ecf0f1' }}>◀ Prev</button>
          <input type="date" value={currentDate} onChange={(e) => setCurrentDate(e.target.value)} style={{ padding: '8px', borderRadius: '4px', border: '1px solid #ccc' }} />
          <button onClick={() => changeDate(1)} style={{ padding: '8px 12px', border: '1px solid #ccc', borderRadius: '4px', cursor: 'pointer', backgroundColor: '#ecf0f1' }}>Next ▶</button>
        </div>
      </div>

      {checkCalendars && (
        <div style={{ background: 'white', borderRadius: '8px', padding: '12px', marginBottom: '20px', fontSize: '0.8rem' }}>
          <h4 style={{ margin: '0 0 8px' }}>Calendar check for {currentDate}</h4>
          {calendarCheck.length === 0 && <div>Loading…</div>}
          {calendarCheck.map(c => (
            <div key={c.name} style={{ marginBottom: '12px' }}>
              <b>{c.name}</b>: {c.total} events in the feed; {c.rows.length} on or near this day
              {c.rows.map((r, i) => (
                <div key={i} style={{ borderTop: '1px solid #eee', padding: '4px 0', color: r.shown ? '#27ae60' : '#c0392b' }}>
                  {r.shown ? '✅' : '⛔'} <b>{r.label}</b> · {r.when}{r.rule ? ` · ${r.rule}` : ''} · {r.reason}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      {allDayBlocks.length > 0 && (
        <div style={{ padding: '15px', backgroundColor: '#e2e8f0', borderRadius: '8px', marginBottom: '20px' }}>
          <h4 style={{ margin: '0 0 10px 0', color: '#2c3e50', fontSize: '0.85rem', textTransform: 'uppercase' }}>All Day Events & Deadlines</h4>
          <div style={{ display: 'flex', flexDirection: 'column' }}>{allDayBlocks}</div>
        </div>
      )}

      <div style={{ position: 'relative', backgroundColor: 'white', borderRadius: '8px', minHeight: `${CONFIG.totalHours * 60 * CONFIG.pixelsPerMinute}px`, overflow: 'hidden' }}>
        {hourLines}
        {timelineBlocks}
      </div>

      <button 
        onClick={() => setIsCustomModalOpen(true)}
        style={{ position: 'fixed', bottom: '30px', right: '30px', backgroundColor: '#e74c3c', color: 'white', width: '60px', height: '60px', borderRadius: '50%', fontSize: '30px', border: 'none', cursor: 'pointer', boxShadow: '0 4px 10px rgba(0,0,0,0.3)', zIndex: 1000 }}>
        +
      </button>

      <CustomBrickModal isOpen={isCustomModalOpen} onClose={() => { setIsCustomModalOpen(false); setCustomDraft({ title: '', start: '16:00', end: '17:00', notes: '', isChained: false }); }} onSave={handleSaveCustomBrick} onDelete={handleDeleteCustomBrick} customDraft={customDraft} setCustomDraft={setCustomDraft} venues={venues} />
      <EnrichmentModal selectedCozi={selectedCozi} onClose={() => { if (subEventsList.length === 0) handleSaveEnrichment(); setSelectedCozi(null); }} subEventsList={subEventsList} editingId={editingId} draftEvent={draftEvent} setDraftEvent={setDraftEvent} handleAddDraftToList={handleAddDraftToList} handleEditFromList={handleEditFromList} handleRemoveFromList={handleRemoveFromList} isAddingVenue={isAddingVenue} setIsAddingVenue={setIsAddingVenue} venues={venues} venueForm={venueForm} setVenueForm={setVenueForm} handleSaveNewVenue={handleSaveNewVenue} handleSaveEnrichment={handleSaveEnrichment} />
    </div>
  );
}

export default App;