# prisma

The platform's Postgres schema, its migration history and the generated client, shared as `@intentic/prisma`.

## Rules

- Migrations are append-only. `check-migrations.sh` fails on an edited migration, a new `NOT NULL` column without a `DEFAULT`, or a history that does not produce `schema.prisma`.
- Old and new api builds overlap during a deploy, so drop a column only after the release that stopped using it (`@ignore` it first). `check-migrations.sh` refuses a drop, rename, retype or `SET NOT NULL` without an `-- old api: <why>` line.
- Some state lives only in SQL triggers, which `migrate diff` cannot see: they record deleted sandboxes and refuse deleting one bound to an organisation.
- At boot the api dumps the database, migrates, and stops if the database differs from the schema ([restoring](../api/README.md#restoring-from-a-pre-migration-backup)).

## Failed migration

`Error: P3009` in the api log means a migration failed once. Prisma then refuses all later ones, and redeploying does not help.

1. Find the Postgres error in the api log.
2. Leave the failed file alone. Write a new migration that finishes the change, each statement guarded (`IF NOT EXISTS`, `WHERE ... IS NULL`). Land it on main.
3. Mark the failed one as applied:

   ```sh
   docker run --rm -e DATABASE_URL ghcr.io/intentic/api:latest \
       bun node_modules/prisma/build/index.js migrate resolve --applied <failed_migration> \
       --config node_modules/@intentic/prisma/prisma.config.ts
   ```

4. Redeploy.

A boot that stops at `migrate diff` instead means the database has drifted. The logged diff says where.

## Key files

- [schema.prisma](schema.prisma): every table, with what each column means.
- [client.ts](client.ts): the package entry.
- [migrations/20260901190000_tunnel_id_backfill/migration.sql](migrations/20260901190000_tunnel_id_backfill/migration.sql): an example of a guarded fix.

## Commands

```sh
pnpm db:up                                                   # repo root: local Postgres, migrated
pnpm --filter @intentic/prisma migrate:dev --name <change>   # after editing schema.prisma
pnpm --filter @intentic/prisma build                         # regenerate the client
bash _tools/scripts/verify/check-migrations.sh               # CI's migration rules
```
