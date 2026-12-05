// Platform UI/product catalogs: add-form descriptors and tile data the web renders. Not wire contract; the contract
// holds only schemas, daemon enums are imported here.
import { type CapabilityContribution, type CapabilityField, contributionDiscriminator } from "@intentic/extension-manifest";
import {
    type CapabilityKind,
    LOCAL_MODEL_KV_BYTES_PER_TOKEN,
    LOCAL_MODEL_WINDOW_DEFAULT,
    LOCAL_MODEL_WINDOWS,
    LOCAL_MODELS,
    localModelChoice,
    type LocalModelWindow,
} from "@intentic/sandbox-contract/schemas/capabilities";
import { type ExitPoint, TOR_EXIT_COUNTRIES, VPNGATE_EXIT_COUNTRIES } from "@intentic/sandbox-contract/schemas/exit";
import { EXTENSION_ENTRY, PLUGIN_ENTRY } from "./git-tiles.js";
import { SSH_ENTRY } from "./ssh.js";

// BINARY gigabytes, written "GB", because every number this feature prints is a memory quantity compared against a
// machine's RAM, and RAM is sold and reported in powers of two. Decimal made the one figure a reader can check against
// their own knowledge wrong — a 32 GB laptop read back "34 GB" — while the figures beside it (a download, a working
// set) are only ever compared with that one.
// One decimal under ten, whole above it: 1.2 against 2.5 decides whether somebody waits for a download; 15 against 16
// decides nothing.
const BYTES_PER_GB = 1024 ** 3;
export const localModelGb = (bytes: number): string => {
    const gb = bytes / BYTES_PER_GB;
    return `${gb >= 10 ? Math.round(gb) : Math.round(gb * 10) / 10} GB`;
};

// Cache cost of a window, from the contract's measured q8_0 rate: a new rung prices itself rather than needing a row
// here, which is what the hand-written table this replaced could not promise.
const windowLabel = (tokens: LocalModelWindow): string =>
    `${Number(tokens) / 1024}k · ${localModelGb(Number(tokens) * LOCAL_MODEL_KV_BYTES_PER_TOKEN)}`;

// RAM ask computed from the form: the contract's KV rate per token, on top of the chosen weights. Either half missing
// (custom GGUF, unparsed window) leaves its figure and the total undefined; wrong is worse than none.
export interface LocalModelMemory {
    readonly weightsGb: number | undefined;
    readonly windowGb: number | undefined;
    readonly totalGb: number | undefined;
}
// Rounded once, at the end: adding two already-rounded halves is how "2.5 + 4 = 6" gets printed next to a 6.5 GB ask.
const roundGb = (bytes: number): number => {
    const gb = bytes / BYTES_PER_GB;
    return gb >= 10 ? Math.round(gb) : Math.round(gb * 10) / 10;
};
export const localModelMemory = (config: Readonly<Record<string, string | undefined>>): LocalModelMemory => {
    const weightsBytes = localModelChoice(config["model"] ?? "")?.weightsBytes;
    const tokens = Number(config["context"] === "custom" ? config["contextTokens"] : config["context"]);
    const windowBytes = Number.isInteger(tokens) && tokens > 0 ? tokens * LOCAL_MODEL_KV_BYTES_PER_TOKEN : undefined;
    return {
        weightsGb: weightsBytes === undefined ? undefined : roundGb(weightsBytes),
        windowGb: windowBytes === undefined ? undefined : roundGb(windowBytes),
        totalGb: weightsBytes === undefined || windowBytes === undefined ? undefined : roundGb(weightsBytes + windowBytes),
    };
};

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
    // limits (a computer or a phone dialling in, another of their sandboxes dialled with a link); a server is a machine the
    // sandbox signs in to, with nothing on it enforcing anything for the owner.
    { id: "devices", label: "Your devices", hint: "Let the agent work on your own devices and your other sandboxes: run commands, handle files, see the screen, hand over tasks." },
    { id: "servers", label: "Servers", hint: "Give the agent remote machines over SSH, private networks over VPN, and the disks on them." },
    { id: "deploy", label: "Deploy & infra", hint: "Drive your container deployments, stacks, services and releases." },
    { id: "extend", label: "Extend", hint: "Add any MCP server or Claude Code plugin." },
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

// Permission switches every device tile carries; shared so platforms can't drift into different defaults.
const HOST_SCOPE_FIELDS: readonly CapabilityField[] = [
    {
        key: "shell",
        label: "Run commands",
        default: "on",
        boolean: true,
    },
    {
        key: "write",
        label: "Create and change files",
        default: "off",
        boolean: true,
    },
    {
        key: "screen",
        label: "See the screen",
        default: "on",
        boolean: true,
    },
    {
        key: "control",
        label: "Use the mouse and keyboard",
        default: "off",
        boolean: true,
    },
    {
        key: "sandboxes",
        label: "Manage sandboxes on this device",
        default: "off",
        boolean: true,
        hint: "Start, stop, update and remove this machine's Intentic sandboxes. Removing one deletes its files and its history: nothing undoes it.",
    },
    {
        key: "destructive",
        label: "Run destructive commands",
        default: "off",
        boolean: true,
        hint: "Deleting folders recursively, formatting a disk, removing a Docker volume. Everything else it may run stays allowed.",
    },
    {
        key: "admin",
        label: "Run commands as administrator",
        default: "off",
        boolean: true,
        hint: "Windows: a command an agent asks to run as administrator runs with no UAC prompt on this computer. Whether each one asks you first is the guardrails' answer, set on this card once it is connected. Needs Remote access's lock screen and admin prompts service here.",
    },
    {
        key: "programs",
        label: "Run programs this sandbox sends",
        default: "off",
        boolean: true,
        hint: "A program built in the sandbox (a Windows .exe, an app folder) is copied to this computer and started, watched and stopped by the agent. It runs as you, with your files and network.",
    },
    // (2026-12-01) Agents hearing the computer's sound, captured there by intentic-remoted only while the sandbox reads it.
    {
        key: "hearOutput",
        label: "Hear what this computer plays",
        default: "off",
        boolean: true,
        hint: "This sandbox hears the computer's sound (a call, a video, one program alone) to transcribe or process it. Captured only while an agent listens; the computer shows it is listening, and each session is in the audit log.",
    },
    {
        key: "hearMic",
        label: "Hear its microphone",
        default: "off",
        boolean: true,
        hint: "This sandbox hears this computer's microphone, the room it is in. Captured only while an agent listens; the computer shows it is listening, and each session is in the audit log.",
    },
    // (2026-12-02) Agents seeing through the computer's cameras and changing their controls (zoom, focus, exposure), opened
    // there by intentic-remoted only while the sandbox reads a stream or a snapshot.
    {
        key: "seeCamera",
        label: "See through its cameras",
        default: "off",
        boolean: true,
        hint: "This sandbox sees through this computer's cameras (a snapshot, a live stream) and may change their zoom, focus and exposure. A camera is on only while an agent reads it; the computer shows it is watching, its light is on, and each session is in the audit log.",
    },
    // (2026-11-20) People's remote access, served by intentic-remoted on the computer: switches of their own, apart from
    // the agents' above, since what an agent may do and what a person at another screen may do are different grants.
    {
        key: "remoteView",
        label: "Let people see the screen",
        default: "off",
        boolean: true,
        hint: "A person in this sandbox's editor, never an agent, watches this computer's screen live.",
    },
    {
        key: "remoteControl",
        label: "Let people use the mouse and keyboard",
        default: "off",
        boolean: true,
        hint: "From that view, a person moves the mouse and types on this computer. On Windows a notice says so, and Ctrl+Alt+Shift+P there pauses them.",
    },
    {
        key: "remoteTerminal",
        label: "Let people open terminals",
        default: "off",
        boolean: true,
        hint: "A person in this sandbox's editor opens a shell on this computer, running as you.",
    },
    {
        key: "roots",
        label: "Folders it may touch",
        optional: true,
        multiline: true,
        placeholder: "One folder per line. Leave empty for your home folder.",
    },
];

// Permission switches every phone tile carries. What Android itself must also allow (the accessibility service, the
// notification listener, a screen capture) is the person's to switch on in the app on the phone; these are the
// sandbox's half.
const PHONE_SCOPE_FIELDS: readonly CapabilityField[] = [
    {
        key: "screen",
        label: "See the screen",
        default: "on",
        boolean: true,
    },
    {
        key: "control",
        label: "Tap, swipe and type",
        default: "off",
        boolean: true,
        hint: "Works in the apps you allow on the phone, through the app's accessibility service. Only the build from intentic.dev can do this.",
    },
    {
        key: "files",
        label: "Read the folders you pick",
        default: "on",
        boolean: true,
    },
    {
        key: "write",
        label: "Change files in those folders",
        default: "off",
        boolean: true,
    },
    {
        key: "notifications",
        label: "Read notifications",
        default: "off",
        boolean: true,
        hint: "Every app's notifications, including one-time codes and messages.",
    },
    {
        key: "apps",
        label: "Open apps and links",
        default: "on",
        boolean: true,
    },
    {
        key: "destructive",
        label: "Destructive actions",
        default: "off",
        boolean: true,
        hint: "Typing a destructive command, and acting in an app you marked sensitive on the phone.",
    },
    {
        key: "confirm",
        label: "Ask on the phone first",
        default: "sensitive",
        options: [
            { value: "sensitive", label: "For passwords, payments and deleting" },
            { value: "always", label: "For every action" },
            { value: "never", label: "Never" },
        ],
    },
];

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
    {
        id: "vpn",
        name: "VPN",
        kind: "vpn",
        category: "servers",
        icon: "shield",
        description: "WireGuard, FortiGate or IPsec.",
        fields: [
            // The discriminator: every field below gates on it, so one tile serves three protocols as one config union.
            {
                key: "provider",
                label: "Type",
                default: "wireguard",
                options: [
                    { value: "wireguard", label: "WireGuard" },
                    { value: "fortinet", label: "FortiGate SSL-VPN" },
                    { value: "ipsec", label: "IPsec" },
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
                "2FA gateway? Press `Connect` on its row below and enter the code there.",
            ],
        },
    },
    {
        id: "netdisk",
        name: "Network disk",
        kind: "netdisk",
        category: "servers",
        icon: "server",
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
        icon: "globe",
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
        icon: "credit-card",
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
        icon: "server",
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
    // Another of the owner's sandboxes this one may hand tasks to, kept with their computers: to them it is another place
    // their agent can act, its tools named after it, picked by roles on the same devices list, and held to what that
    // side allows as a device is. The token is minted over there, where the terms live; the editor pairs the two
    // sandboxes and adds this by itself (components/LinkPairing.vue), and the folded fields are the way to do it by hand.
    {
        id: "link",
        name: "Linked sandbox",
        kind: "link",
        category: "devices",
        icon: "link",
        description: "Hand tasks to another of your sandboxes.",
        fields: [
            { key: "url", label: "Its address", placeholder: "https://sandbox-….sbx.intentic.dev", advanced: true },
            { key: "token", label: "Link token", secret: true, placeholder: "ilk_…", advanced: true },
            { key: "name", label: "What it is called", advanced: true },
        ],
        guide: {
            scopes: "Starts, follows up on and stops the tasks it hands over, and reads what they report. When that sandbox's owner shares its records on the link, also reads its conversations, logs and diagnostics, read-only. Never its files or its settings",
            steps: [
                "Pick the other sandbox above, what its tasks wear (a role), whether each one waits for you there, and how many turns an hour it may start.",
                "`Link` makes the link over there under your own sign-in and adds it here: nothing to copy.",
                "Offered for a sandbox you own or maintain. For any other, its owner makes the link there (`Sandbox` → `Access` → `Linked sandboxes` → `New link`), and its address and token go under Advanced.",
                "Revoke the link over there; tasks stop reaching it the moment you do.",
            ],
        },
        hint: "The agent hands a task over with that sandbox's own `delegate` tool and waits on it like a subagent. It runs and lands in the other sandbox, under that sandbox's own role, approvals and limits, which only its owner sets.",
    },
    {
        id: "identity",
        name: "Identity",
        kind: "identity",
        category: "communication",
        icon: "user",
        description: "One email, every account grows from it.",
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
                label: "May open accounts on its own",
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
                hint: "A connected Geo exit: every account under this identity browses from that country.",
            },
        ],
        hint: "You do one email login; the agent signs into everything that grows from it.",
        guide: {
            steps: [
                "A dedicated address beats your personal one.",
                "After adding, open `Log in` and sign into the provider yourself.",
                "Add platform accounts under it, or let the agent open them.",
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
                    "Which harness profile its turns run on, as JSON: profile (strong, standard or lean) for every model, and models keyed by exact model id for single ones. " +
                    "Empty leaves it to the sandbox: Lean for a server on your own machine or network, Standard otherwise.",
            },
            { key: "headers", label: "Extra headers (Name: value per line)", optional: true, advanced: true, multiline: true },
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
    // Runs the server inside the sandbox instead of pointing at one; only two real choices (model, window), the rest is
    // the daemon's. Memory is quoted in two parts (weights + cache) since one figure hides the window as a free lever.
    {
        id: "localmodel",
        name: "Local model",
        kind: "localmodel",
        category: "extend",
        icon: "robot",
        description: "A model that runs inside the sandbox: private, free.",
        fields: [
            {
                key: "model",
                label: "Model",
                default: "unsloth/Qwen3.5-9B-GGUF/Qwen3.5-9B-Q4_K_M.gguf",
                // Weights alone; the cache is priced on the window field below. Add both for the real RAM ask. Rows and
                // sizes come from the contract's curated list, so the tile cannot quote a size the fit arithmetic and
                // the download estimate disagree with.
                options: [
                    ...LOCAL_MODELS.map((choice) => ({
                        value: choice.id,
                        label: `${choice.label}, weights ${localModelGb(choice.weightsBytes)}${choice.tier === "instant" ? " · downloads in a minute, quick jobs only" : ""}`,
                    })),
                    { value: "custom", label: "Custom GGUF (advanced)" },
                ],
                hint: "Downloads once into the workspace, then serves from this sandbox.",
            },
            {
                key: "url",
                label: "GGUF download URL",
                placeholder: "https://huggingface.co/…/resolve/main/model.gguf",
                when: "model == 'custom'",
                hint: "A direct link to a .gguf file.",
            },
            // Used to serve a flat 32k window, under one turn's own cost; it's on the tile now since it's the owner's
            // memory to spend. Each rung's price is its cache cost; options and default come from the contract so
            // daemon and tile can't drift.
            {
                key: "context",
                label: "Conversation window",
                default: LOCAL_MODEL_WINDOW_DEFAULT,
                options: [
                    ...LOCAL_MODEL_WINDOWS.map((tokens) => ({ value: tokens, label: windowLabel(tokens) })),
                    { value: "custom", label: "Custom" },
                ],
                hint: "64k is the smallest that fits a full agent turn.",
            },
            {
                key: "contextTokens",
                label: "Window in tokens",
                placeholder: "98304",
                when: "context == 'custom'",
                hint: "2,048 to 1,048,576, about 1 GB of RAM per 16k.",
            },
            // Empty is Lean, which every model the sandbox runs itself gets (sandbox-contract models/harness/harness-profile.ts).
            {
                key: "profile",
                label: "Runs as",
                optional: true,
                options: [
                    { value: "strong", label: "Full" },
                    { value: "standard", label: "Standard" },
                    { value: "lean", label: "Lean" },
                ],
                hint: "Empty runs it Lean, as every model on this sandbox's CPU: short instructions and core tools only.",
            },
        ],
        hint: "Runs on this sandbox's CPU, nothing leaves this machine, and it works offline. For a GPU, run Ollama or LM Studio on the host and add it as a model endpoint.",
        guide: {
            steps: [
                "Pick a model and window this machine has the free RAM for, the sum is computed under the form.",
                "It downloads and serves right away, on the CPU, with no rebuild.",
                "Short of memory? A 16k window pinned as the quick model makes commit messages free.",
            ],
        },
    },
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
            ...(CORE_FIELDS[contribution.kind] ?? []).filter((core) => !contribution.fields.some((field) => field.key === core.key)),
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
