# api

The platform's HTTP server (`@intentic/api`): sign-in, the registry of sandboxes and their addresses, hosted machines, billing, the agent wallet and shared links.

The editor calls it under `/rpc`. Machines (the sandbox, `ic`, the edge) call plain routes listed in `PLATFORM_INGRESS` in [`@intentic/api-contract`](../../_shared/api-contract). It stores where each sandbox answers; it does not carry the traffic. A feature whose credentials are unset is switched off.

## Rules

- The sandbox container is not trusted. The wallet signer reads every limit from the database, never from the request.
- A sandbox is taken off the edge only by a deletion record, never by a missing row. A restored or wrong database must not disconnect everyone. Set `DATABASE_EXPECTED_IDENTITY` to refuse the wrong one.
- An owner hears that a sandbox is gone only when nothing else explains its silence.
- Rotating `BETTER_AUTH_SECRET` changes every key derived from it: the identity key and share passes when unset, and the free-tier history of deleted accounts.
- Production refuses to start without `SECRETS_KEY`. Without it, tokens would be stored in plain text.
- A new setting in `src/config.ts` also needs a line in the self-host compose file and in the production stack's own copy (radarsu/infra).
- Turn off cancel and update in the Stripe customer portal configuration. A change made there bypasses every sandbox.

## Key files

- [src/app.ts](src/app.ts): middleware, machine routes and where `/rpc` is mounted.
- [src/config.ts](src/config.ts): every setting, its env var and default.
- [src/router.ts](src/router.ts): the `/rpc` handlers, one per domain.
- [src/sandbox/silence/silence-verdict.ts](src/sandbox/silence/silence-verdict.ts): when that is said.
- [src/sandbox/hosted/hosted.ts](src/sandbox/hosted/hosted.ts): hosting.
- [src/admin/operator-problems.ts](src/admin/operator-problems.ts): the platform's open problems, for the operator's sandbox or by mail.
- [src/wallet/wallet-rules.ts](src/wallet/wallet-rules.ts): what a payment must pass.

## Commands

```sh
pnpm db:up                           # repo root: Postgres in Docker, migrated
pnpm --filter @intentic/api dev      # reads the root .env
pnpm --filter @intentic/api test
pnpm --filter @intentic/api fleet    # read-only: what runs on Fly, and for whom
```

## Restoring from a pre-migration backup

The api dumps the database before a migration. Restoring loses all since. Run in the stack's directory: `_tools/selfhost/platform`, or in production `/root/.intentic/machine/stacks/intentic-platform` on z440 after `export COMPOSE_FILE=intentic-platform.compose.yaml`.

1. Find the dump: `docker compose run --rm --no-deps api ls -l /backups`
2. `docker compose stop api`
3. Restore it:

   ```sh
   docker compose run --rm --no-deps api sh -c \
       'pg_restore --dbname="${DATABASE_URL%/*}/postgres" --clean --if-exists --create --exit-on-error "$1"' \
       restore /backups/<file>.dump
   ```

4. Run the build from before the migration. Self-hosted: set `INTENTIC_IMAGE_TAG=sha-<short sha>` in `.env`, then `docker compose up -d api`. Production: press Roll back on the Deployments board. Never edit its `.env` by hand.
