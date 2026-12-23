# Network

A feed that reads and checks RSS, Bluesky, Nostr and Atlas, and publishes this sandbox's own signed records.

It installs from the registry as `intentic.network` and is in no sandbox image. It adds **Feed** on the rail and
**Network** under the sandbox's Settings, and keeps its own SQLite store. The signed format it publishes is in
[network-protocol](../../_shared/network-protocol/SPEC.md). It also still reads and writes the older
`intentic-network/1` log.

## Rules

- Everything read from the network is untrusted, signed or not. Agent tools answer inside a fence.
- A verified signature proves the key, not the name. Only a checked domain, handle or followed sandbox names it.
- Addresses that come from network data go through the public-host guard ([src/net/public.ts](src/net/public.ts)).
- A new field in a signed record must have no default. A default changes entries signed before it and breaks them.
- A pinned key changes only if the old key or its recovery key vouches. A domain never says whose key is whose.
- The shelter, registry and guide roles serve other people's content. They stay off by default until the EU Digital
  Services Act duties are weighed.

## Not built yet

- Waking a sleeping hosted sandbox for a delivery.
- Sealing or opening private records, and storing blobs.
- Recovering this sandbox's author after its network store and key are both lost.
- Writing to Atlas. Atlas reading is untested against a live server.

## Key files

- [src/server/server.ts](src/server/server.ts): the backend, its tools and automation.
- [src/server/store.ts](src/server/store.ts): the database, migrations and retention.
- [src/server/verify/](src/server/verify/): how stored originals are checked again.
- [src/node/writer.ts](src/node/writer.ts): how this sandbox signs what it publishes.
- [src/node/roles/roles.ts](src/node/roles/roles.ts): holding other authors' records.
- [src/feed/](src/feed/): the Feed view.

```sh
pnpm turbo run build --filter=@intentic/ext-network
pnpm extension:standalone network
```
