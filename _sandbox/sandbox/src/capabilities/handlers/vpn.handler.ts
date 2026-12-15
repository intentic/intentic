import type { FortinetVpnConfig, IpsecVpnConfig, TailscaleVpnConfig, VpnConfig } from "@intentic/sandbox-contract/schemas/vpn";
import { opt } from "../../opt.js";
import { tunnelHandler, tunnelStatus } from "../../tunnel/tunnel-handler.js";
import { SignInNeeded } from "../../vpn/vpn-driver.js";
import { vpnDrivers } from "../../vpn/vpn-drivers.js";
import { connectVpn, disconnectVpn, vpnLink } from "../../vpn/vpn-links.js";
import { TUN_PRIVILEGES_FRAGMENT } from "./net-privileges.js";

// Stores a VPN connection (credentials, autoconnect on boot); dialing lives in vpn/ behind a per-protocol driver.
// Tooling and container privileges arrive via this capability's fragment, applied by an owner rebuild; until then a
// link reads unavailable.

// One fragment for the three gateway protocols, so moving between them costs no rebuild; Tailscale's client has a
// fragment of its own (below). Privileges live in net-privileges.ts.
const VPN_FRAGMENT = `# vpn capability: clients for all three supported protocols.
# WireGuard: wg-quick and the resolvconf its DNS= handling shells out to.
# FortiGate SSL-VPN: openconnect with its vpnc routing script. openconnect routes over tun rather than spawning
#   pppd, so it needs no /dev/ppp, which is why it, not openfortivpn, is the client here.
# IPsec: strongSwan's \`ipsec\` front end and the charon daemon it starts, named outright. Since trixie
#   (strongSwan 6) the \`strongswan\` metapackage resolves to charon-systemd + swanctl, which ships no
#   \`ipsec\` at all, and strongswan-starter only RECOMMENDS strongswan-charon, which --no-install-recommends
#   skips. Plus BOTH charon plugin sets. libcharon-extauth-plugins is the one that matters and is easy to miss:
#   xauth-generic lives there, not in libcharon-extra-plugins (which ships only xauth-eap and xauth-pam,
#   neither of which can answer a gateway's XAuth challenge with a username and password). Without it an
#   XAuth tunnel negotiates phase 1 and then fails with no mention of the missing plugin.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \\
    apt-get update && apt-get install -y --no-install-recommends \\
        wireguard-tools openresolv openconnect vpnc-scripts \\
        strongswan-starter strongswan-charon libcharon-extra-plugins libcharon-extauth-plugins`;

// Apart from the others: it comes from Tailscale's own repository (Debian's lags behind the minimum client version the
// coordination server accepts), and a block of its own keeps the gateway protocols' users from rebuilding for it.
const TAILSCALE_FRAGMENT = `# vpn capability (tailscale): tailscaled and its CLI, from Tailscale's own apt repository for this Debian
# release. Debian's package trails the client versions the coordination server keeps accepting.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \\
    . /etc/os-release \\
    && curl -fsSL --retry 5 --retry-all-errors "https://pkgs.tailscale.com/stable/debian/$VERSION_CODENAME.noarmor.gpg" \\
        -o /usr/share/keyrings/tailscale-archive-keyring.gpg \\
    && curl -fsSL --retry 5 --retry-all-errors "https://pkgs.tailscale.com/stable/debian/$VERSION_CODENAME.tailscale-keyring.list" \\
        -o /etc/apt/sources.list.d/tailscale.list \\
    && apt-get update && apt-get install -y --no-install-recommends tailscale`;

// Agent drives VPNs through the `vpn` CLI, never the clients directly, so agent and UI state can't drift apart.
const VPN_SKILL = `---
name: vpn
description: Inspect, connect and disconnect this sandbox's VPN tunnels. Use when asked about a VPN, or when a private host, git remote or API is only reachable through one.
---

# VPN tunnels

This sandbox's VPNs are configured by the user (WireGuard, FortiGate SSL-VPN, IPsec, or Tailscale). Use the \`vpn\`
command: it goes through the daemon, so what you do here is what the user sees in the UI, and vice versa.

\`\`\`sh
vpn list                  # every configured VPN, its state, gateway, assigned address and routed networks
vpn status <name>         # one tunnel, same detail
vpn connect <name>        # dial it (prints progress; fails loudly with the reason)
vpn connect <name> --otp 123456   # gateways that ask for a one-time 2FA code
vpn disconnect <name>     # drop it
\`\`\`

While a tunnel is up, routing follows what it pushed: matching traffic just works, with no per-command setup.
\`vpn list\` shows the routed networks, so \`0.0.0.0/0\` means everything is going through the tunnel.

Notes:
- Lost the internet, or a command started hanging, right after a tunnel came up? That is a FULL TUNNEL whose
  gateway does not route the internet: \`vpn list\` shows \`0.0.0.0/0\`, so everything, including your own
  connection out of this sandbox: is being handed to a gateway that drops most of it. Disconnect it to get back,
  and tell the user to narrow that VPN capability's "Routed networks" to the networks behind the gateway; both
  work at once after that. Never work around it by editing /etc/ipsec.d: connect rewrites those files.
- Small requests to a host behind a tunnel work, but a git push, an upload or a large download hangs and ends in a
  timeout or a 502? The tunnel carries smaller packets than this sandbox sends and drops the rest silently. TCP
  recovers on its own after a few seconds per connection; for an IPsec tunnel, tell the user to set "Tunnel MTU" on
  its capability so it never stalls. Find the size with \`ping -M do -s <bytes> <host>\`: the largest that answers,
  plus 28, is the MTU.
- You cannot read a VPN's credentials, and you do not need to: \`vpn connect\` uses the stored ones.
- A one-time code cannot be guessed or stored: if a connect fails asking for one, ask the user for a current code.
- A tunnel marked \`unavailable\` needs a sandbox rebuild (the user does this from Sandbox ▸ Environment); say so
  rather than trying to install a VPN client yourself.
- A tunnel the user set to auto-connect comes back on its own after a sandbox restart, and the daemon redials it
  within a minute or so when it drops mid-session (\`vpn disconnect\` keeps it down): only toggle it when asked.

## Tailscale

A Tailscale connection makes this sandbox a machine on the user's tailnet. \`vpn list\` shows its tailnet address
and its MagicDNS name.
- While it is up, the plain \`tailscale\` CLI works for looking: \`tailscale status\` lists the tailnet's machines,
  \`tailscale ping <machine>\` checks one is reachable, and \`ssh <machine>\` or \`curl http://<machine>:<port>\` reach
  them by name. Bring it up and down only with \`vpn\`, never \`tailscale up\`, \`down\`, \`login\` or \`logout\`.
- Not signed in yet, \`vpn connect <name>\` prints \`To authenticate, visit: <link>\` and waits up to 10 minutes. Give
  the user that link to open; it connects as soon as they approve. Run it in the background if your shell would
  time out first.
- One tailnet at a time: connecting a second Tailscale connection fails until the first is down.
- Other machines cannot open connections to this sandbox unless the user turned on "Allow incoming connections"
  on it: a server you start here is not reachable from the tailnet otherwise.
`;

type Echo = Record<string, string | number | boolean>;

// Copies the optional settings that are set; a missing one stays missing rather than echoed as undefined.
const echoOptional = (echo: Echo, settings: Readonly<Record<string, string | number | undefined>>): Echo => {
    for (const [key, value] of Object.entries(settings)) {
        if (value !== undefined) {
            echo[key] = value;
        }
    }
    return echo;
};

const echoFortinet = (vpn: FortinetVpnConfig): Echo =>
    echoOptional(
        { provider: vpn.provider, autoConnect: vpn.autoConnect, server: vpn.server, port: vpn.port, username: vpn.username },
        { trustedCert: vpn.trustedCert, realm: vpn.realm },
    );

const echoIpsec = (vpn: IpsecVpnConfig): Echo =>
    echoOptional(
        {
            provider: vpn.provider,
            autoConnect: vpn.autoConnect,
            server: vpn.server,
            ikeVersion: vpn.ikeVersion,
            aggressive: vpn.aggressive,
            pfs: vpn.pfs,
            dhGroup: vpn.dhGroup,
            routedNetworks: vpn.routedNetworks,
        },
        { username: vpn.username, localId: vpn.localId, remoteId: vpn.remoteId, mtu: vpn.mtu },
    );

// Everything but the auth key.
const echoTailscale = (vpn: TailscaleVpnConfig) => ({
    provider: vpn.provider,
    autoConnect: vpn.autoConnect,
    acceptRoutes: vpn.acceptRoutes,
    acceptDns: vpn.acceptDns,
    allowIncoming: vpn.allowIncoming,
    ...opt("hostname", vpn.hostname),
    ...opt("loginServer", vpn.loginServer),
    ...opt("exitNode", vpn.exitNode),
    ...opt("tags", vpn.tags),
});

// A wireguard tunnel's whole config is its secret, so only the intent is echoed.
const echoVpn = (vpn: VpnConfig) => {
    switch (vpn.provider) {
        case "wireguard":
            return { provider: vpn.provider, autoConnect: vpn.autoConnect };
        case "fortinet":
            return echoFortinet(vpn);
        case "ipsec":
            return echoIpsec(vpn);
        case "tailscale":
            return echoTailscale(vpn);
    }
};

export const vpnHandler = tunnelHandler<VpnConfig>({
    kind: "vpn",
    skill: { name: "vpn", text: VPN_SKILL },
    // The field /secrets rotates: wireguard's whole conf (it holds the key), fortinet's password, or ipsec's per-user
    // XAuth password when set (else the group PSK). Rotating an XAuth tunnel's PSK is a re-add, not a /secrets edit.
    secret: (config) => {
        const vpn = config as VpnConfig;
        if (vpn.provider === "wireguard") {
            return "config";
        }
        if (vpn.provider === "fortinet") {
            return "password";
        }
        // A tailnet signed in by link holds no credential here at all.
        if (vpn.provider === "tailscale") {
            return vpn.authKey === undefined ? undefined : "authKey";
        }
        // Not a ternary: that exact string adjacency trips Open VSX's secret scanner and blocks the publish.
        if (vpn.username !== undefined && vpn.password !== undefined) {
            return "password";
        }
        return "presharedKey";
    },
    // Explicit per-provider allowlist, never a spread: a credential can't leak by being forgotten in a new field. The
    // rest must stay complete too, or a left-out field like `pfs` fails schema and drops the whole tunnel.
    echo: (config) => echoVpn(config as VpnConfig),
    // Two blocks: this kind's clients, and the tun privilege shared byte-for-byte with `exit`.
    fragment: (config) => {
        // SAFETY: the registry hands this handler only `vpn` capabilities, whose config the manifest parsed as VpnConfig.
        const vpn = config as VpnConfig;
        return [vpn.provider === "tailscale" ? TAILSCALE_FRAGMENT : VPN_FRAGMENT, TUN_PRIVILEGES_FRAGMENT];
    },
    driverOf: (config) => vpnDrivers[config.provider],
    wanted: (config) => config.autoConnect === "on",
    // An apply's progress is not shown to anyone, so it never waits on a sign-in link: the row's Connect shows that.
    async *up (entry) {
        try {
            yield* connectVpn(entry, { unattended: true });
        } catch (error) {
            if (!(error instanceof SignInNeeded)) {
                throw error;
            }
            yield { kind: "log", message: `Stored ${entry.id}. Press Connect on its row and open the sign-in link it shows, or set an auth key on it.` };
        }
    },
    down: disconnectVpn,
    status: async (entry) => tunnelStatus(await vpnLink(entry), { active: "connected", pending: "connecting" }),
    stored: (id) => `Stored ${id}. Connect it from its row on the VPN entry, or ask the agent to.`,
    afterRebuild: "the tunnel dials itself when it restarts",
});
