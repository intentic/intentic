# Self-hosted platform

A Docker Compose stack that runs the platform on your own host: Postgres, the api, the web app and the edge, published through a Cloudflare tunnel.

It runs sign-in and the sandbox list. Sandboxes run elsewhere.

## Setup

1. `cp .env.example .env`. Make `BETTER_AUTH_SECRET` and `SECRETS_KEY` with `openssl rand -base64 48`. Keep `POSTGRES_PASSWORD` URL-safe. [.env.example](.env.example) explains every setting.
2. Google sign-in (recommended; the free hosted machine and Repair agent need it): put the client id and secret in `.env`, and authorize `WEB_ORIGIN` as a JavaScript origin and `API_URL/api/auth/callback/google` as a redirect URI.
3. Email sign-in codes: set `EMAIL_API_KEY` and `EMAIL_FROM` (Resend).
4. Make the edge key: `openssl genpkey -algorithm ed25519 -out ingress-key.pem`, then `openssl pkey -in ingress-key.pem -pubout`. Put the private half in `INGRESS_SIGNING_KEY` and the public half in `INGRESS_PUBLIC_KEY`, each on one line with `\n` escapes in double quotes. Set `INGRESS_ZONE` and `INGRESS_URL`.
5. Create a Cloudflare tunnel, put its token in `PLATFORM_TUNNEL_TOKEN`, and add hostnames: `app.<zone>` to `http://web:80`, `api.<zone>` to `http://api:6480`, `ingress.<INGRESS_ZONE>` and `*.<INGRESS_ZONE>` to `http://ingress:8080`.
6. Calls (optional): some networks need a relay to let a call through. Set `CALLS_TURN_KEY_ID` and `CALLS_TURN_KEY_SECRET` (Cloudflare Realtime TURN), or `CALLS_TURN_URLS` and `CALLS_TURN_SECRET` for a coturn of yours with `use-auth-secret`.
7. `docker compose up -d`. To undo an upgrade, see [restoring a backup](../../../_platform/api/README.md#restoring-from-a-pre-migration-backup).

## Rules

- Compose passes only the variables it names. A new setting needs a line in [docker-compose.yml](docker-compose.yml).
- Without `ingress` and `INGRESS_SIGNING_KEY`, no sandbox can be made reachable.
- Encrypt the host disks and backups.
- A sandbox's store key is at `~/.intentic/keys/at-rest-<slug>.key` on its host. Copy it to your key store; encrypted stores cannot be opened without it. It covers saved secrets and accounts, not `/work` or `/history`.
