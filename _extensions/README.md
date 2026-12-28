# Extensions

The first-party extensions that sit on the small core: the panels, connection cards, chat providers and messaging gateways, each declared by one `intentic-extension.json`.

## Rules

- The manifest is what the user approves. The host refuses anything it does not declare.
- An extension imports only the SDK packages, the contract subpaths in `EXTENSION_WIRE` and `base`; `.oxlintrc.json` refuses the rest.
- [delivery.json](delivery.json) is the one place saying whether an extension is baked into the image or installed from the registry.

## Delivery

To publish a `registry` extension:

1. Raise `version` in its `intentic-extension.json` and `package.json`.
2. Run `pnpm extension:standalone <name>`.
3. Copy `.extension-out/<name>/` over a clone of `intentic/extension-<name>`, commit and push.

To try a change first, run `extension dev <name> _extensions/<name>`.

## Packages

| Package | Role |
| --- | --- |
| [acp-agents](acp-agents) | Cards for OpenCode, Gemini CLI, Pi and any ACP agent. |
| [activity](activity) | What reached the agent and how it went. |
| [approvals](approvals) | Posts and actions waiting for your yes. |
| [automations](automations) | The Automations view. |
| [browsers](browsers) | Cards connecting your own Chrome or Edge. |
| [chatgpt](chatgpt) | ChatGPT tools for a browser. |
| [connectors](connectors) | Cards for GitHub, GitLab, Sentry, Postgres and more. |
| [devices](devices) | Cards pairing your computer. |
| [discord](discord) | Discord bot and listener. |
| [forge-inbox](forge-inbox) | Issues, pull requests and security alerts. |
| [git-history](git-history) | Commit graph. |
| [google-workspace](google-workspace) | Gmail, Calendar and Drive. |
| [imap](imap) | Mailbox card and watcher. |
| [microsoft-365](microsoft-365) | Outlook, calendar and OneDrive. |
| [network](network) | The Feed view. |
| [onlyoffice](onlyoffice) | Office document editor. |
| [operations](operations) | What is wrong with the things you run. |
| [phones](phones) | Card pairing your Android phone. |
| [pipelines](pipelines) | CI runs and fixes. |
| [preview](preview) | Exposed ports and public files. |
| [product-health](product-health) | What PostHog finds wrong. |
| [repo-apps](repo-apps) | A repository's tests and dependencies. |
| [slack](slack) | Slack card and gateway. |
| [social](social) | Browser cards for social sites. |
| [telegram](telegram) | Telegram bot. |
| [viewers](viewers) | File viewers. |
| [visitor-chat](visitor-chat) | Chat widget for your site. |
| [whatsapp](whatsapp) | Linked-device WhatsApp. |
| [whatsapp-agent](whatsapp-agent) | WhatsApp's official Agents feature. |
