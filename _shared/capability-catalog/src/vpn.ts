// The VPN tile: one tunnel into a private network, its fields one arm per protocol (the contract's VpnConfigSchema).
// Its own module since the Tailscale arm grew it past what the catalog file holds.
import type { CapabilityCatalogEntry } from "./index.js";

export const VPN_ENTRY: CapabilityCatalogEntry = {
    id: "vpn",
    name: "VPN",
    kind: "vpn",
    category: "servers",
    icon: "shield",
    description: "WireGuard, FortiGate, IPsec or Tailscale.",
    fields: [
        // The discriminator: every field below gates on it, so one tile serves four protocols as one config union.
        {
            key: "provider",
            label: "Type",
            default: "wireguard",
            options: [
                { value: "wireguard", label: "WireGuard" },
                { value: "fortinet", label: "FortiGate SSL-VPN" },
                { value: "ipsec", label: "IPsec" },
                { value: "tailscale", label: "Tailscale" },
            ],
        },
        {
            key: "config",
            label: "WireGuard config",
            secret: true,
            multiline: true,
            placeholder: "[Interface]\nPrivateKey = …\n\n[Peer]\n…",
            hint: "A PresharedKey line under [Peer] adds protection against future quantum computers; wg-quick applies it as written.",
            when: "provider == 'wireguard'",
        },

        // FortiGate SSL-VPN, the <sslvpn> connections in a FortiClient export. Import fills these in.
        { key: "server", label: "Gateway", placeholder: "vpn.example.com", when: "provider == 'fortinet'" },
        { key: "port", label: "Port", default: "443", when: "provider == 'fortinet'" },
        { key: "username", label: "Username", when: "provider == 'fortinet'" },
        { key: "password", label: "Password", secret: true, when: "provider == 'fortinet'" },
        {
            key: "realm",
            label: "Realm / user group",
            optional: true,
            advanced: true,
            placeholder: "only if your gateway uses one",
            when: "provider == 'fortinet'",
        },
        {
            key: "trustedCert",
            label: "Trusted certificate",
            optional: true,
            advanced: true,
            placeholder: "sha256:… (only for a self-signed gateway)",
            when: "provider == 'fortinet'",
        },

        // IPsec, the <ipsecvpn> connections in a FortiClient export.
        { key: "server", label: "Gateway", placeholder: "vpn.example.com", when: "provider == 'ipsec'" },
        { key: "presharedKey", label: "Pre-shared key", secret: true, when: "provider == 'ipsec'" },
        {
            key: "localId",
            label: "Local ID",
            optional: true,
            placeholder: "the group name your gateway expects",
            when: "provider == 'ipsec'",
        },
        { key: "username", label: "XAuth username", optional: true, when: "provider == 'ipsec'" },
        { key: "password", label: "XAuth password", secret: true, optional: true, when: "provider == 'ipsec'" },
        // Phase-1/phase-2 knobs, folded: defaults match a stock FortiGate, and import sets them all anyway.
        {
            key: "ikeVersion",
            label: "IKE version",
            default: "1",
            advanced: true,
            options: [
                { value: "1", label: "IKEv1" },
                { value: "2", label: "IKEv2" },
            ],
            when: "provider == 'ipsec'",
        },
        {
            key: "pfs",
            label: "Perfect Forward Secrecy",
            default: "on",
            advanced: true,
            options: [
                { value: "on", label: "On" },
                { value: "off", label: "Off" },
            ],
            when: "provider == 'ipsec'",
        },
        {
            key: "dhGroup",
            label: "DH group",
            default: "14",
            advanced: true,
            options: [
                { value: "14", label: "14 (2048)" },
                { value: "5", label: "5 (1536)" },
                { value: "2", label: "2 (1024)" },
                { value: "15", label: "15 (3072)" },
                { value: "16", label: "16 (4096)" },
                { value: "19", label: "19 (ECP256)" },
                { value: "20", label: "20 (ECP384)" },
            ],
            when: "provider == 'ipsec'",
        },
        {
            key: "aggressive",
            label: "Aggressive mode",
            default: "on",
            advanced: true,
            options: [
                { value: "on", label: "On" },
                { value: "off", label: "Off" },
            ],
            when: "provider == 'ipsec'",
        },
        // That one ipsec setting whose wrong value has no symptom: a gateway that won't route 0.0.0.0/0 just goes
        // quiet.
        {
            key: "routedNetworks",
            label: "Routed networks",
            default: "0.0.0.0/0",
            placeholder: "10.0.0.0/8,192.168.0.0/16",
            hint: "0.0.0.0/0 sends everything through the gateway, this sandbox's own internet included.",
            when: "provider == 'ipsec'",
        },
        // No symptom until a large transfer: small requests fit one packet, a git push hangs.
        {
            key: "mtu",
            label: "Tunnel MTU",
            optional: true,
            advanced: true,
            placeholder: "1300",
            hint: "Set it when small requests work but pushes and uploads hang: the largest packet the tunnel carries.",
            when: "provider == 'ipsec'",
        },

        // Tailscale: nothing is required, since Connect on its row signs it in by link.
        {
            key: "authKey",
            label: "Auth key",
            secret: true,
            optional: true,
            placeholder: "tskey-auth-…",
            hint: "Leave it empty to sign in with a link: Connect on its row shows one. A key suits a sandbox nobody is watching; it is used once, at the first sign-in.",
            when: "provider == 'tailscale'",
        },
        {
            key: "hostname",
            label: "Machine name",
            optional: true,
            placeholder: "intentic-<connection name>",
            hint: "This sandbox's name on the tailnet, and its MagicDNS name.",
            when: "provider == 'tailscale'",
        },
        {
            key: "allowIncoming",
            label: "Allow incoming connections",
            default: "off",
            options: [
                { value: "off", label: "Off" },
                { value: "on", label: "On" },
            ],
            hint: "Off keeps other tailnet machines from connecting in, so a dev server here is not open to the whole tailnet.",
            when: "provider == 'tailscale'",
        },
        {
            key: "acceptRoutes",
            label: "Use advertised subnets",
            default: "off",
            advanced: true,
            options: [
                { value: "off", label: "Off" },
                { value: "on", label: "On" },
            ],
            hint: "Reach the networks a subnet router advertises, like an office LAN.",
            when: "provider == 'tailscale'",
        },
        {
            key: "acceptDns",
            label: "Use tailnet DNS",
            default: "on",
            advanced: true,
            options: [
                { value: "on", label: "On" },
                { value: "off", label: "Off" },
            ],
            hint: "MagicDNS names and the tailnet's DNS settings, for the whole sandbox while connected.",
            when: "provider == 'tailscale'",
        },
        {
            key: "exitNode",
            label: "Exit node",
            optional: true,
            advanced: true,
            placeholder: "machine name or 100.x.y.z",
            hint: "Send this sandbox's internet traffic out through that tailnet machine.",
            when: "provider == 'tailscale'",
        },
        {
            key: "tags",
            label: "Tags",
            optional: true,
            advanced: true,
            placeholder: "tag:intentic-sandbox",
            hint: "ACL tags to advertise. Whoever signs in, or the auth key, has to own them.",
            when: "provider == 'tailscale'",
        },
        {
            key: "loginServer",
            label: "Login server",
            optional: true,
            advanced: true,
            placeholder: "https://headscale.example.com",
            hint: "Only for Headscale or another self-hosted coordination server.",
            when: "provider == 'tailscale'",
        },

        // The only persisted connection intent; connecting itself is a live action on this tile.
        {
            key: "autoConnect",
            label: "Connect automatically",
            default: "on",
            options: [
                { value: "on", label: "On" },
                { value: "off", label: "Off" },
            ],
        },
    ],
    hint: "Connect and disconnect right here, on the connection you added (the agent can too).",
    guide: {
        steps: [
            "Have a FortiClient file? `Import from FortiClient` fills this in.",
            "WireGuard: paste the full `.conf` (`[Interface]` + `[Peer]`).",
            "FortiGate: the gateway host and port FortiClient dials.",
            "IPsec: pre-shared key, plus XAuth if the gateway asks.",
            "Tailscale: nothing to fill in. Press `Connect` on its row below and open the sign-in link.",
            "2FA gateway? Press `Connect` on its row below and enter the code there.",
        ],
    },
};
