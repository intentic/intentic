# api-contract

The typed agreement with the platform api: the editor's `/rpc` procedures, and the plain routes that machines call.

Nothing here carries traffic between the editor and a sandbox; that is `@intentic/sandbox-contract`.

## Rules

- Older editors, sandboxes and `ic` builds keep calling. Add fields as optional, and announce a new ability (such as `hostedOffer.startJourney`) so a client does not guess it.
- Machine routes (`PLATFORM_INGRESS`) answer every refusal as `{ "error": ... }`. A bad label sent by a machine is dropped, not refused. The Blood and shell callers spell the paths themselves, and a test pins them.
- Do not re-export sandbox types. The import should say which contract a type belongs to.

## Key files

- [src/index.ts](src/index.ts): `apiContract`, every procedure by domain.
- [src/ingress/routes.ts](src/ingress/routes.ts): every machine route and what proves the caller.
- [src/schemas.ts](src/schemas.ts): the platform's shapes and limits.
- [src/organisations.ts](src/organisations.ts): the organisation procedures.
