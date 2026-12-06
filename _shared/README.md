# Shared contracts

The wire contracts, extension SDKs, shared stylesheets and pure helpers that more than one part of intentic is written against, kept below every part so any part can depend on them.

```mermaid
flowchart LR
    web["Editor<br/>browser"] -- "api-contract" --> api["Platform api"]
    daemon -- "api-contract<br/>ingress" --> api
    web -- "sandbox-contract" --> daemon["Sandbox daemon"]
    daemon -- "sandbox-contract<br/>inverted" --> peers["Machines · browser extension<br/>runners"]
    ext["Extensions"] -- "extension-api<br/>extension-ui" --> web
    ext -- "extension-manifest" --> daemon
    gateways["Connector gateways"] -- "connector-runtime" --> daemon
    launchers["ic · providers<br/>hosted pool"] -- "sandbox-run" --> daemon
    site["intentic.dev"] -. "sandbox-openapi<br/>documents" .-> daemon
    daemon -- "registry" --> reg["Extension registry<br/>git repo"]
    site -- "registry" --> reg
```

| Package | Role |
| --- | --- |
| [api-contract](api-contract) | The editor's oRPC contract with the platform api, and the routes machines call on it. |
| [capability-catalog](capability-catalog) | Capability tiles, their add forms and what connecting one does. |
| [connector-runtime](connector-runtime) | Gateway shell the chat connector extensions run on. |
| [contract-serve](contract-serve) | Answers sandbox-contract requests from typed handlers, for stand-ins for the daemon. |
| [entry-css](entry-css) | The house materials the site and app share, and the site's look for the sign-in and setup screens. |
| [extension-api](extension-api) | Versioned host API an extension's code programs against. |
| [extension-manifest](extension-manifest) | Schema of `intentic-extension.json`, what an extension declares. |
| [extension-ui](extension-ui) | Host-provided UI kit extensions render with. |
| [network-ledger](network-ledger) | intentic-ledger/1: the network's consensus tier, accounts certified by witness quorums and closed once a day. |
| [network-protocol](network-protocol) | intentic-network/4: authors named by the hash of their inception statement, records in thin envelopes their devices sign, and the doors that hold and find them. |
| [registry](registry) | Extension registry file format: sha-pinned pointers, trust, scan facts. |
| [relay](relay) | How the edge and the sandbox's netd relay HTTP over a tunnel's streams (Rust). |
| [sandbox-contract](sandbox-contract) | Wire contract between the editor and the sandbox daemon. |
| [sandbox-openapi](sandbox-openapi) | The daemon's contract as an OpenAPI 3.1 document. |
| [sandbox-run](sandbox-run) | How a sandbox container starts: names, privileges, env, Fly config. |
| [workspace-ignore](workspace-ignore) | Which workspace paths are project files and which are noise. |
| [workspace-setup](workspace-setup) | Which dependency manager a project needs, for the upload in the browser and the daemon. |

## The boundary

Nothing in `_shared/` depends on another part. A package here may depend on other `_shared/` packages and on the
`_tools/` foundation, counting a `_tools/` package only while it too stays off the other parts. That keeps a contract
cheap to take: depending on one never pulls in a second part.
[`shared-boundary.mjs`](../_tools/checks/shared-boundary.mjs) enforces the rule on every manifest and import, type-only
imports included, and records each standing exception with its reason:

- `extension-ui` re-exports [`_editor/ui`](../_editor/ui), because the kit is a slice of the app's own design system.
