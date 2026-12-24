# Shared contracts

The wire contracts, extension SDKs, shared stylesheets and pure helpers that more than one part of intentic is written against, kept below every part so any part can depend on them.

| Package | Role |
| --- | --- |
| [api-contract](api-contract) | The editor's oRPC contract with the platform api, and the routes machines call on it. |
| [awslc](awslc) | The cryptography and TLS of every Blood program, from AWS-LC. |
| [capability-catalog](capability-catalog) | Capability tiles, their add forms and what connecting one does. |
| [connector-runtime](connector-runtime) | Gateway shell the chat connector extensions run on. |
| [contract-serve](contract-serve) | Answers sandbox-contract requests from typed handlers, for stand-ins for the daemon. |
| [entry-css](entry-css) | The house materials the site and app share, and the site's look for the sign-in and setup screens. |
| [extension-api](extension-api) | Versioned host API an extension's code programs against. |
| [extension-manifest](extension-manifest) | Schema of `intentic-extension.json`, what an extension declares. |
| [extension-ui](extension-ui) | Host-provided UI kit extensions render with. |
| [fetch](fetch) | HTTPS client that waits, for `ic` and the mobile app. |
| [jsonx](jsonx) | JSON as Rust's serde has it, for Blood. |
| [network-protocol](network-protocol) | How signed records are named, signed, held and found across the network. |
| [pq-suite](pq-suite) | The hybrid post-quantum suites outside TypeScript. |
| [quic](quic) | QUIC, HTTP/3 and WebTransport for Blood. |
| [reactor](reactor) | Event loop, HTTP/1.1, HTTP/2, WebSocket and yamux for Blood servers. |
| [registry](registry) | Extension registry file format: sha-pinned pointers, trust, scan facts. |
| [relay](relay) | How the edge and the sandbox's netd relay HTTP over a tunnel's streams (Blood). |
| [rtc](rtc) | WebRTC with a browser, for castd and remoted. |
| [sandbox-contract](sandbox-contract) | Wire contract between the editor and the sandbox daemon. |
| [sandbox-openapi](sandbox-openapi) | The daemon's contract as an OpenAPI 3.1 document. |
| [sandbox-run](sandbox-run) | How a sandbox container starts: names, privileges, env, Fly config. |
| [vt100](vt100) | The screen of a terminal, for Blood. |
| [workspace-ignore](workspace-ignore) | Which workspace paths are project files and which are noise. |
| [workspace-setup](workspace-setup) | Which dependency manager a project needs, for the upload in the browser and the daemon. |

## The boundary

Nothing in `_shared/` depends on another part. A package here may depend on other `_shared/` packages and on the
`_tools/` foundation, counting a `_tools/` package only while it too stays off the other parts. That keeps a contract
cheap to take: depending on one never pulls in a second part.
[`shared-boundary.mjs`](../_tools/checks/shared-boundary.mjs) enforces the rule on every manifest and import, type-only
imports included, and records each standing exception with its reason:

- `extension-ui` re-exports [`_editor/ui`](../_editor/ui), because the kit is a slice of the app's own design system.
