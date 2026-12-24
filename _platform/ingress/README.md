# ingress

The edge every sandbox hostname points at: it terminates TLS and carries browser traffic down the tunnels sandboxes dial.

It routes each request by its Host. Hosted sandboxes dial the same tunnel as any other. It has no database: tunnels are held in memory, so a restart drops them all and each sandbox redials.

## Rules

- Never publish `INGRESS_INTERNAL_PORT` (8081). Listening only on the private address is the peer protocol's one lock.
- A sandbox image may get a tag people pull only after the live edge lists the tunnel door its netd dials ([require-edge-door.sh](../../_tools/scripts/image/require-edge-door.sh)).
- A sandbox can also answer at its owner's domain, whose certificate the api hands over. Never route a name the api did not list: the DNS proof of whose domain it is happens there.
- `/tunnel/v1` is for old sandboxes. Some never ping, so the edge must ping them.
- Setting up a new deployment: the api issues one wildcard certificate over DNS-01, so no other DNS-01 delegation may hold that name.

## Key files

- [src/edge.rs](src/edge.rs): the tunnel door, grant check and Host routing.
- [src/own_domains.rs](src/own_domains.rs): the domains sandbox owners added.
- [src/session.rs](src/session.rs): one held tunnel.
- [src/cluster.rs](src/cluster.rs): which machine holds which tunnel.
- [src/wakes.rs](src/wakes.rs): a request waking a sleeping sandbox.
- [src/config.rs](src/config.rs): every setting and its variable.

## Commands

```sh
cargo test
pnpm --filter @intentic/ingress docker:release
```

## Deploying

CI runs [deploy-ingress.sh](../../_tools/scripts/platform/deploy-ingress.sh) on push to main; it needs `FLY_API_TOKEN`. An unchanged build is not rolled, since a roll drops every tunnel (`INGRESS_FORCE_ROLL=1` rolls anyway). Secrets and region counts are set by hand with `fly`: `INGRESS_PUBLIC_KEY`, `PLATFORM_URL`, `INGRESS_PLATFORM_TOKEN`, `INGRESS_TLS_PORT=8443`, `INGRESS_PROXY_PROTOCOL=true`.

## QUIC on Fly

Off: Fly's UDP return path dropped most replies, which stalled requests. To turn it on you need a dedicated IPv4, `INGRESS_QUIC_PORT=443` (Fly cannot remap UDP ports), `INGRESS_QUIC_HOST=fly-global-services`, `INGRESS_ALT_SVC`, a UDP service in [fly.toml](fly.toml), then a forced roll with `INGRESS_EXPECT_QUIC=1`.

## The certificate kept on disk

So a restart works while the api is down. On Fly each machine needs its own 1 GB `ingress_state` volume, created before the machine:

```sh
fly volumes create ingress_state --size 1 --region <region> -a intentic-ingress
```

## Rolling back

1. Restore Fly's own certificate (`flyctl certs add '*.sbx.intentic.dev'` plus its `_acme-challenge` CNAME) and wait until issued.
2. Deploy [fly.edge-proxy.toml](fly.edge-proxy.toml) with `INGRESS_EDGE_MODE=proxy`, then unset `INGRESS_TLS_PORT` and `INGRESS_PROXY_PROTOCOL`.
3. Stop CI redeploying the TLS shape on the next push.
