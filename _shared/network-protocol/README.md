# network-protocol

The shared code of intentic-network/4, a protocol for publishing signed records that anyone can check with the author's keys.

The full specification, which others can implement from, is [SPEC.md](SPEC.md).

This package holds the part every implementation shares: the shapes, the bytes each signature covers, and the checks a
reader runs. It holds no key and does no I/O. A host passes in the signature check and, to write, the signer. The only
host here is the [network extension](../../_extensions/network).

## Rules

- A change to a signed shape, to canonical JSON or to a signature purpose breaks every record already signed. Change
  SPEC.md in the same commit.
- Keep the fields you do not know in signed objects. Dropping one breaks the signature and the id.

## Key files

- [SPEC.md](SPEC.md): the specification.
- [src/keys/key-set.ts](src/keys/key-set.ts): reading an author's keys and who may remove whom.
- [src/envelope.ts](src/envelope.ts): the signed wrapper around a record, and its checks.
- [src/envelope-state.ts](src/envelope-state.ts): what an author says now, and what a holder drops.
- [src/doors/node-wire.ts](src/doors/node-wire.ts): every request a node serves and its shapes.

```sh
pnpm --filter @intentic/network-protocol test
```
