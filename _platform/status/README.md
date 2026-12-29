# Status page

A Cloudflare Worker that checks the platform every minute and serves status.intentic.dev.

It runs outside the server it watches, so it can report that the server is down. It probes the api (`/api/identity`, which needs the database), the editor and the edge (`/health`). No answer or a wrong one is `down`. A slow one is `degraded`, and so is the editor served from its edge copy. A state changes only after two checks agree. If its storage refuses, it answers from a live check, without history. `GET /api/status` gives the same as JSON.

## Deploying

By hand, from the repository root:

```sh
CLOUDFLARE_API_TOKEN=... wrangler deploy --config _platform/status/wrangler.jsonc
CLOUDFLARE_API_TOKEN=... wrangler secret put ALERT_WEBHOOK_URL --config _platform/status/wrangler.jsonc   # optional, Discord-style webhook
```

`wrangler dev --test-scheduled` with the same `--config` runs it locally, and `GET /__scheduled` runs one check.

## Key files

- [worker.ts](worker.ts): the probes, the stored day, the alert and the page.
- [wrangler.jsonc](wrangler.jsonc): the cron, storage and domain.
- [worker-runtime.d.ts](worker-runtime.d.ts): Cloudflare types, declared here because this is not a workspace package.
