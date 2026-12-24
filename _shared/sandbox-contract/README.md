# sandbox-contract

The wire contract between the editor and the sandbox daemon: every route, its data shapes and who may call it.

Route groups are in `src/contracts/`, shapes in `src/schemas/`, and `src/index.ts` assembles `sandboxContract`. It also defines what computers, the browser extension, phones and runners serve back to the daemon, the [network protocol](../network-protocol/SPEC.md)'s types, and rules both ends must compute the same way.

## Rules

- Access policy sits beside each route (`procedure()`). Streams, upgrades, byte bodies and doors with their own credential go in `RAW_ROUTES`. Never spell a route a second time.
- A sandbox may run an older daemon than the editor. New fields are optional, features gate on `supportsRoute`, and `OLDEST_SUPPORTED_DAEMON` is the floor.
- `contract.lock.json` records the wire surface. Removing or narrowing fails CI unless a commit declares the break.
- Import a name from the module that declares it, not from the bare package.
- Every public-key use is hybrid: a classical and a post-quantum algorithm, both required. Use a suite from `src/protocol/crypto/`. Each format names its suite, and once a peer has shown a post-quantum key its classical form is refused. Where an outside system dictates an algorithm, say so with `// allow(crypto-primitives): <why>`.
- `golden/` files hold the Kotlin, Blood and Rust ports to the same bytes. Change them with the scripts in `scripts/`.
- `src/netd/generated/` comes from netd's Blood. Edit the Blood.
- Write editor addresses only through `src/app-routes/`.
- A group too large for the TypeScript declaration limit (TS7056): name its large schema with an interface.

## Key files

- [src/index.ts](src/index.ts): `sandboxContract` and its route tables.
- [src/protocol/route-meta.ts](src/protocol/route-meta.ts): per-route policy fields.
- [src/protocol/raw/raw-routes.ts](src/protocol/raw/raw-routes.ts): routes served outside the typed client.
- [src/state/daemon-floor.ts](src/state/daemon-floor.ts): the oldest daemon supported.
- [src/app-routes/app-pages.ts](src/app-routes/app-pages.ts): every editor page's address.
- [contract.lock.json](contract.lock.json): the committed fingerprint.

## Commands

```sh
pnpm --filter @intentic/sandbox-contract lock   # rebuild and rewrite contract.lock.json
pnpm --filter @intentic/sandbox-contract test
```
