# Extensions

The first-party extensions that sit on the lean core: the panels, connection cards, chat providers and messaging gateways, each declared by one `intentic-extension.json`.

```mermaid
flowchart LR
    src["Bundled here<br/>registry install<br/>workspace folder"] --> ext(["extension<br/>intentic-extension.json"])
    ext -->|"views · viewers · commands"| web["Web app<br/>extension host"]
    ext -->|"server · processes · listener"| daemon["Daemon<br/>extension host"]
    ext -->|"capabilities"| cards["Connection cards"]
    cards -->|"SKILL.md + env"| agent["Agent turn"]
    ext -->|"bin · environment"| agent
    daemon -->|"listener events"| auto["Automations"]
```

- The manifest is the approval surface: the install dialog shows it, and the host refuses any registration or daemon route it does not declare. Its schema is [extension-manifest](../_shared/extension-manifest), the runtime API is [extension-api](../_shared/extension-api), and [extension-example](../_tools/extension-example) carries one contribution of every kind.
- An extension depends on six `@intentic/*` packages and their subpaths, never on another: the SDK halves [extension-api](../_shared/extension-api), [extension-ui](../_shared/extension-ui) and [connector-runtime](../_shared/connector-runtime), [extension-manifest](../_shared/extension-manifest), the wire contract [sandbox-contract](../_shared/sandbox-contract) (bare, and only the subpaths extension-api's [`EXTENSION_WIRE`](../_shared/extension-api/src/wire.ts) lists, the ones kept for extensions), and [base](../_tools/base), the dependency-free helpers extension-manifest itself stands on. Its suites may add [testing](../_tools/testing), as a devDependency. The `no-restricted-imports` override in [.oxlintrc.json](../.oxlintrc.json) holds the imports to that list, and [extension-deps.mjs](../_tools/checks/extension-deps.mjs) holds the manifests to it. The kit's `intentic-kit-check` refuses a contract subpath outside `EXTENSION_WIRE` too, in a standalone repository, and the `extension-kit` check runs it over every extension here. A subpath an extension needs joins `EXTENSION_WIRE` and the lint list, with no new extension API version: that moves only when the API's own members change.
- Nothing outside this area depends on an extension, apart from its hosts: the web app, which compiles the UI extensions into its bundle; the desktop app's files sidecar ([local-files](../_devices/local-files)), which runs ONLYOFFICE's browser engine for folders on the user's own disk through the one entry the extension exports for it, `@intentic/ext-onlyoffice/local-office`; and (2026-11-26) the owner's browser extension ([webext](../_devices/webext)), which runs the ChatGPT kit's engine in their own Chrome through `@intentic/ext-chatgpt/kit/chatgpt`. Each engine stays in its extension, which also runs it in a sandbox; `CONSUMERS` in [lib/extension-deps.mjs](../_tools/checks/lib/extension-deps.mjs) holds each host to its entries, and refuses another.
- UI extensions compile into the web bundle ([builtins.ts](../_editor/web/src/extension-host/builtins.ts)) and bake only their manifest into the sandbox image, so the Extensions tab lists them beside every other extension with one on/off switch. The four with a backend, onlyoffice, pipelines, product-health and forge-inbox, bake their built `dist` beside it as well (the bundles of [payload.mjs](../_tools/scripts/image/payload.mjs)).
- Problems found in the work have one place, the editor's **Inbox** (2026-12-19, extension API 2.81.0): forge-inbox, pipelines, product-health and the listed issues extension each register their findings there (`api.inbox`) in one row grammar (whose move, how bad, the agent on it, the press that puts one on it), and their boards leave the rail to open from the Inbox's rows. Their agent tools meet in one `inbox` server the same way (`contributes.tools.inbox`, two tools where three servers listed five). Things waiting for a person's yes are asks, not findings, and stay out of it: they have the editor's **Asks** page (extension API 2.82.0, `api.asks`), where [approvals](approvals) registers its posts, actions and hook sets and its board leaves the rail.
- Data-only packs (cards, skills, Dockerfile fragments) copy into the image as they are. connectors and chatgpt bake their backend's built `dist` beside their manifest too, so every sandbox runs them. Gateway extensions bake their manifest everywhere and ship their runnable tree in the `messaging` image pack.
- A sandbox the platform hosts sleeps when nobody uses it, and a gateway's live connection sleeps with it. An extension
  that must hear what arrives meanwhile declares a public route with `wakes: true` and hands its provider the URL
  `api.sleep.wakeUrl(path, { automationId })` answers (a webhook in place of long polling or a socket): a call there
  while the machine sleeps is answered 503 with `Retry-After` and wakes it, so the provider's retry reaches it, while an
  automation on the extension's provider is switched on. `api.sleep.beforeSleep(handler)` runs in the backend or a
  gateway process right before the machine sleeps (about ten seconds, shared), and `api.sleep.boot()` says whether the
  last stop was such a sleep and whether a request woke this boot (2026-11-27,
  [extension-api](../_shared/extension-api#hosted-sleep)). A provider that never retries still loses what it sent while
  the machine slept.
- Optional first-party extensions install from the registry like third-party ones. network, repo-apps, visitor-chat and whatsapp have their source here ([Delivery](#delivery)). The others have a repository of their own: acceptance, deployments, documentation, e-urzad (EZD RP and e-Doręczenia for Polish public offices, [intentic/extension-e-urzad](https://github.com/intentic/extension-e-urzad)), issues, knowledge, maintenance, prawo (Polish acts and rulings, [intentic/extension-prawo](https://github.com/intentic/extension-prawo)) and workflows (the workflows page; the engine that runs workflows, their release gate and the run cards on the agents board stay in the daemon and the web app). The daemon ([src/extensions](../_sandbox/sandbox/src/extensions)) enumerates baked, git-installed and workspace extensions as one list.

## Delivery

[delivery.json](delivery.json) says how each extension here reaches a sandbox, and it is the only place that does:

- `image`: baked into every sandbox image, on from the start. What the image builds and copies follows from the mark and the manifest ([payload.mjs](../_tools/scripts/image/payload.mjs)): an extension with processes ships as a deployed tree in the `messaging` pack, one with only a `server` ships its `dist`, and any other its manifest and data. One whose package exports a module is compiled into the web app.
- `registry`: in neither. It installs from a repository of its own, which holds built output and nothing written by hand.

A repository a sandbox installs from is cloned at a commit and run as it stands, with no package install and no build. For a `registry` extension, `pnpm extension:standalone <name>` builds that folder into `.extension-out/<name>/`: the manifest, `dist/`, `skills/`, the README with its links pointed back here, the licence, and a `package.json` naming this source. It fails when the manifest names a file the build did not write, or a bundle imports something a clone would not have.

To publish a change:

1. Raise `version` in the extension's `intentic-extension.json` and `package.json`, then run the command.
2. Copy `.extension-out/<name>/` over the clone of `intentic/extension-<name>` (`rsync -a --delete --exclude .git`), commit and push. The registry follows that repository's default branch and moves its listing to the new commit; the first listing is a pull request to [intentic/registry](https://github.com/intentic/registry).

To run a change in a sandbox that has the extension installed before it is published, build it and run `extension dev <name> _extensions/<name>` from this repository's root. `extension dev <name> --off` goes back to the installed version.

## Packages

| Package | Role |
| --- | --- |
| [acp-agents](acp-agents) | Chat-provider cards for OpenCode, Gemini CLI, Pi (over its own RPC) and any ACP agent. |
| [activity](activity) | Sandbox tab auditing what reached the agent and how it went. |
| [approvals](approvals) | Inbox of posts, actions, held wakes and hooks awaiting the owner. |
| [automations](automations) | Rail view to create and watch the agent's scheduled and triggered wake-ups. |
| [browsers](browsers) | Cards connecting the owner's own Chrome or Edge. |
| [chatgpt](chatgpt) | The ChatGPT kit's tools in a sandbox account's browser or the owner's own, its images there as background jobs, and the engine both run. |
| [connectors](connectors) | CLI and browser cards: GitHub, GitLab, Sentry, Postgres and more; the npm and GitHub release watch kinds. |
| [devices](devices) | Cards pairing the owner's Windows or Linux machine. |
| [discord](discord) | Discord bot card, message listener and voice-transcribing gateway. |
| [forge-inbox](forge-inbox) | The workspace repositories' open GitHub and GitLab issues and pull requests and GitHub security alerts (Issues & PRs), as a board and as the Inbox's forge findings, each with the press that puts an agent on it, and the comment, close and merge a maintainer confirms. |
| [git-history](git-history) | Per-repository commit graph with branch, stash and undo actions. |
| [google-workspace](google-workspace) | `gw` CLI for Gmail, Calendar, Drive, Docs and Sheets, plus a watcher. |
| [imap](imap) | IMAP inbox card, an `imap` CLI for reading and sending (password or OAuth2), and a mailbox watcher that wakes automations. |
| [microsoft-365](microsoft-365) | `m365` CLI for Outlook mail, calendar and OneDrive/SharePoint, with approval holds and a mail listener. |
| [network](network) | The Feed rail view and Network settings over a backend that reads feeds, Bluesky, Nostr and the intentic network into its own SQLite store, with agent tools, a curator role and an intentic-network/4 node (`registry`). |
| [onlyoffice](onlyoffice) | Office documents in an ONLYOFFICE editor, run in the browser or as a Docker document server. |
| [phones](phones) | Card pairing the owner's Android phone through the Intentic Device app. |
| [pipelines](pipelines) | A board of CI runs on the workspace repositories' remotes, its breakages the Inbox's CI findings, with a backend holding main's one fix agent, the fix agent any other failing branch gets without a press (2026-12-21) and the board's reads (2026-11-26, the daemon's `ci/` repair until then). |
| [preview](preview) | Sandbox tabs for exposed ports and the served `public/` directory. |
| [product-health](product-health) | The PostHog card, and a board of what PostHog finds wrong in the product (errors, firing alerts, health checks, Inbox reports), its findings the Inbox's PostHog ones, each with the press that puts an agent on it. |
| [repo-apps](repo-apps) | A repository's Tests and Dependencies views in the Workspace tree: its tests, adding apps to a monorepo, and a monorepo's package graph read by its backend (`registry`). |
| [slack](slack) | Slack card plus a gateway heard over Socket Mode, or on a hosted sandbox at a Request URL that wakes it. |
| [social](social) | Browser cards for acting as the owner on Reddit, X, YouTube, Facebook, Instagram and TikTok. |
| [telegram](telegram) | Telegram bot card plus a long-polling gateway. |
| [viewers](viewers) | File viewers for images, PDF, media, office formats and EPUB. |
| [visitor-chat](visitor-chat) | The chat widget a customer's site embeds so its visitors can talk to an agent: install panel, public-door backend, reply gateway and the widget itself (`registry`). |
| [whatsapp](whatsapp) | Unofficial linked-device WhatsApp: the WhatsApp number card, a gateway that holds the session and wakes automations, and the `whatsapp` CLI with its skill (`registry`). |
| [whatsapp-agent](whatsapp-agent) | WhatsApp Agent card (WhatsApp's official Agents feature) plus its long-polling gateway: the owner's own chat with the agent. |
