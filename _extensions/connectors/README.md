# connectors

The connection cards for developer and business services, such as GitHub, Sentry, Postgres and Stripe, each with a skill
for the agent.

It also checks the npm and GitHub release watches that automations use.

## Rules

- A card's `hosts` list turns on the guard for its secret reference. It does not cover the environment variable that
  carries the same credential.
- The PostHog card is in [product-health](../product-health), whose backend needs the key.
- Do not rename a card or watch id. Saved connections and watches point at them.
- A card that needs a client program adds a Dockerfile fragment in `env/`, limited to `RUN` and `ENV`.
- Switching the extension off removes its cards, and its watches fail until it is back on.

## Key files

- [intentic-extension.json](intentic-extension.json): every card, with its fields, hosts, probe and skill.
- [src/server/github-releases.ts](src/server/github-releases.ts): the GitHub release check.
- [skills/github/SKILL.md](skills/github/SKILL.md): a typical skill.
- [../../_sandbox/sandbox/src/capabilities/handlers/cli.handler.ts](../../_sandbox/sandbox/src/capabilities/handlers/cli.handler.ts): how the daemon runs a card.
