# pulzivo-analytics-api

Distinct Cloud Run service for the Analytics Node API (`POST /analytics/log`).

This is **not** the Pulzivo marketing SPA. Do **not** deploy this over Cloud Run service `analytics` (`https://analytics-167308220305.us-east1.run.app`). Do **not** stop App Engine `analytics` — auth / billing / users / API-key CRUD still run there.

Live URL: `https://pulzivo-analytics-api-167308220305.us-east1.run.app`. Tracker ingest, homepage public-stats, site-key validate, and **dashboard metric reads** use this host.

## Contract

| Method | Path | Result |
|--------|------|--------|
| OPTIONS | `/analytics/log` | `204` + CORS |
| POST | `/analytics/log` | `200` `{"status":"ok"}` after a successful save. `503` with `retry: true` when the database is missing or a write fails, so the tracker can retry. |
| GET | `/analytics/log` | `404` |
| GET | `/analytics/public-stats` | `200` `{ totalPageViews, scriptCopied }` |
| GET | `/analytics/page-stats` | `200` per-path counters |
| GET | `/api-keys/:apiKey/validate` | `200` plan / `401` invalid |
| GET | `/analytics/metrics` | `200` overview KPIs for `apiKey` + date range |
| GET | `/analytics/page-views` | `200` `{ trend, period }` |
| GET | `/analytics/top-pages` | `200` paginated page-view ranks |
| GET | `/analytics/event-history` | `200` with a dashboard login; `401` without one |
| GET | `/analytics/events-breakdown` | `200` event / click / custom breakdown |
| GET | `/health` | `200` |

Auth / billing / users / API-key CRUD stay on App Engine. Point only `environment.analyticsApiUrl` (dashboard metric clients) at this service — do **not** point `environment.apiUrl` here.

CORS allowlist (OPTIONS preflight and GET/POST on every `/analytics/*` route):

- `https://pulzivo.com`, `http://pulzivo.com`
- `https://www.pulzivo.com`, `http://www.pulzivo.com`
- `https://tabletennistube.com`, `https://www.tabletennistube.com`
- `http://localhost:4201` and `http://127.0.0.1:4201` (`ng serve`), plus any other `localhost` / `127.0.0.1` port

`Access-Control-Allow-Origin` is the request origin when it is allowlisted. A missing `apiKey` is still `400` on metric reads. `CORS_ORIGINS` adds origins; it does not remove the list above.

Ingest masks one-time secrets in stored page addresses (`/reset-password/[redacted]` and similar). Ordinary ids, including 24-character tournament and player ids, stay unchanged. Older rows are masked on read. Event history, session events, per-user events, funnel events, and realtime events also require the same dashboard JWT App Engine issues. Aggregate reports still accept the site key. `GET /analytics/page-stats` needs an `apiKey`, or a site Origin that matches an active key's `allowedDomains`. If neither is present, the route returns `400`. `JWT_SECRET` must match App Engine. If it is unset, those raw-event routes fail closed.

## Deploy (GCP project `node-server-apis`)

`gcloud run deploy` replaces the service template with the flags you pass. Omit `--memory`, `--cpu`, or `--min-instances` and Cloud Run falls back to 512Mi / 1 CPU / scale-to-zero. That shape aborted (signal 6) when the overview fired several heavy reads at once. Keep the capacity mitigation on every source deploy:

```bash
gcloud config set project node-server-apis

gcloud run deploy pulzivo-analytics-api \
  --source analytics-api \
  --project node-server-apis \
  --region us-east1 \
  --allow-unauthenticated \
  --port 8080 \
  --cpu 2 \
  --memory 1Gi \
  --concurrency 80 \
  --timeout 60s \
  --min-instances 1 \
  --max-instances 5 \
  --cpu-boost \
  --update-env-vars "NODE_ENV=production,MONGODB_DB=analytics,API_KEYS_COLLECTION=api_keys,EVENTS_COLLECTION=events" \
  --update-secrets "MONGODB_URI=analytics-mongodb-uri:latest,JWT_SECRET=JWT_SECRET:latest"
```

Do **not** deploy this image over Cloud Run service `analytics` (the marketing SPA).

On startup the API calls `createIndex` for `{ apiKey: 1, timestamp: 1 }` (plus event name, createdAt, receivedAt, and session_id companions). Index creation does not update or delete event documents. Dashboard routes aggregate in Mongo; they no longer pull every matching event into Node.

Ingest accepts an optional `event_id` (also `eventId`). Retries of the same id for one site are stored once. Trackers that send no id still insert every event. The unique index for that field is **not** created on startup. After #106 is merged, and before the API is deployed, the owner creates it:

```bash
MONGODB_URI=... MONGODB_DB=analytics node scripts/create-event-id-index.js --confirm
```

The script reads the database address from the environment, never prints it, and does nothing if `events_apiKey_event_id` already exists. It creates:

```javascript
db.events.createIndex(
  { apiKey: 1, event_id: 1 },
  {
    name: 'events_apiKey_event_id',
    unique: true,
    partialFilterExpression: { event_id: { $type: 'string' } },
  },
)
```

Cost: the tracker id is 16 hex characters. Each new event grows by about 30 bytes. The partial unique index adds about 40–60 bytes per event that has an id. Rows without `event_id` are not indexed.

CORS origins default in `server.js`. Extra origins can be added with `CORS_ORIGINS` (gcloud `^@^` delimiter). That variable does not remove `pulzivo.com` or localhost.

Use `--update-env-vars` and `--update-secrets`. `--set-env-vars` replaces the whole environment list and would drop live names such as `EXCLUDED_EMAILS` and `EXCLUDED_USER_IDS`.

`JWT_SECRET` is not in Secret Manager for this project yet. After the owner approves, create that secret with App Engine's existing analytics JWT value and grant the Cloud Run service account access. Do not invent a new signing value. `deploy.sh` stops if the secret is missing.

`MONGODB_URI` must be the **same prod Mongo** used by App Engine service `analytics` (database `analytics`). Create the Secret Manager secret if it does not exist:

```bash
# Use the AE analytics connection string — do not invent a new cluster.
echo -n "$AE_ANALYTICS_MONGODB_URI" | gcloud secrets create analytics-mongodb-uri \
  --project node-server-apis \
  --data-file=-
```

The image must include every sibling module `server.js` requires (`query.js`, `metrics.js`, …). The Dockerfile copies the full runtime tree after `npm ci` — do **not** `COPY server.js` alone.

## Local

```bash
cd analytics-api
npm ci
npm test
PORT=8080 HOST=127.0.0.1 npm start
```
