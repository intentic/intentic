# ingress

The edge every sandbox hostname points at: it terminates TLS and carries browser traffic down the tunnels sandboxes dial.

It routes each request by its Host. It has no database: tunnels are held in memory, so a restart drops them all and each sandbox dials again.

## Rules

- Never publish `INGRESS_INTERNAL_PORT` (8081). Listening only on the private address is the peer protocol's one lock.
- A sandbox image may get a tag people pull only after the live edge lists the tunnel door its netd dials ([require-edge-door.sh](../../_tools/scripts/image/require-edge-door.sh)).
- `/tunnel/v1` is for old sandboxes. Some never ping, so the edge must ping them.
- Each machine tells the api every minute every tunnel it holds; one left out reads as a lost sandbox.
- A sandbox can also answer at its owner's domain, whose certificate the api hands over. Never route a name the api did not list: it checks whose domain it is.
- What a stranger may name (a host, a header) is a key only in a `SecureMap`.
- Setting up a new deployment: the api issues one wildcard certificate over DNS-01, so no other DNS-01 delegation may hold that name.

## Key files

- [src/rules](src/rules): what is allowed and who holds what, with no socket: grants, the cluster, wakes, certificates.
- [src/rules/own_domains.blood](src/rules/own_domains.blood): the domains sandbox owners added.
- [src/rules/clients.blood](src/rules/clients.blood): how much one visitor may take.
- [src/edge/routes.blood](src/edge/routes.blood): which answer a request gets.
- [src/config.blood](src/config.blood): every setting.

## Commands

```sh
blood test _platform/ingress
pnpm --filter @intentic/ingress docker:release
```

## Deploying

CI runs [deploy-ingress.sh](../../_tools/scripts/platform/deploy-ingress.sh) on push to main; it needs `FLY_API_TOKEN`. An unchanged build is not rolled, since a roll drops every tunnel (`INGRESS_FORCE_ROLL=1` rolls anyway). Secrets and region counts are set by hand with `fly`: `INGRESS_PUBLIC_KEY`, `PLATFORM_URL`, `INGRESS_PLATFORM_TOKEN`, `INGRESS_TLS_PORT=8443`, `INGRESS_PROXY_PROTOCOL=true`.

Each machine keeps the certificate and the list of own domains on a volume of its own, for a restart while the api is down. Create it before the machine:

```sh
fly volumes create ingress_state --size 1 --region <region> -a intentic-ingress
```

## QUIC on Fly

Off: Fly's UDP return path dropped most replies, which stalled requests. To turn it on you need a dedicated IPv4, `INGRESS_QUIC_PORT=443` (Fly cannot remap UDP ports), `INGRESS_QUIC_HOST=fly-global-services`, `INGRESS_ALT_SVC`, a UDP service in [fly.toml](fly.toml), then a forced roll with `INGRESS_EXPECT_QUIC=1`.

## Rolling back

1. Restore Fly's own certificate (`flyctl certs add '*.sbx.intentic.dev'` plus its `_acme-challenge` CNAME) and wait until issued.
2. Deploy [fly.edge-proxy.toml](fly.edge-proxy.toml) with `INGRESS_EDGE_MODE=proxy`, then unset `INGRESS_TLS_PORT` and `INGRESS_PROXY_PROTOCOL`.
3. Stop CI redeploying the TLS shape on the next push.
