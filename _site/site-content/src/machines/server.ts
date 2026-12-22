import { docsHref } from "../docs";
import type { FaqItem } from "../faq";

// /server/, YOUR SERVER'S PAGE. The reader has a machine that stays on and is about to paste a stranger's script into it,
// so the page is an inventory: what the command prints, what it leaves on the server, how to take it off again. It took
// that inventory over from /where-it-runs/ (2026-12-22), which now only compares the four machines.
// Sources: _hosts/ic/src/sandbox/connect.rs (the steps' own labels, the ending), _site/site/public/scripts/connect.sh,
// _hosts/ic/ic-client/src/plan.rs (order and weights), /docs/docker/ and /docs/uninstall/ (names, what stays).

/** The setup command as the app hands it out, with a made-up code in it. */
export const SETUP_COMMAND = "curl -fsSL https://intentic.dev/setup/7Qm2xK9tRb4 | sh";

/** What the terminal shows, in order. The labels are `ic`'s own; `server-setup.test.ts` holds them to its source. */
export const setupRun = {
    before: ["Check Docker", "Download ic"],
    header: "intentic · setting up your sandbox",
    promise: "7 steps, roughly 7 minutes. One long download in the middle is most of it.",
    steps: [
        "Check this device",
        "Redeem your setup code",
        "Download the sandbox image",
        "Start your sandbox",
        "Wait for it to come up",
        "Check it answers",
        "Connect this device",
    ],
    ending: "Your sandbox is running.",
    address: "https://sandbox-82789f4106b4.sbx.intentic.dev",
    next: "Go back to your browser: your sandbox announces itself and setup continues there.",
} as const;

/** Which parts of the drawn server a consequence is about. */
export type ServerPart = "docker" | "sandbox" | "link" | "tools";

/** WHAT THE COMMAND LEAVES ON THE SERVER, one row a consequence. Each lights its parts of the drawing beside it. */
export const consequences: readonly { id: string; title: string; line: string; lights: readonly ServerPart[]; removes?: boolean }[] = [
    { id: "docker", title: "Docker, if missing", line: "It asks first, and only this step needs your password.", lights: ["docker"] },
    { id: "sandbox", title: "One container, three volumes", line: "Your files, their history and a cache.", lights: ["sandbox"] },
    { id: "link", title: "One outbound connection", line: "No port opened, no firewall rule added.", lights: ["link"] },
    { id: "tools", title: "Two small programs", line: "They update the sandbox when you press Update.", lights: ["tools"] },
    { id: "remove", title: "One command removes it", line: "Docker and your own containers stay.", lights: [], removes: true },
];

/** What a server has to be. Figures from /docs/docker/ "Requirements" and _hosts/ic/src/prepare/plan.rs. */
export const systems = [
    { id: "linux", name: "Linux", needs: "x86-64 or ARM64", engine: "Docker Engine" },
    { id: "macos", name: "macOS", needs: "Intel or Apple silicon", engine: "Docker Desktop" },
    { id: "windows", name: "Windows", needs: "10 21H2 or newer, x86-64, 8 GB of memory", engine: "Our own, in WSL2" },
] as const;

/** The other ways to the same container, for a reader who will not pipe a script into a shell. */
export const routes = [
    { name: "Docker Compose", you: "Read the file, then start it yourself", href: `${docsHref("docker")}#docker-compose` },
    { name: "docker run", you: "Run the line the image prints", href: `${docsHref("docker")}#docker-run` },
] as const;

/** What the Devices page does for a server once it is connected, one line each. */
export const upkeep = [
    { glyph: "update", title: "Update or go back", line: "One press each way; your files stay." },
    { glyph: "server", title: "Add another sandbox", line: "As many as the server has room for." },
    { glyph: "restart", title: "Back after a reboot", line: "Docker starts it again by itself." },
    { glyph: "disk", title: "Back up every day", line: "One switch, an encrypted copy on its disk." },
] as const;

const faq: FaqItem[] = [
    {
        id: "open-a-port",
        question: "Do I have to open a port or own a domain?",
        answer: [
            "Neither. The sandbox dials out to our relay and answers through that connection, at an address we give it. The one port it publishes is on 127.0.0.1, for the server itself. You can put it behind your own Cloudflare domain instead.",
        ],
        more: { label: "How the connection works", href: docsHref("architecture") },
    },
    {
        id: "what-you-see",
        question: "What does intentic see?",
        answer: [
            "Your account, the sandbox's address and the token that connects your browser to it. Your files, credentials and conversations stay on the server.",
            "What you view or type passes through our relay, which decrypts it in memory to route it and stores none of it. Open the sandbox at its local address on the server and that traffic never reaches us.",
        ],
        more: { label: "What each part holds", href: `${docsHref("architecture")}#what-each-part-holds` },
    },
    {
        id: "share-a-server",
        question: "Can it share a server with other things?",
        answer: [
            "Yes. Each sandbox is a container with its own volumes and network, so it stands beside whatever you already run. It is not given your Docker socket, and a sandbox may use the server's memory less 3 GB.",
        ],
        more: { label: "Everything it creates, named", href: `${docsHref("docker")}#created` },
    },
    {
        id: "what-it-costs",
        question: "What does it cost?",
        answer: [
            "Nothing. Every feature is free on your own hardware, with no hour limit and no card. You pay for the server and for the AI plan your agents run on.",
        ],
        more: { label: "Pricing", href: "/pricing/" },
    },
];

export const serverContent = {
    eyebrow: "Your server",
    heading: "One command puts your agents on your server",
    sub: "A VPS, a home server or an old workstation, opened from any browser.",
    start: "Get your command",
    facts: ["Free, no hour limit", "No open ports", "MIT licensed"],
    script: "Read the script",
    left: { heading: "What it leaves on your server", lede: "Pick a line to see it on the machine." },
    upkeep: { heading: "From then on, it is all in the browser", lede: "The server gets a page in your workspace, with every sandbox on it." },
    fits: {
        heading: "Will your server do?",
        lede: "5 GB of free disk to start, and 15 GB to be comfortable.",
        routes: "Rather not pipe a script?",
    },
    faq,
};
