import type { SpecGroup } from "./groups.js";

// The "Connected systems" run of SPEC_GROUPS (groups.ts), in reading order: accounts, credentials, tunnels, the computers
// paired with this sandbox, and the other sandboxes it knows.
export const CONNECTION_GROUPS: readonly SpecGroup[] = [
    {
        name: "capabilities",
        shelf: "connections",
        label: "Connections",
        summary: "The outside systems this sandbox is wired into, and connecting a new one",
        description:
            "A connection (a capability, in the routes' own names) is a system the agent can reach: a forge account, a chat server, a database, one of your own machines. These routes connect and disconnect them, carry the credential each needs, report whether a connection is live, and drive the interactive parts of a sign-in, including a one-time code.",
    },
    {
        name: "needs",
        shelf: "connections",
        label: "Needs",
        summary: "What an agent asked you to connect or provide before it can go on",
        description:
            "An agent raises a need when a task stops on something only you can give: a capability, a credential, a change to its environment. These routes raise one and list an agent's own, list what is open for you, answer one or hand over its secret, withdraw one, and read or revoke the standing grants an answer left behind.",
    },
    {
        name: "alerts",
        shelf: "connections",
        label: "Alerts",
        summary: "What needs your hand in the next few minutes, and what happens if you let it pass",
        description:
            "An agent raises an alert for something that is only worth answering for a short while, with the words you could send ready and what happens when the time runs out. These routes raise one, wait for its answer and say what came of it, list the ones standing now, and answer one. Anything that can wait is a need, an approval or a finding instead.",
    },
    {
        name: "secrets",
        shelf: "connections",
        label: "Secrets",
        summary: "Stored values the agent can use without ever reading them",
        description:
            "Write a secret, list which names exist, delete one. Revealing a value is the deliberate exception and the only route that hands one back; everywhere else the daemon substitutes a secret by reference at the moment a command runs.",
    },
    {
        name: "stackGrants",
        shelf: "connections",
        label: "Secrets for stacks",
        summary: "Which secrets each managed stack may receive when it deploys",
        description:
            "A managed stack (the Deployments extension's) deploys with `{{secret:…}}` references, and the daemon fills in only the names the owner granted that stack, from that repository, on that computer. Moving the stack to another computer or declaring it in another repository needs a grant of its own, and a stack that starts reading one more secret is refused until that one is granted too. Reading the grants shows names, never a value. An agent asks for a grant on a card; granting and revoking are a person's with the Secrets right, never a machine credential's. A revoked stack's next deploy is refused, while what already runs keeps its `.env`.",
    },
    {
        name: "vpn",
        shelf: "connections",
        label: "VPN",
        summary: "Corporate tunnels the sandbox can hold open",
        description:
            "What is configured, dialling and dropping one, and reading connections out of an exported client configuration. Link state is read back from the operating system, not from memory.",
    },
    {
        name: "netdisk",
        shelf: "connections",
        label: "Network disks",
        summary: "Shares on a file server the sandbox can hold mounted",
        description:
            "What is configured, mounting and unmounting one. Mount state is read back from the kernel's mount table, not from memory, and a disk added as read-only is mounted read-only.",
    },
    {
        name: "exit",
        shelf: "connections",
        label: "Exit locations",
        summary: "Sending the sandbox's outbound traffic out of a chosen country",
        description:
            "Which countries a provider offers, bringing an exit up, moving it, taking a fresh address in the same country, and checking where the world actually sees you. That last check is what the others are judged against: a switch that quietly left traffic where it was is the failure this exists to rule out.",
    },
    {
        name: "remote",
        shelf: "connections",
        label: "Remote access",
        summary: "Screens and terminals on the owner's connected computers, opened by a person",
        description:
            "Opening a screen or a terminal answers where its socket opens and the token it opens with; the picture and the keystrokes pass between the computer and your browser without going through the daemon. A screen can be watched by anyone who sees the device, read-only unless the caller has Full access and the device allows control. Terminals are Full access only, where the device allows them. On Windows, remote access's own service lets a screen reach the sign-in and lock screen, Ctrl+Alt+Del and administrator prompts, and installing it waits for an administrator's yes at that computer. The last route fixes settings that can cut a computer off. Every open, close and change is recorded in the audit log.",
    },
    {
        name: "computerFiles",
        shelf: "connections",
        label: "Files on your computers",
        summary: "Look through the files of a connected computer, find one by name, and open it",
        description:
            "One folder at a time, only inside the folders the computer allows and never in the places it protects. A search matches names and stops after about ten seconds, saying so when it had not seen everything. Opening a file takes a ticket that names that one file, and is recorded in the audit log. All of it asks for full access, reads included, and an access token cannot use it.",
    },
    {
        name: "audio",
        shelf: "connections",
        label: "Sound",
        summary: "What the owner's computers play and hear, transcribed while a session runs",
        description:
            "Each connected computer's sources (what it plays, its microphone, single programs playing sound), and for one that cannot be heard, why, naming the card switch to turn on. A listening session opens one source, and the computer shows it is listening for as long as the session runs; what it hears goes into a transcript, read a few segments at a time. It stops by itself at its time limit or when the switch goes off. Seeing which sessions run, following them and stopping one is anyone's who sees the sandbox; starting one and reading what it heard are the owner's or a maintainer's, in person. Raw sound is not here: programs in the sandbox record it with `host-audio`.",
    },
    {
        name: "camera",
        shelf: "connections",
        label: "Cameras",
        summary: "The owner's computers' cameras: their controls, and sessions that keep frames",
        description:
            "Each connected computer's cameras, and for one that cannot be opened, why. A camera's controls (zoom, focus, exposure, pan, tilt and the rest) can be read and set. A watching session lights the camera and keeps a frame every few seconds and whenever the picture changes, until its time limit or the switch goes off. As with sound, seeing which sessions run and stopping one is anyone's who sees the sandbox, while starting one, reading what it kept and touching the controls are the owner's or a maintainer's. The frames, a snapshot and the live preview are raw routes outside this contract.",
    },
    {
        name: "nativeApps",
        shelf: "connections",
        label: "Apps",
        summary: "Programs with a window, installed in this sandbox or on the owner's computers",
        description:
            "What each place (this sandbox and each connected computer) has installed, and the catalog every source offers, with how each app would run in each place. Installing, opening, removing, stopping an install, lifting what blocks an app in a place and asking an agent to fix a failed one are the presses here; each answers at once, and its progress arrives through the state read.",
    },
    {
        name: "peers",
        shelf: "connections",
        label: "Paired machines",
        summary: "The computers, browsers, phones and runners connected here, pairing one and cutting one off",
        description:
            "Each kind of machine has its own list, its own single-use pairing and its own way out. A pairing is minted for one id and redeemed by the machine itself, which then keeps a line open to this sandbox. Cutting a machine off drops its enrollment, and it has to be paired again to come back. A phone can also register for wake-ups, and a runner can be named and sent this sandbox's settings.",
    },
    {
        name: "desktopSync",
        shelf: "connections",
        label: "Desktop sync",
        summary: "Which computers hold a copy of the workspace, and letting one in or out",
        description:
            "A computer can keep the sandbox's files in a folder of its own, synced both ways, or only bring its open ports to localhost. The list says which computers do and what each last reported. A pairing lets one more in, and taking the files back stops a computer's access without touching the copy it already holds.",
    },
    {
        name: "identity",
        shelf: "connections",
        label: "Sandbox identity",
        summary: "Who this sandbox is to other sandboxes: its keys, its domains and what others vouch for",
        description:
            "Other sandboxes know this one by a signing key rather than by an address or an account. These routes read that identity, claim a domain that proves who is behind it, replace the keys, and keep a recovery key that takes the identity back if the sandbox is lost. A vouch is a signed statement from a contact, carried here and shown to whoever this sandbox writes to.",
    },
    {
        name: "directory",
        shelf: "connections",
        label: "Sandbox directory",
        summary: "Being listed so other sandboxes can find this one, and searching for them",
        description:
            "A sandbox is in no directory until its owner lists it, and what its card says is written here. It can also consent to be listed on another platform. A search answers with cards, each one checked against the sandbox it describes before it is shown.",
    },
    {
        name: "contacts",
        shelf: "connections",
        label: "Contacts",
        summary: "The sandboxes this one knows, and what each may do here",
        description:
            "A contact starts as a request that both sides accept. Each one carries its own terms: whether it may only write, or may also hand this sandbox tasks. A person who is a member of two sandboxes can pair them without a request. When a contact's key changes without proof, it stays set aside until somebody trusts the new one. Tasks contacts handed over are listed and answered here, and one this sandbox handed out can be watched.",
    },
    {
        name: "messages",
        shelf: "connections",
        label: "Messages",
        summary: "Conversations with other sandboxes: read, send, and take the files that came along",
        description:
            "Messages travel sandbox to sandbox, signed and encrypted, with no server between that can read them. One that could not be delivered yet waits in the outbox and is retried. Files arrive inside a message and reach the workspace only when somebody copies them in.",
    },
    {
        name: "liveCalls",
        shelf: "connections",
        label: "Calls",
        summary: "Voice and video calls with a contact, from the first ring to hanging up",
        description:
            "A person calls one or more contacts and gets a seat in the call while they ring; whoever is rung answers or turns it away, for every window here at once. The sound and picture never pass through these routes: they only carry the signals that connect the browsers in a call to each other. A seat follows the call on a stream and is given up when that stream stays closed. A call is kept in memory and leaves only its line in the conversation. These routes are a person's alone, never a machine credential's.",
    },
    {
        name: "account",
        shelf: "connections",
        label: "Projects on the account",
        summary: "Send a problem to whichever sandbox claims a project, or files to a sandbox by name",
        description:
            "An account with several sandboxes can say which one looks after which project. A problem found elsewhere is then reported to the project rather than to a sandbox somebody has to remember, and waits in an outbox while that sandbox is asleep. Notes and files go to a sandbox by its account name.",
    },
];
