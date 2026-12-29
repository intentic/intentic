// Platform UI/product catalogs: add-form descriptors and tile data the web renders. Not wire contract; the contract
// holds only schemas, daemon enums are imported here.
import { type CapabilityContribution, type CapabilityField, contributionDiscriminator } from "@intentic/extension-manifest";
import type { CapabilityKind } from "@intentic/sandbox-contract/schemas/capabilities";
import { type ExitPoint, TOR_EXIT_COUNTRIES, VPNGATE_EXIT_COUNTRIES } from "@intentic/sandbox-contract/schemas/exit";
import { EXTENSION_ENTRY, PLUGIN_ENTRY } from "./git-tiles.js";
import { LOCAL_MODEL_ENTRY } from "./local-model.js";
import { HOST_SCOPE_FIELDS, PHONE_SCOPE_FIELDS, WEBEXT_SCOPE_FIELDS } from "./scope-fields.js";
import { SSH_ENTRY } from "./ssh.js";
import { VPN_ENTRY } from "./vpn.js";

// One country in the geo-exit picker; the capacity share rides in the label so a thin exit doesn't look identical to a
// healthy one in the list.
const countryOption = (point: ExitPoint): { value: string; label: string } => ({
    value: point.country,
    label: `${point.countryName}${point.share === undefined ? "" : ` — ${point.share >= 0.01 ? Math.round(point.share * 100) : "<1"}% of capacity`}`,
});

// POST /capabilities body: id, kind, and kind-specific config built from the form; the daemon validates the
// discriminated shape. Values are strings; empty optional fields are omitted.
export interface AddCapabilityInput {
    readonly id: string;
    readonly kind: CapabilityKind;
    readonly config: Record<string, string>;
}

// CapabilityField (from @intentic/extension-api) is shared by static tiles and extension manifests.
// secret: withholds the value from every echo.
// value: pins a field the user never sees (a discriminator).
// when: gates a field on the answers already given.
// multiline: keeps the newlines a pasted PEM needs.

// Display grouping in the "+" grid, by what a tile is for, not its technical `kind`. `platform` tiles add to the
// sandbox itself; the rest connect existing tools.
export type CapabilityCategory =
    "platform" | "code" | "observability" | "data" | "communication" | "business" | "devices" | "servers" | "deploy" | "extend";

// The grid's sections, in render order, with their headers. Tiles are grouped by `category` under these.
export const CAPABILITY_CATEGORIES: readonly { readonly id: CapabilityCategory; readonly label: string; readonly hint: string }[] = [
    { id: "platform", label: "Platform", hint: "Services that run inside the sandbox itself." },
    { id: "code", label: "Code & issues", hint: "Repos, issues and pipelines as agent tools." },
    { id: "observability", label: "Observability", hint: "Query errors, traces, logs and metrics." },
    { id: "data", label: "Data", hint: "Let the agent query your SQL databases." },
    { id: "communication", label: "Communication", hint: "Let the agent read and send messages." },
    { id: "business", label: "Business & docs", hint: "Connect payments and knowledge bases." },
    // Distinct from Servers: a device is a place of the owner's own the agent acts in, which holds the agent to its own
    // limits (a computer or a phone dialling in); a server is a machine the sandbox signs in to, with nothing on it
    // enforcing anything for the owner.
    { id: "devices", label: "Your devices", hint: "Let the agent work on your own devices: run commands, handle files, see the screen." },
    { id: "servers", label: "Servers", hint: "Give the agent remote machines over SSH, private networks over VPN, and the disks on them." },
    { id: "deploy", label: "Deploy & infra", hint: "Drive your container deployments, stacks, services and releases." },
    // An intentic extension and a Claude plugin were tiles here until 2026-12-19: they are extensions, added from the
    // sandbox's Extensions (their entries, git-tiles.ts, keep this category for the agents' list and an older address).
    { id: "extend", label: "Custom", hint: "Any MCP server, model endpoint or local model of your own." },
];

// How to get a tile's credential, shown as an always-open panel (scopes, steps, a token link); hosted uses `url`,
// self-hostable builds the link from `urlFromField` + `path`. Backtick a literal in `scopes`/`steps` for a chip.
export interface CapabilityGuide {
    readonly url?: string | undefined;
    readonly urlFromField?: string | undefined;
    readonly path?: string | undefined;
    // Overrides the default "Create a token" link label.
    readonly linkLabel?: string | undefined;
    // The subtle "Scopes: …" line under the link, the permissions the token needs.
    readonly scopes?: string | undefined;
    // Ordered how-to-get-it steps, revealed in an InfoHint disclosure.
    readonly steps?: readonly string[] | undefined;
}

// A step a connected card still offers on the service's own site (invite the bot to a server): `url` is templated over
// the card's non-secret fields, and the row offers the link only once every field it names holds a value.
export interface CapabilityLink {
    readonly label: string;
    readonly url: string;
}

// This package is a kind's whole story: tiles declare the form, effects.ts declares the consequence.
export * from "./connection-refs.js";
export * from "./effects.js";
export * from "./gpu.js";
export { localModelGb, type LocalModelMemory, localModelMemory } from "./local-model.js";

// The grid the rail's "+" renders; a tile is a capability type; the user names each instance, so a provider can have N.
export interface CapabilityCatalogEntry {
    readonly id: string;
    readonly name: string;
    readonly kind: CapabilityKind;
    readonly category: CapabilityCategory;
    // A simple-icons slug; a "/<hex>" suffix forces a color for icons invisible on the dark canvas.
    readonly logo?: string | undefined;
    // An @intentic/ui IconName shown when no simple-icons `logo` fits; undefined falls to the generic per-kind icon.
    readonly icon?: string | undefined;
    // One line, 60 characters or fewer; the grid clamps to two lines and a longer story belongs in `hint`.
    readonly description: string;
    readonly fields: readonly CapabilityField[];
    // Paragraph under the add-form, also searched, so a tile stays findable by words `description` had no room for.
    readonly hint?: string | undefined;
    readonly guide?: CapabilityGuide | undefined;
    // Links each connected card of this tile offers on its row.
    readonly links?: readonly CapabilityLink[] | undefined;
    // True when there's nothing to name or duplicate (e.g. Docker Engine); opens pre-filled from the live instance.
    readonly singleton?: boolean | undefined;
    // While a field's `signIn` button stands in for its box, as the card's device-code sign-in declares it (a `when`
    // over the answers); undefined is always. The rest of that declaration is the sandbox's to read.
    readonly signInWhen?: string | undefined;
}

export const CAPABILITY_CATALOG: readonly CapabilityCatalogEntry[] = [
    {
        id: "docker",
        name: "Docker",
        kind: "docker",
        category: "platform",
        logo: "docker",
        description: "Run containers, its own Engine + Compose.",
        singleton: true,
        // These fields are choices about the engine, not its config; the `rebuild` chip marks which ones need a rebuild
        // vs a dockerd restart. `--privileged` isn't a field: dockerd requires it, so it's disclosed by the effects
        // panel instead.
        fields: [
            {
                key: "gpu",
                label: "GPU access",
                boolean: true,
                default: "off",
                rebuild: true,
                hint: "Local or self-hosted only. Needs an NVIDIA GPU and nvidia-container-toolkit or CDI on the host; checked before saving.",
            },
            {
                key: "registryMirror",
                label: "Registry mirror",
                optional: true,
                advanced: true,
                placeholder: "https://registry.example.internal",
                hint: "A pull-through cache for Docker Hub.",
            },
            {
                key: "insecureRegistries",
                label: "Insecure registries",
                optional: true,
                advanced: true,
                placeholder: "registry.lan:5000",
                hint: "Plain-http or self-signed registries, comma-separated.",
            },
            {
                key: "addressPool",
                label: "Container address pool",
                optional: true,
                advanced: true,
                placeholder: "10.201.0.0/16",
                hint: "Change it when 172.17.0.0/16 collides with your VPN or LAN.",
            },
        ],
        hint: "One-time rebuild: the sandbox gets its own isolated Docker Engine.",
    },
    SSH_ENTRY,
    VPN_ENTRY,
    {
        id: "netdisk",
        name: "Network disk",
        kind: "netdisk",
        category: "servers",
        icon: "network-drive",
        description: "A share on a NAS or file server, mounted read-only or read-write.",
        fields: [
            // The discriminator: SMB today; NFS would be a second arm here and on the contract.
            { key: "provider", label: "Protocol", default: "smb", options: [{ value: "smb", label: "SMB / CIFS (Windows share, NAS)" }] },
            { key: "server", label: "Server", placeholder: "nas.local or 192.168.1.20", when: "provider == 'smb'" },
            {
                key: "share",
                label: "Share",
                placeholder: "projects",
                hint: "The name after the server in \\\\server\\share.",
                when: "provider == 'smb'",
            },
            {
                key: "path",
                label: "Folder inside the share",
                optional: true,
                placeholder: "leave empty for the whole share",
                when: "provider == 'smb'",
            },
            {
                key: "username",
                label: "Username",
                hint: "For a read-only disk, use an account the server itself limits to reading: that is the fence the agent cannot move.",
                when: "provider == 'smb'",
            },
            { key: "password", label: "Password", secret: true, optional: true, placeholder: "empty for a guest share", when: "provider == 'smb'" },
            {
                key: "domain",
                label: "Domain / workgroup",
                optional: true,
                advanced: true,
                placeholder: "only if the server asks",
                when: "provider == 'smb'",
            },
            // The decision this tile exists for: read-only is the default, and it is the mount flag AND the advice above.
            {
                key: "access",
                label: "Access",
                default: "read",
                options: [
                    { value: "read", label: "Read-only" },
                    { value: "readwrite", label: "Read and write" },
                ],
            },
            {
                key: "version",
                label: "SMB version",
                default: "auto",
                advanced: true,
                options: [
                    { value: "auto", label: "Auto (3.1.1 → 2.1)" },
                    { value: "3.1.1", label: "3.1.1" },
                    { value: "3.0", label: "3.0" },
                    { value: "2.1", label: "2.1" },
                    { value: "1.0", label: "1.0 (old NAS firmware)" },
                ],
                when: "provider == 'smb'",
            },
            // (2026-11-10) A share the owner's PC opens (its LAN, its own VPN client, a name only its DNS knows) that the
            // sandbox cannot reach from behind Docker's NAT: that computer's agent dials the server for it.
            {
                key: "via",
                label: "Reach it through",
                optional: true,
                placeholder: "The sandbox's own network",
                connection: { kind: "device" },
                hint: "A connected computer that opens this share itself, such as the PC you map it on: its LAN, its VPN and its names then apply. It must be online, with Run commands or Run programs on.",
                when: "provider == 'smb'",
            },
            {
                key: "autoMount",
                label: "Mount on start",
                default: "on",
                boolean: true,
                hint: "Mounted after the sandbox's VPNs reconnect, or once the computer it is reached through is back, so a disk behind a tunnel comes back too.",
            },
        ],
        hint: "Mounts at /mnt/netdisk/<name>. Mount and unmount right here, on the disk you added (the agent can too). Your PC opens it but the sandbox can't? Reach it through that PC.",
        guide: {
            steps: [
                "Server and share are the two parts of `\\\\server\\share`.",
                "Read-only: mounted `ro`, and give it a read-only account on the server too.",
                "Behind a VPN: add the VPN tile first; the disk mounts after the tunnel on every restart.",
                "Mount it on its row below; the agent finds the files under `/mnt/netdisk/<name>`.",
                "Already open on your PC (its VPN, a mapped drive)? Pick that computer in `Reach it through`.",
            ],
        },
    },
    {
        id: "exit",
        name: "Geo exit",
        kind: "exit",
        category: "servers",
        icon: "geo-exit",
        description: "Browse and fetch as if from another country.",
        fields: [
            // Discriminator ordered by reader cost: tor first, nothing needed; paste-your-own last, the only one that
            // asks.
            {
                key: "provider",
                label: "Provider",
                default: "tor",
                hint: "Tor needs no account; paste WireGuard for a provider you already have.",
                options: [
                    { value: "tor", label: "Tor (free, ~28 countries)" },
                    { value: "vpngate", label: "VPN Gate (free, Japan/Korea)" },
                    { value: "wireguard", label: "Paste WireGuard configs" },
                ],
            },
            // Sort provider choices by supplied headroom without requesting the provider itself.
            {
                key: "country",
                label: "Come out in",
                optional: true,
                default: "",
                hint: "Switchable any time afterwards, no re-adding.",
                when: "provider == 'tor'",
                options: [{ value: "", label: "Anywhere (fastest)" }, ...TOR_EXIT_COUNTRIES.map(countryOption)],
            },
            {
                key: "country",
                label: "Come out in",
                optional: true,
                default: "",
                hint: "For anywhere outside Japan/Korea, use Tor instead.",
                when: "provider == 'vpngate'",
                options: [{ value: "", label: "Anywhere (fastest)" }, ...VPNGATE_EXIT_COUNTRIES.map(countryOption)],
            },
            {
                key: "config",
                label: "WireGuard configs",
                secret: true,
                multiline: true,
                placeholder:
                    "[Interface]\nPrivateKey = …\nAddress = 10.2.0.2/32\n\n[Peer]\n# DE-FREE#1\nPublicKey = …\nEndpoint = …:51820\n\n[Interface]\n… paste the next country's file straight after …",
                hint: "One file per country, back to back. `# country: DE` places one the reader can't. A PresharedKey line under [Peer] adds protection against future quantum computers.",
                when: "provider == 'wireguard'",
            },
            {
                key: "country",
                label: "Start in",
                optional: true,
                placeholder: "DE",
                hint: "Empty means the first file above.",
                when: "provider == 'wireguard'",
            },
            // Keep exit effects disabled by default until a consumer needs them.
            {
                key: "autoStart",
                label: "Start automatically",
                default: "off",
                advanced: true,
                hint: "Off: it comes up when something asks for it.",
                options: [
                    { value: "off", label: "Off" },
                    { value: "on", label: "On" },
                ],
            },
        ],
        hint: "Nothing routes through an exit unless you point it there: the sandbox's own connection never changes.",
        guide: {
            steps: [
                "Tor and VPN Gate: nothing to fill in. Pick a country, add.",
                "Proton VPN free: `account.protonvpn.com` → `Downloads` → `WireGuard configuration`, one config per country.",
                "Mullvad: `mullvad.net/account` → `WireGuard configuration`.",
                "Paste several files in the one box: they become one pool.",
                "Switch later from this tile or `geo use <name> DE`.",
                "These are datacenter addresses: sites that check will see a proxy.",
            ],
        },
    },
    {
        id: "custom",
        name: "Custom MCP server",
        kind: "mcp",
        category: "extend",
        icon: "mcp",
        description: "Any remote MCP server: sign in, or paste a token.",
        // `token` turns into a Sign in button when the URL names an OAuth sign-in (McpSignInField.vue); the sandbox then
        // holds the tokens and renews them.
        fields: [
            { key: "url", label: "MCP URL", placeholder: "https://example.com/mcp" },
            { key: "token", label: "Token", secret: true, optional: true },
        ],
        guide: {
            steps: [
                "Paste the server's URL (Streamable HTTP).",
                "Asks for a sign-in? Press Sign in and approve in your browser.",
                "Otherwise, if it needs a token, paste one from its settings.",
                "The agent connects next turn.",
            ],
        },
    },
    PLUGIN_ENTRY,
    EXTENSION_ENTRY,
    // One email identity the sandbox acts as online, set up once instead of per platform. The user signs its email
    // provider in once, live; accounts opened through it share that browser. The open-accounts switch is the real
    // consent.
    // The wallet: what lets the agent spend money online. One per sandbox; every field is a limit, not a credential,
    // since the signing key stays with the custody provider. Ceilings start small; which payments go through unasked is
    // the owner's guardrail for payments, not this card's.
    {
        id: "wallet",
        name: "Wallet",
        kind: "wallet",
        category: "business",
        icon: "wallet",
        description: "Let the agent pay per-call APIs in USDC.",
        singleton: true,
        fields: [
            {
                key: "network",
                label: "Network",
                default: "eip155:8453",
                options: [
                    { value: "eip155:8453", label: "Base, real USDC" },
                    { value: "eip155:84532", label: "Base Sepolia, test money" },
                    { value: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", label: "Solana, real USDC" },
                    { value: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", label: "Solana Devnet, test money" },
                ],
                hint: "Start on test money: the whole flow works with faucet USDC.",
            },
            {
                key: "perPaymentMaxUsd",
                label: "Most per payment (USD)",
                default: "1.00",
                hint: "A hard ceiling: anything dearer is refused outright.",
            },
            {
                key: "dailyCapUsd",
                label: "Most per day (USD)",
                default: "5.00",
                hint: "Resets at midnight UTC.",
            },
            // (2026-12-21) The platform's own checks, pushed with the caps (the editor's walletPolicy.ts): above this, or
            // to a host off the list below, the signer waits for the owner's approval made on the platform.
            {
                key: "unaskedMaxUsd",
                label: "Most without your approval (USD)",
                optional: true,
                advanced: true,
                placeholder: "Same as most per payment",
                hint: "A dearer payment waits until you approve it. Empty: the most per payment.",
            },
            {
                key: "requirePasskey",
                label: "Approve payments with a passkey",
                default: "off",
                boolean: true,
                advanced: true,
                hint: "Each approval also takes a passkey you added to this wallet.",
            },
            {
                key: "allow",
                label: "Auto-approve only these hosts",
                optional: true,
                advanced: true,
                placeholder: "api.example.com, data.example.org",
                hint: "With hosts listed, auto-approval applies only to them.",
            },
            {
                key: "deny",
                label: "Never pay these hosts",
                optional: true,
                advanced: true,
                placeholder: "sketchy.example",
                hint: "Refused whatever the price.",
            },
        ],
        hint: "The key stays with the platform's custody provider: the agent can never move more than your limits allow. Fund it by sending USDC to the address shown once connected.",
    },
    // The owner's own account, connected to one sandbox so that box can bring up others: the sibling of the wallet,
    // one level up. The wallet lets an agent spend money; this lets it spend the account.
    {
        id: "fleet",
        name: "Sandbox fleet",
        kind: "fleet",
        category: "deploy",
        icon: "boxes",
        description: "Let the agent create sandboxes on your account.",
        singleton: true,
        // (2026-11-11) The card's Allow mints the token itself, under the owner's session (capabilities/connect/
        // FleetAllow.vue), so the box is only the by-hand way, folded away.
        fields: [
            {
                key: "token",
                label: "Provisioning token",
                secret: true,
                advanced: true,
                hint: "Only to use a token you minted yourself on Settings ▸ Tokens: Allow makes one for you.",
            },
        ],
        // No `url`: the token page is this app's own, and the reader is already in it. Every other tile's guide links
        // out to somebody else's dashboard, which is the only reason that field exists.
        guide: {
            scopes: "`provision`: create sandboxes on this account and mint their setup codes, and nothing else",
            steps: [
                "Press `Allow`: the app makes a provisioning token for this sandbox, listed under its name on `Settings` → `Tokens`.",
                "It stays with this sandbox's daemon and is never put in the agent's environment.",
                "Remove this card, or revoke the token there, and provisioning stops at once.",
            ],
        },
        hint: "The agent runs `sandboxes create` and every create asks you in chat first, naming the machine it would run on. New sandboxes land on a computer you have connected as a device — this never provisions hosted machines, so it cannot spend your plan.",
    },
    {
        id: "identity",
        name: "Identity",
        kind: "identity",
        category: "communication",
        icon: "user",
        description: "One email, with every sign-in made from it grouped under it.",
        fields: [
            { key: "email", label: "Email address", placeholder: "you@gmail.com" },
            {
                key: "password",
                label: "Email password",
                secret: true,
                optional: true,
                hint: "Most people leave this empty and sign in themselves.",
            },
            {
                key: "mailbox",
                label: "Code mailbox",
                optional: true,
                advanced: true,
                placeholder: "None",
                connection: { kind: "cli", provider: "imap" },
                hint: "A connected IMAP inbox: the agent fetches verification codes, never the inbox.",
            },
            {
                key: "loginUrl",
                label: "Sign-in page",
                optional: true,
                advanced: true,
                placeholder: "https://accounts.google.com/",
                hint: "Guessed from the address when empty.",
            },
            {
                key: "openAccounts",
                label: "May sign up on sites on its own",
                boolean: true,
                default: "off",
                hint: "Automated signup is against many platforms' terms: your call to make.",
            },
            // Set here, not per account: an identity is one browser, so every account born from it shares its country
            // too.
            {
                key: "exit",
                label: "Browse through",
                optional: true,
                advanced: true,
                placeholder: "This sandbox's own address",
                connection: { kind: "exit" },
                hint: "A connected Geo exit: every sign-in under this identity browses from that country.",
            },
        ],
        hint: "You sign in to the email once; the agent signs in to sites from it.",
        guide: {
            steps: [
                "A dedicated address beats your personal one.",
                "After adding, open `Log in` and sign into the provider yourself.",
                "Add sites' sign-ins under it, or let the agent sign up for them.",
            ],
        },
    },
    // One tile for every model API, local or remote: all are just a URL that serves models, the wire protocol is the
    // only real axis. The placeholder shows the local case, the one people don't expect already works.
    {
        id: "endpoint",
        name: "Model endpoint",
        kind: "endpoint",
        category: "extend",
        icon: "sparkles",
        description: "Your own models, Ollama, vLLM, a gateway.",
        fields: [
            { key: "baseUrl", label: "API base URL", placeholder: "http://host.docker.internal:11434/v1" },
            {
                key: "protocol",
                label: "API",
                default: "openai",
                options: [
                    { value: "openai", label: "OpenAI-compatible" },
                    { value: "anthropic", label: "Anthropic-compatible" },
                ],
            },
            { key: "apiKey", label: "API key", secret: true, optional: true, hint: "Empty is fine: most self-hosted servers have no auth." },
            // Which harness profile its turns run on, as JSON (sandbox-contract models/harness/harness-profile.ts
            // EndpointHarnessTextSchema). The editor draws it as a choice for the endpoint and one per model it serves.
            {
                key: "harness",
                label: "Runs as",
                optional: true,
                placeholder: '{"profile": "lean", "models": {"qwen3:32b": "standard"}}',
                hint:
                    "What its turns run as, in JSON: profile (strong, standard or lean) for every model, and models keyed by exact model id for single ones. " +
                    "Empty leaves it to the sandbox: Lean for a server on your own machine or network, Standard otherwise.",
            },
            // Secret as a whole: a gateway's own sign-in is typed here, under whatever name it gives that header.
            { key: "headers", label: "Extra headers (Name: value per line)", secret: true, optional: true, advanced: true, multiline: true },
            // What the models' chat templates accept, as JSON (sandbox-contract schemas/endpoint-reasoning.ts): read by the
            // composer's effort control and by every turn, which refuses an effort a model does not list.
            {
                key: "reasoning",
                label: "Reasoning",
                optional: true,
                advanced: true,
                multiline: true,
                placeholder: '{"allowedEfforts": ["low", "medium", "high"], "models": {"qwen3:32b": {"mode": "omit", "thinking": false}}}',
                hint:
                    "JSON. allowedEfforts lists the effort values the models' chat templates accept, defaultEffort the one sent when a chat names none, and mode omit sends none at all. " +
                    "Override any of it for one model under models, keyed by its exact id. thinking, budgetTokens and templateArgs reach the model only when the chat runs on OpenCode, which talks to the endpoint directly.",
            },
        ],
        hint: "No server yet? The Local model tile runs one inside the sandbox for you.",
        guide: {
            steps: [
                "Note the URL your server's API is on (Ollama: port `11434`).",
                "On THIS machine, that is `http://host.docker.internal:11434/v1`.",
                "Its models appear in the chat's model picker after adding.",
            ],
        },
    },
    LOCAL_MODEL_ENTRY,
];

const isCapabilityCategory = (category: string): category is CapabilityCategory => CAPABILITY_CATEGORIES.some((entry) => entry.id === category);

// Fields the core contributes instead of the tile declaring them, so no tile can weaken them: device switches (grant
// doesn't vary by OS) and browser credentials (same login fact everywhere, needed for the agent to sign in).
const BROWSER_CREDENTIAL_FIELDS: readonly CapabilityField[] = [
    // Folded behind "Let the agent sign in for you": the primary flow is adding, then signing in yourself.
    { key: "username", label: "Username / email", optional: true, advanced: true },
    { key: "password", label: "Password", secret: true, optional: true, advanced: true },
    // Which identity this account is born from; no `options`, the web narrows it to identities that exist.
    {
        key: "identity",
        label: "Belongs to identity",
        optional: true,
        hint: "Shares that identity's browser, so 'Continue with' its provider is one click.",
    },
    // Shown only for an account with its own profile; one under an identity shares that identity's exit instead.
    {
        key: "exit",
        label: "Browse through",
        optional: true,
        advanced: true,
        when: "!identity",
        placeholder: "This sandbox's own address",
        connection: { kind: "exit" },
        hint: "A connected Geo exit: this account then browses from that country.",
    },
];
const CORE_FIELDS: Partial<Record<CapabilityKind, readonly CapabilityField[]>> = {
    device: HOST_SCOPE_FIELDS,
    webext: WEBEXT_SCOPE_FIELDS,
    phone: PHONE_SCOPE_FIELDS,
    browser: BROWSER_CREDENTIAL_FIELDS,
};

// The fields the core adds to a contributed tile of this kind, for a reader that renders or translates them apart from
// any one tile (the web's copy of their words).
export const coreFields = (kind: CapabilityKind): readonly CapabilityField[] => CORE_FIELDS[kind] ?? [];

// A contribution rendered as a catalog tile; the manifest is the single source of name/logo/fields/guide. The
// contribution's id becomes the tile id and the pinned discriminator; an unknown category lands under "extend".
export const contributionEntry = (contribution: CapabilityContribution): CapabilityCatalogEntry => {
    const discriminator = contributionDiscriminator(contribution.kind);
    return {
        id: contribution.id,
        name: contribution.catalog.name,
        kind: contribution.kind,
        category: isCapabilityCategory(contribution.catalog.category) ? contribution.catalog.category : "extend",
        logo: contribution.catalog.logo,
        icon: contribution.catalog.icon,
        description: contribution.catalog.description,
        fields: [
            ...(discriminator === undefined ? [] : [{ key: discriminator, label: "", value: contribution.id }]),
            ...contribution.fields,
            // A tile declaring a core key keeps its own version; a duplicate key would render the input twice.
            ...coreFields(contribution.kind).filter((core) => !contribution.fields.some((field) => field.key === core.key)),
        ],
        hint: contribution.catalog.hint,
        guide: contribution.catalog.guide,
        links: contribution.catalog.links,
        signInWhen: contribution.kind === "cli" ? contribution.refreshToken?.deviceCode?.when : undefined,
    };
};

// The join between a tile and its live connections, shared by the grid and the daemon's ask gate. A discriminator field
// (`provider`, `platform`) tells same-`kind` tiles apart; none means every instance matches.

// The structural slice of a live connection the join reads; both the daemon's `Capability` and the wire's
// `CapabilitySummary` satisfy it. `undefined` is admitted since per-kind config shapes carry optional fields.
export interface CapabilityInstanceLike {
    readonly kind: string;
    readonly config: Record<string, string | number | boolean | undefined>;
}

const entryDiscriminator = (entry: CapabilityCatalogEntry): { key: string; values: string[] } | undefined => {
    const field = entry.fields.find((candidate) => candidate.key === "provider" || candidate.key === "platform");
    if (field === undefined) {
        return undefined;
    }
    return { key: field.key, values: field.value !== undefined ? [field.value] : (field.options ?? []).map((option) => option.value) };
};

// The live connections a tile is answerable for.
export const instancesOf = <T extends CapabilityInstanceLike>(entry: CapabilityCatalogEntry, capabilities: readonly T[]): T[] => {
    const disc = entryDiscriminator(entry);
    if (disc === undefined) {
        return capabilities.filter((capability) => capability.kind === entry.kind);
    }
    return capabilities.filter((capability) => capability.kind === entry.kind && disc.values.includes(String(capability.config[disc.key])));
};
