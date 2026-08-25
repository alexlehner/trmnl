const ical = require('node-ical');
const http = require('http');
const https = require('https');

const ICS_URL = normalizeIcsUrl(requireEnv('ICS_URL'));
const WEBHOOK_URL = requireEnv('WEBHOOK_URL');
const INTERVAL_SECONDS = Number(process.env.INTERVAL_SECONDS || 1800);
const WINDOW_DAYS_PAST = Number(process.env.WINDOW_DAYS_PAST || 7);
const WINDOW_DAYS_FUTURE = Number(process.env.WINDOW_DAYS_FUTURE || 60);
// LaraPaper/TRMNL's custom_plugins webhook endpoint requires the payload wrapped under
// this key. trmnlp's local dev /webhook endpoint takes the raw body instead - set
// WRAP_KEY= (empty) when pointing WEBHOOK_URL at a local trmnlp server.
const WRAP_KEY = process.env.WRAP_KEY !== undefined ? process.env.WRAP_KEY : 'merge_variables';

function requireEnv(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`Missing required env var: ${name}`);
    process.exit(1);
  }
  return value;
}

function normalizeIcsUrl(url) {
  return url.replace(/^webcal:\/\//i, 'https://');
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function toDateStr(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

async function fetchEvents() {
  const data = await ical.async.fromURL(ICS_URL);
  const calendarName = data.vcalendar && data.vcalendar['WR-CALNAME']
    ? data.vcalendar['WR-CALNAME'].replace(/&amp;/g, '&')
    : 'Calendar';

  const now = new Date();
  const rangeStart = new Date(now.getTime() - WINDOW_DAYS_PAST * 86400000);
  const rangeEnd = new Date(now.getTime() + WINDOW_DAYS_FUTURE * 86400000);

  const events = [];
  const seenUids = new Set();

  function addEvent(ev, start, end, uidSuffix) {
    const uid = ev.uid + (uidSuffix || '');
    if (seenUids.has(uid)) return;
    seenUids.add(uid);

    const isAllDay = ev.datetype === 'date';
    const inclusiveEnd = isAllDay ? new Date(end.getTime() - 1000) : end;

    events.push({
      uid,
      summary: ev.summary || '(No title)',
      description: ev.description || null,
      status: ev.status || null,
      location: ev.location || null,
      start: start.toISOString(),
      end: end.toISOString(),
      all_day: isAllDay,
      // Only all-day events have an unambiguous calendar date (VALUE=DATE, no time/timezone).
      // For timed events, leave these null so the template derives the date from `start`/`end`
      // using the viewer's own utc_offset - computing a date here from this container's clock
      // would misattribute evening events to the wrong day for viewers in other timezones.
      start_date: isAllDay ? toDateStr(start) : null,
      end_date: isAllDay ? toDateStr(inclusiveEnd) : null,
      source: calendarName
    });
  }

  for (const key in data) {
    const ev = data[key];
    if (ev.type !== 'VEVENT' || !ev.start) continue;

    const duration = ev.end ? ev.end.getTime() - ev.start.getTime() : 0;

    if (ev.rrule) {
      const exdateKeys = ev.exdate ? new Set(Object.keys(ev.exdate).map((k) => toDateStr(new Date(k)))) : new Set();
      const occurrences = ev.rrule.between(rangeStart, rangeEnd, true);

      occurrences.forEach((occStart) => {
        const dayKey = toDateStr(occStart);
        if (exdateKeys.has(dayKey)) return;

        const override = ev.recurrences && ev.recurrences[dayKey];
        if (override) {
          addEvent(override, override.start, override.end || new Date(override.start.getTime() + duration), `-${dayKey}`);
        } else {
          addEvent(ev, occStart, new Date(occStart.getTime() + duration), `-${dayKey}`);
        }
      });
    } else {
      const end = ev.end || ev.start;
      if (end < rangeStart || ev.start > rangeEnd) continue;
      addEvent(ev, ev.start, end);
    }
  }

  events.sort((a, b) => new Date(a.start) - new Date(b.start));

  return {
    generated_at: new Date().toISOString(),
    calendar_name: calendarName,
    events
  };
}

function postWebhook(payload) {
  return new Promise((resolve, reject) => {
    const url = new URL(WEBHOOK_URL);
    const body = JSON.stringify(payload);
    const transport = url.protocol === 'https:' ? https : http;

    const req = transport.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body)
        }
      },
      (res) => {
        let resBody = '';
        res.on('data', (chunk) => (resBody += chunk));
        res.on('end', () => resolve({ statusCode: res.statusCode, body: resBody }));
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function runOnce() {
  const timestamp = new Date().toISOString();
  try {
    const payload = await fetchEvents();
    const body = WRAP_KEY ? { [WRAP_KEY]: payload } : payload;
    const result = await postWebhook(body);
    console.log(`[${timestamp}] synced ${payload.events.length} events from "${payload.calendar_name}" -> webhook ${result.statusCode}: ${result.body}`);
  } catch (err) {
    console.error(`[${timestamp}] sync failed:`, err.message);
  }
}

async function main() {
  console.log(`calendar-webhook starting: interval=${INTERVAL_SECONDS}s window=-${WINDOW_DAYS_PAST}d..+${WINDOW_DAYS_FUTURE}d webhook=${WEBHOOK_URL}`);
  await runOnce();
  setInterval(runOnce, INTERVAL_SECONDS * 1000);
}

main();
