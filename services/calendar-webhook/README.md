# calendar-webhook

Standalone service that fetches an ICS calendar feed on an interval, expands recurring events, and POSTs the result to a TRMNL plugin's webhook URL. Referenced from `plugins/agenda/README.md`'s "Related Projects" section — this is that project.

Feeds any plugin using `strategy: webhook` with the shared events payload shape (`plugins/agenda`, `plugins/calendar`, `plugins/pretty-calendar`).

## Why this exists

Plugins with `strategy: webhook` never fetch data themselves — TRMNL/LaraPaper just renders whatever JSON was last POSTed to the plugin's webhook URL. Something has to push fresh data on a schedule. This service is that something: an outbound-only job with no listening ports, safe to run unattended on a home server.

## Payload shape

```json
{
  "generated_at": "2026-08-25T14:00:00.000Z",
  "calendar_name": "Alex&Sonya",
  "events": [
    {
      "uid": "abc123-2026-08-25",
      "summary": "Event title",
      "description": "Optional",
      "status": "CONFIRMED",
      "location": "Optional",
      "start": "2026-08-25T20:00:00.000Z",
      "end": "2026-08-25T21:00:00.000Z",
      "all_day": false,
      "start_date": "2026-08-25",
      "end_date": "2026-08-25",
      "source": "Alex&Sonya"
    }
  ]
}
```

Recurring events (`RRULE`) are expanded into individual occurrences within the configured window, with per-occurrence exceptions (`EXDATE`) and overrides (modified single instances) applied.

## Configuration

Copy `.env.example` to `.env` and fill in:

| Variable | Required | Default | Notes |
|---|---|---|---|
| `ICS_URL` | yes | — | `webcal://` is accepted and auto-converted to `https://` |
| `WEBHOOK_URL` | yes | — | The target plugin's real webhook URL (find it in the recipe's settings once published) |
| `INTERVAL_SECONDS` | no | `1800` | How often to re-sync |
| `WINDOW_DAYS_PAST` | no | `7` | How far back to include events |
| `WINDOW_DAYS_FUTURE` | no | `60` | How far ahead to include events |
| `WRAP_KEY` | no | `merge_variables` | Wraps the payload as `{"<key>": {...}}`, which LaraPaper/TRMNL's `custom_plugins` webhook endpoint requires. Set to empty (`WRAP_KEY=`) when `WEBHOOK_URL` points at a local `trmnlp` dev server instead — its `/webhook` endpoint expects the raw body, unwrapped. |

`.env` is git-ignored — `ICS_URL` and `WEBHOOK_URL` both function as bearer credentials (anyone with the URL can read your calendar / write to your plugin), so treat them accordingly.

## Running on a home server

```bash
cd services/calendar-webhook
cp .env.example .env   # fill in ICS_URL and WEBHOOK_URL
docker compose up -d --build
```

`restart: unless-stopped` keeps it running across host reboots. It makes outbound HTTPS requests only — no ports are published, so there's no inbound attack surface to expose on your network.

Logs:

```bash
docker compose logs -f
```

## Feeding multiple plugins/recipes

Each container instance syncs one ICS feed to one webhook URL. To feed multiple recipes (e.g. separate "Work" and "Family" calendars, or the same feed into both `agenda` and `pretty-calendar`), duplicate the service block in `docker-compose.yml` with a different `env_file` per instance, or run additional named containers from the same image with their own `.env`.
