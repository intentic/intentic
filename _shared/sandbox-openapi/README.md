# sandbox-openapi

Generates the sandbox daemon's wire contract as one OpenAPI 3.1 document, which the site renders as its API reference and serves as `openapi.json`.

```mermaid
flowchart LR
    contract["sandbox-contract<br/>sandboxContract"] --> spec(["sandboxSpec"])
    groups["groups.ts<br/>shelves · group prose"] --> spec
    security["security.ts<br/>session · control token"] --> spec
    spec --> json["/api/openapi.json"]
    spec --> pages["Site API reference<br/>/api pages"]
```

- Paths, methods and schemas are derived from `sandboxContract` when the site builds. No copy of the document is
  committed, since a route's change already shows in the contract's own diff.
- What the contract cannot state is authored here: the reading order and audience of each route group
  (`SPEC_GROUPS`, `SPEC_SHELVES`, the sections of the reference) and the two credentials, because authorization is middleware in the daemon rather
  than part of each route.
- `zodConverter` turns zod schemas into JSON Schema with `z.toJSONSchema`, keeping request and response shapes apart
  where `.default()` or `.stringbool()` makes them differ.
- `spec.test.ts` fails when a route is missing from the document, a contract group has no entry in `groups.ts` (so an
  operation would carry no tag), an entry has no routes, or two runs produce different documents. The site builds one
  reference page per entry, so a group without one would publish routes no page shows and links that 404.

## Key files

- [src/spec.ts](src/spec.ts): `sandboxSpec` and `serializeSpec`: the document, generated from the contract.
- [src/groups.ts](src/groups.ts): the hand-written groups and shelves the reference rail is built from, with the
  connected systems' groups in [src/connection-groups.ts](src/connection-groups.ts).
- [src/security.ts](src/security.ts): the session bearer and control-token schemes, with each token scope's reach.
- [src/converter.ts](src/converter.ts): zod to JSON Schema for oRPC's OpenAPI generator.
- [src/spec.test.ts](src/spec.test.ts): coverage, grouping and determinism, checked by walking the contract.
