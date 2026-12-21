# prisma

The platform's Postgres schema, its append-only migration history and the Prisma client generated from them, shared as `@intentic/prisma`.

```mermaid
flowchart LR
    schema["schema.prisma"] -- "prisma generate" --> client(["@intentic/prisma<br/>generated client"])
    client --> api["api"]
    migrations["migrations/"] -- "migrate deploy<br/>at api boot" --> db[("Postgres")]
    api --> db
    ci["CI: check-migrations.sh"] -- "replay and diff" --> migrations
```

- Tables include Better Auth's users and sessions, sandboxes and their members, the hosted lane (machines, pool,
  builds, usage, plan), the wallet and admin stats. The comments in `schema.prisma` say what each column means.
- `model_catalog` retains each integration's last successful public model discovery and its verification time across
  platform replicas and restarts (`20261022120000_model_catalog`). Credentials are never stored in it.
- A sandbox's `scheduledWakeAt` and `scheduledWakeRetryAt` keep its hosted sleep alarm and the next permitted wake
  attempt in Postgres (`20261018120000_scheduled_wake`). The api claims attempts against the unchanged deadline and
  the ready daemon cancels it. (2026-10-18: an in-process timer would disappear on an api restart.)
- `personSeenAt` is the last moment a person was there, which the free lane's idle collection measures from
  (`20261018180000_person_seen`, backfilled from `lastSeenAt`, since before the alarm every boot was somebody's).
- A sandbox's `wakeDoors` holds the wake doors its hosted daemon slept with, a path prefix and the SHA-256 of a secret
  each, never the secret; `requestWakeAt`, `requestWakeDay` and `requestWakeCount` hold the request wake under way and
  how many the day started (`20261127120000_wake_doors`, the api's `hosted-request-wake.ts`).
- `sleep_watch` holds a hosted sandbox's Discord bot token while it sleeps, encrypted with `SECRETS_KEY`, for a
  connection whose owner turned that on, and `sleep_heard` where the messages for the bot were while it slept, ids only
  (`20261127140000_sleep_watches`, the api's `sandbox/hosted/sleep-watch/`). Both go with their sandbox.
- Shared links (`20261214120000_shared_links`, the api's `src/share`): `share` is one link, its owner, its access (a
  password's salt and the SHA-256 of its check, never the password; the invited addresses), its version and counts;
  `share_blob` each encrypted blob the store holds for it; `share_viewer` who opened it, an invited visitor by address
  and anyone else by an HMAC under `share_visitor_salt`'s salt of the day (both deleted after two days);
  `share_sign_in_code` a mailed code's HMAC; `share_report` visitors' reports. All go with their share, and a share goes
  with its sandbox or its account. An `AFTER DELETE` trigger on `share` records a `share_purge` row for every deleted
  share, so the store is emptied of it however the row went.
- The agent wallet's approvals (`20261221130000_wallet_approvals`, the api's `src/wallet`): `wallet` gains the
  member's rules (`unaskedMaxUsd`, the most paid without asking, seeded from `perPaymentMaxUsd`; `allowHosts`,
  `denyHosts`; `requirePasskey`). `wallet_payment` becomes a ledger of signed authorizations, x402 payments and
  withdrawals, with the EIP-3009 `nonce` (unique per wallet), `validBefore`, `status` (`signed`, `settled`, `expired`),
  the settling `transaction` and the approval it spent; rows from before it read as settled, valid until ten minutes
  after they were made. `wallet_approver` holds the passkeys (public keys) a member pinned to approve payments, and
  `wallet_approval` each yes, spent once by the payment it named, both deleted with their account.
- The wallet's cards (`20261221140000_wallet_cards`, the api's `src/wallet/cards/`): `wallet_card` is one card made
  for one purchase, on Stripe Issuing or the owner's Link wallet. It holds the rail's id for it, its last four digits,
  brand and expiry, the purchase it was made for (unique per account by the sandbox's `purchaseId`), its limit and
  life, how much was authorized and spent, and the approval it spent. It never holds the number or the CVC.
  `wallet_card_account` is one row per account: the Issuing cardholder's id, and the Link sign-in (its tokens and, while
  a sign-in runs, its device code, both encrypted with `SECRETS_KEY`). `wallet_approval` gains the `card` kind's
  `rail`, `amountMinor` and `currency`; its `network`, `payTo` and `amountUsd` become null for a card. Both new tables
  go with their account. A card whose approval row goes keeps its row, with `approvalId` set null.
- `trial_usage` held each account's free-trial spend per UTC day. The free trial was retired on 2026-12-21: the api
  no longer writes it, the retention sweep and the personal-data export still read it, and it stays while the release
  before the retirement may still run during a deploy. So does `admin_daily_stat.trialMessages`, which
  `20261221160000_trial_retired` gave a default of 0 so the rollup could stop writing it. A later migration may drop
  both.
- A sandbox's `color` (`20261124120000_sandbox_color`) is its owner's pick of the colour every member's editor tints its
  rail, wallpaper and composer with; null until one is picked. `sandbox_trash.color` keeps it through the recovery
  window, so a restore brings it back beside the logo.
- A sandbox's `daemonTokens` (`20261201120000_daemon_tokens`) are the platform's version-2 (hsig/1) tokens its daemon
  said on its last announce that it verifies (`pa2`, `sp2`, `ot2`), which the api mints it in place of the Ed25519
  ones (its `platform-tokens.ts`). Empty on every row from before it, and again after an announce that names none.
- A sandbox's `listedSandbox` and `listedKey` (`20261214120100_listed_identity`) pin a row attached here, for a
  sandbox whose home is another platform, to that sandbox's s2s id and key fingerprint, on its signed consent (the
  api's `src/directory/listed-identity.ts`). The directory takes that row's card with no connect token while they
  match. `listedKey` is unique, so a key is pinned on one row at most. Null on every other row.
- A sandbox's `firstTurnAt` (`20261126180000_sandbox_first_turn`) is when the first turn a person started on it finished
  without failing, as its daemon recorded it and announced: the operator funnel's activation. Null until such a turn,
  and on every row from before it until its daemon, on a release that records it, finishes one.
- A sandbox's `activeHost` and `activeEpoch` name the one copy that runs it and how many takeovers moved it
  (`20261111120000_active_host`, backfilled from the newest copy in `seenInstances`); the rules are in the api's
  `src/sandbox/active/active-host.ts`.
- Some database state lives only in SQL. `20261002120000_platform_memory` adds a trigger on `sandbox` that
  writes a `sandbox_tombstone` for the tunnel id of every deleted row and rotated token (cascades included), and the
  one `platform_identity` row that migration minted for its database. Neither appears in a `migrate diff`, and both are
  what tells a forgotten sandbox from a deleted one ([platform.md](../../docs/architecture/platform.md#when-the-platform-forgets)).
- `20261015130000_org_bound_sandbox_guard` adds a `BEFORE DELETE` trigger that refuses deletion while `sandbox.orgId`
  is set, including account-deletion cascades. An organisation admin releases the sandbox first. Together with the
  API's row locks, this preserves the binding under concurrent changes; [organisations.md](../../docs/architecture/organisations.md)
  covers the remaining ownership limits. `20261015120000_org_policy_reset` records when a daemon reports a lower held policy version.
- Migrations are append-only. `_tools/scripts/verify/check-migrations.sh` (CI's `migrations` job) fails when an
  applied migration changes, when a new one adds a `NOT NULL` column with no `DEFAULT`, or when replaying the history
  does not produce `schema.prisma`.
- The api image runs `migrate deploy` and then `migrate diff --exit-code` at boot, and stops if the live database
  differs from the schema baked into that image. Before `migrate deploy` applies anything it dumps the database, and
  a failed dump stops the boot ([api README](../api/README.md#restoring-from-a-pre-migration-backup)).
- `prisma.config.ts` loads the repo-root `.env` for `DATABASE_URL`; `build` generates with a placeholder URL, so
  building needs no database.

## Key files

- [schema.prisma](schema.prisma) — every table, with what each column is for.
- [prisma.config.ts](prisma.config.ts) — schema and migrations paths, resolved from this file wherever Prisma runs.
- [client.ts](client.ts) — re-exports the generated client as the package entry.
- [migrations/20260901190000_tunnel_id_backfill/migration.sql](migrations/20260901190000_tunnel_id_backfill/migration.sql) — a guarded forward fix, the model for the runbook below.

## Commands

```sh
pnpm db:up                                                   # repo root: local Postgres, migrations applied once DATABASE_URL is checked to reach it
pnpm --filter @intentic/prisma migrate:dev --name <change>   # after editing schema.prisma
pnpm --filter @intentic/prisma build                         # regenerate the client
bash _tools/scripts/verify/check-migrations.sh               # the CI migration rules, locally
```

## Failed migration

`Error: P3009` in the api log means a migration failed against that database once. Prisma then refuses every later
migration, so the api never boots and no redeploy clears it.

1. Find the Postgres error for the failed migration in the api log.
2. Leave its file alone. Write a new migration that completes the change on a table with rows, each statement
   guarded (`IF NOT EXISTS`, `WHERE … IS NULL`) so it changes nothing where the original applied. Land it on main.
3. Record the failed one as applied, from the api image against that database:

   ```sh
   docker run --rm -e DATABASE_URL ghcr.io/intentic/api:latest \
       bun node_modules/prisma/build/index.js migrate resolve --applied <failed_migration> \
       --config node_modules/@intentic/prisma/prisma.config.ts
   ```

4. Redeploy. The boot applies the new migration, and `migrate diff` confirms the database matches `schema.prisma`.

The boot dumped the database before the failed attempt. When fixing forward is not an option, restoring that dump and
running the previous build is the way back ([api README](../api/README.md#restoring-from-a-pre-migration-backup)).

A boot that stops at `migrate diff` instead means the database has drifted from the migrations; the logged diff says
where.
