# Editor edge failover

A Cloudflare Worker in front of app.intentic.dev that passes requests to the origin and, only when the origin fails, answers from a copy of the released editor kept at the edge.

## Rules

- The copy never answers a write, `/wire/` or a Range request.
- The copy follows a release and never runs ahead of it: `_tools/scripts/platform/ship-web.sh` runs `deploy-edge.sh` after the origin serves it.
- Without `CLOUDFLARE_API_TOKEN` the script skips and exits 0.

To check a copy without uploading it:

```sh
EDGE_DRY_RUN=1 ./deploy-edge.sh <version>
```

The request header `x-intentic-edge-fallback: force` serves the copy without asking the origin.

## Key files

- [worker.ts](worker.ts): when the copy answers.
- [deploy-edge.sh](deploy-edge.sh): builds, uploads and reads back the copy.
- [wrangler.jsonc](wrangler.jsonc): the Worker's settings.
