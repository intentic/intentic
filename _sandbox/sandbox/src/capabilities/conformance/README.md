# Capability conformance

One table of scenarios checks a connection card against a local fake of the vendor, on every push, and against the real service, nightly.

The nightly run needs `INTENTIC_E2E_CAPABILITIES` and test accounts. A card with missing secrets is skipped and names them in the test title.

## Add a card

1. Write `<card>/<card>.fake.ts` with only the endpoints the scenarios use (`@intentic/testing/http-fake`). Give each field you read a schema, and use it on live answers too.
2. Export `conformance` from `<card>.conformance.ts`. Keep assertions in that one table. Build the world with `kit/card`, `kit/gateway` and `kit/command`.
3. Mark writes with `writes: true` and name their scratch target in `requiredSecrets`. Mark a scenario unsafe to run live as `fakeOnly`, with the reason. A broker rule is not a safe enough guard for a destructive check.
4. Add `.conformance.integration.test.ts` and `.conformance.e2e.test.ts` calling `registerConformance`.
5. Register cleanup with `kit/cleanup` before a write, the scratch cleanup last.
6. Pass the card's secret names through turbo and the nightly job.

A known product failure goes in a scenario's `todo`, with evidence.

## Run

From the repo root:

```sh
pnpm --filter @intentic/sandbox test github.conformance.integration
pnpm e2e:capabilities
```
