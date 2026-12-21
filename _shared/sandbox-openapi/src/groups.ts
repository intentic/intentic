// The groups of the daemon's surface, hand-written since the contract can't state reading order or audience. Order
// is editorial, not alphabetical; shelves are consecutive runs of it, enforced by spec.test.ts, which also fails a
// contract group missing here or an entry with no routes.

/** The shelves the reference rail is built from, in reading order. */
export interface SpecShelf {
    /** Stable id, used as the shelf's key wherever one is needed. */
    name: string;
    /** The rail heading and the nav row's label. */
    label: string;
    /** Who arrives at this shelf and what they want: rendered under the label and in the nav menu. */
    audience: string;
}

export const SPEC_SHELVES: readonly SpecShelf[] = [
    {
        name: "agents",
        label: "Agents",
        audience: "Say something to an agent, watch it work, and decide what happens to what it wrote.",
    },
    {
        name: "workspace",
        label: "The workspace",
        audience: "The files and repos the agents work on, and the history of both.",
    },
    {
        name: "kit",
        label: "Agent setup",
        audience: "The instructions, characters and add-ons that decide how an agent behaves.",
    },
    {
        name: "connections",
        label: "Connected systems",
        audience: "The outside world: accounts, credentials, tunnels and the infrastructure you declared.",
    },
    {
        name: "models",
        label: "Models and accounts",
        audience: "Which models are available, whose subscription pays for them, and what has been spent.",
    },
    {
        name: "ship",
        label: "Ship and share",
        audience: "Checks before code leaves the machine, and the ways work reaches other people.",
    },
    {
        name: "daemon",
        label: "The sandbox itself",
        audience: "The daemon's own identity, its live event stream, and the record it keeps.",
    },
];

export interface SpecGroup {
    /** The contract's own key, which is also the tag name and the first segment of the group's routes. */
    name: string;
    /** The shelf this group sits on: a `SpecShelf.name`. */
    shelf: string;
    /** The tag's display name: what the sidebar and the page heading show. */
    label: string;
    /** One sentence, present tense, no trailing period: what this group is for. */
    summary: string;
    /** The longer form, shown at the head of the group's page. Free to run to a short paragraph. */
    description: string;
}

export const SPEC_GROUPS: readonly SpecGroup[] = [
    // Agents
    {
        name: "agent",
        shelf: "agents",
        label: "One agent",
        summary: "Run a turn in one conversation, then attach to it, answer it, steer it or stop it",
        description:
            "The surface most callers are here for. Starting a turn answers with a run id and nothing else: the work happens inside the sandbox whether or not anybody stays connected, and attaching is how you watch it, from the beginning or from wherever you had got to. The rest is the things a person does to a turn in flight — answer a question it asked, redirect it, stop it, or put the whole conversation back to an earlier point. Everything here addresses one conversation by id.",
    },
    {
        name: "agents",
        shelf: "agents",
        label: "The fleet",
        summary: "Every registered conversation, its accumulated diff, and landing or discarding its work",
        description:
            "The roster rather than the turn. Each conversation works in its own private copy of the repos, so it has a cumulative set of changes you can read and two ways for it to end: merge that work into the shared tree, or throw it away. The rest is the bookkeeping a board needs — renaming, marking read, archiving, purging.",
    },
    {
        name: "runners",
        shelf: "agents",
        label: "Runners",
        summary: "A live view onto the other machine a conversation runs on",
        description:
            "A conversation can run on a runner, a sandbox container on another of your machines, while you keep driving it from this one. The one route here answers where a socket opens onto that runner's terminal, one of its browser windows or its desktop, with a ticket that opens a single socket within a few seconds; each view asks again. A person opens a view, never a program: maintainers only, for a conversation they may read, while its runner is connected.",
    },
    {
        name: "sessions",
        shelf: "agents",
        label: "Past sessions",
        summary: "Conversations that have finished, and their transcripts",
        description: "Two reads. The list of past conversations, and one conversation's full record by id.",
    },
    {
        name: "pages",
        shelf: "agents",
        label: "Pages in chat",
        summary: "Tool calls an MCP app makes while a reader uses it in a chat",
        description:
            "An agent can show an MCP server's app inside a chat. The app's frame reaches no network of its own, so when a reader uses it and it asks its server for something, the sandbox carries that call. Only a tool the server marks as callable by its app is answered, and without a press only a read-only one.",
    },
    {
        name: "workflows",
        shelf: "agents",
        label: "Workflows",
        summary: "Several agents in a fixed order, the designs and the runs",
        description:
            "A workflow is a design: run these conversations, in this order, each handing its result to the next. These routes hold the saved designs and the run history, start a run, stop one in flight, and archive the ones you are done reading.",
    },
    {
        name: "loops",
        shelf: "agents",
        label: "Loops",
        summary: "One conversation run again until it gets there, and the saved designs behind them",
        description:
            "A loop repeats a conversation towards a goal until it converges or gives up. One half is what is running right now; the other is the designs somebody authored once and can point at a different job each time.",
    },
    {
        name: "automations",
        shelf: "agents",
        label: "Automations",
        summary: "Work the sandbox starts on its own, and the approvals it parks waiting for you",
        description:
            "Scheduled and triggered work: what can trigger one here, what is configured, and switching one on or off, deleting it or firing it by hand. The other half is the approval queue — an automation set to ask first lands there each time it would have run.",
    },

    // The workspace
    {
        name: "workspace",
        shelf: "workspace",
        label: "Workspace",
        summary: "The file tree the agents work on: read it, search it, change it, and run what is in it",
        description:
            "Everything under the workspace root. The tree and one folder's contents, a window of a file's text, search that blends text, structure, meaning and history, and the ordinary changes: make a folder, delete, move, copy. It also holds what a workspace knows about itself — which repos it contains, how its packages depend on each other, which apps are in it, and starting or stopping one.",
    },
    {
        name: "git",
        shelf: "workspace",
        label: "Git",
        summary: "Version control, one repository at a time",
        description:
            "The largest group here, and the shape is consistent: the repo rides in the address and the verb is the route. Reading is history, differences and status; writing is staging, committing, branching, tagging, stashing, cherry-picking, reverting and pushing. Two routes cover a repo caught mid-merge or mid-rebase, and one answers what undoing would actually do before you undo it.",
    },
    {
        name: "bases",
        shelf: "workspace",
        label: "Bases",
        summary: "Read-only checkouts of where a conversation's work started",
        description:
            "A base is one repository at one commit, checked out apart from every conversation's own copy, by default at the commit where the asking checkout left the main line. The agent's `base` command asks for one and runs a command in it, so checking how things stood before a change never touches the agent's own checkout. Conversations asking for the same commit share one base, its Cargo build outputs seeded from a build that already ran. Letting go of a base removes it once nobody else holds it, and one nobody has asked for in a day goes by itself.",
    },
    {
        name: "diff",
        shelf: "workspace",
        label: "Diffs",
        summary: "Both sides of a changed document as text, for the files a line diff cannot show",
        description:
            "What a diff's two sides are when they are not lines of text. A document, spreadsheet, presentation or notebook that changed is rendered to markdown on both sides — the same reading an agent gets instead of the bytes — so the change shows as tracked changes rather than two downloads. The side on disk reuses the shadow the sandbox already keeps; a past version is rendered from its bytes and kept by content hash, so the same version is never rendered twice. A side nothing can read answers with the reason instead. The bytes themselves are not here: that route streams a body and so sits outside this contract.",
    },
    {
        name: "history",
        shelf: "workspace",
        label: "History",
        summary: "Saved states of the whole workspace, and putting one back",
        description:
            "The points the sandbox saves as work happens, what changed between one and the next, one file's two sides, and restoring from one.",
    },
    {
        name: "appState",
        shelf: "workspace",
        label: "App state",
        summary: "Restore points for browser profiles and app data, taken before every agent turn",
        description:
            "History covers the workspace's files; this covers browser profiles, app settings and app data, so a turn that wrecks a signed-in profile can be undone. A snapshot can also be taken by hand, and one taken when nothing changed answers with the newest instead of a copy. Restoring first snapshots the state it replaces, and is refused while a process has a file open under what it would rewrite: close the browser or app first. A dry run says what would change. The agent's `app-state` command uses the same routes.",
    },
    {
        name: "panels",
        shelf: "workspace",
        label: "Panels",
        summary: "Each repository's dev server: what it is and whether it is running",
        description:
            "One entry per repo, with whether its preview server is up and what the app worked out about its contents. Starting and stopping are here; watching the output is the terminal's job.",
    },
    {
        name: "runs",
        shelf: "workspace",
        label: "Run targets",
        summary: "The programs each repository declares, run on one of your own computers",
        description:
            "A repository can declare programs that run on the owner's own machines rather than in the sandbox. One read lists what each repository declares and which of your computers could run one now; the other builds a target here, carries the build over and starts it there, in a terminal you can watch. The computer still decides whether it accepts programs this sandbox sends.",
    },
    {
        name: "ports",
        shelf: "workspace",
        label: "Ports",
        summary: "What is listening inside the sandbox, and forwarding one out",
        description: "The ports something is answering on, and giving one an address on the outside or taking that away.",
    },
    {
        name: "areas",
        shelf: "workspace",
        label: "Areas",
        summary: "The named parts of the workspace a teammate's reach is granted in",
        description:
            "An area is a name over a set of folders, and it is the unit access is handed out in: widening what a team sees is one edit here rather than one edit per person. Reading them is anybody's, since a fenced person is shown the name of the fence they are behind; writing one changes who sees what on their next request, so both writes are the sandbox owner's. An area people still hold cannot be deleted, because a grant pointing at nothing is a fence with no answer.",
    },
    {
        name: "accessProfiles",
        shelf: "workspace",
        label: "Access profiles",
        summary: "Named sets of what a holder may reach, shared by people and services",
        description:
            "A profile names the areas, connections, secrets, AI accounts and tools its holders reach, so a team or a service is pointed at one answer rather than given its own copy. A maintainer reads them; both writes are the sandbox owner's, since editing one changes what everybody holding it may do and closes their open connections. A profile anyone or anything still holds cannot be deleted.",
    },
    {
        name: "seal",
        shelf: "workspace",
        label: "Private conversations",
        summary: "Who reads whose conversations, and how a private one is opened",
        description:
            "The house rule, each person's default, making a conversation private or shared, asking its author to read it and their answer. The sandbox owner alone may open one without asking, with their passkey over a reason the author is shown; no agent can do any of it.",
    },
    {
        name: "services",
        shelf: "workspace",
        label: "Services",
        summary: "Who unattended work acts as, and the access profile it is held to",
        description:
            "Automations, sender rules, inbound links and control tokens run as a service: a named identity with a steward and an access profile. A maintainer may write one, since a maintainer writes the automations that run as it, but what a service reaches is never more than its steward may. One still in use cannot be deleted.",
    },

    // Agent setup
    {
        name: "roles",
        shelf: "kit",
        label: "Roles",
        summary: "Named characters an agent can wear: the accounts it speaks for and what it is told",
        description:
            "A role records a decision about accounts that already exist: which of them this character speaks for, what a conversation wearing it may do, and what it is told. The kit routes edit the files behind one — its own instructions, and the skills only its conversations reach.",
    },
    {
        name: "skills",
        shelf: "kit",
        label: "Skills",
        summary: "The instruction packs an agent can be handed",
        description:
            "What is available and whether each is on, the text of one, and writing, switching or deleting one of your own. The list joins every separate source into a single answer.",
    },
    {
        name: "extensions",
        shelf: "kit",
        label: "Extensions",
        summary: "Installed extensions: their settings, their readiness, their updates and their processes",
        description:
            "The runtime half of the extension format documented under Developers. These routes enumerate what is installed, read and write each one's settings, switch it on or off, check for updates and apply or undo one, and start or stop the long-running processes an extension declares.",
    },
    {
        name: "settings",
        shelf: "kit",
        label: "Settings",
        summary: "The sandbox's own configuration, plus what it has saved you and which rules fired",
        description:
            "Read and write the settings that govern how agents behave here. The other three routes are read-only reports on their effects: what the token-saving measures were actually worth, the text behind a built-in prompt, and when each rule last did something.",
    },
    {
        name: "safety",
        shelf: "kit",
        label: "Safety policy",
        summary: "The document deciding when an agent stops to ask, and the record of what it decided",
        description:
            "Settings next door are read by a parser; this one is read by a model. The policy is prose about which of the things an agent may already do are worth interrupting you about, and the two policy routes read and replace it whole. The third is the log every verdict lands in, including the ones nobody was interrupted for, and it is what makes the document writable: an owner can only author a rule for behaviour they can see.",
    },
    {
        name: "guardrails",
        shelf: "kit",
        label: "Guardrails",
        summary: "What the sandbox waits for a person on, from one switch down to a single item",
        description:
            "The posture is one switch: on Comfort nothing waits for a person, on Secure each use case asks. An answer set for a whole use case wins over the posture, and one set for a single item (a secret, a device, a connection, a provider, an outward action) wins over its use case; clearing either hands the decision back. The payment cap is the largest payment that goes through unasked. The read says what every use case answers now and where that answer came from. Steps only a person can do, the hard rule and an organisation's pins hold whatever it says. The agent may read it, so its commands can say what will wait; every write is the owner's or Full access's alone.",
    },
    {
        name: "privacy",
        shelf: "kit",
        label: "Privacy shield",
        summary: "What personal data is kept from model providers, and the record of what was masked",
        description:
            "The shield replaces names, numbers and other personal data with tokens before a request reaches a provider you have not trusted, and puts the real values back on the way out. These routes read its state and replace its policy, which only the owner may do; read the log of what it masked; look a word up in the name dictionary; and list, teach and forget the datasets of known values it masks wherever they appear.",
    },
    {
        name: "org",
        shelf: "kit",
        label: "Organisation",
        summary: "Which organisation manages this sandbox, and which of its settings that organisation holds",
        description:
            "A personal sandbox answers unbound. One an organisation manages answers with that organisation's policy as this sandbox enforces it, section by section, and when that edition arrived. The platform hands the policy over; this is the daemon's own copy, the one that decides which changes to a held section are refused, so the editor locks and hides what the daemon will refuse rather than what the platform last said. A guest may read it: it names the organisation and which sections are held, nothing about anyone.",
    },

    // Connected systems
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

    // Models and accounts
    {
        name: "accounts",
        shelf: "models",
        label: "Accounts",
        summary: "Subscriptions this sandbox holds itself, for any provider, with the provider in the address",
        description:
            "One route family for every provider whose credential lives in this daemon's own auth tree — sign in, finish or abandon a sign-in, list what is connected with how full each account's limits were, rename one, disconnect one. The provider is a parameter rather than a group of its own because the operations are the same six for all of them; what differs is each provider's mechanism, which its own module declares. The translator group next door is the other shape of the same idea, for subscriptions a proxy holds and re-serves. No answer here can carry a credential: the account rows have no field one could ride in, and a sign-in's proof never leaves the sandbox.",
    },
    {
        name: "hub",
        shelf: "models",
        label: "Connections hub",
        summary: "Connections kept on the owner's computer, saved from one sandbox and taken into another",
        description:
            "Lists the owner's computers whose keyring can hold connections and every card and model account held here with whether it can go there; saves one to a computer's keyring; and asks the computers for a saved one to use here. Only credentials that do not rotate travel: CLI connector cards, tool servers, model endpoints and static model keys. The person at the computer says yes to every save and every share, and no credential is returned by these routes.",
    },
    {
        name: "translator",
        shelf: "models",
        label: "Routed providers",
        summary: "Subscriptions that run another vendor's model under the Claude Code harness",
        description:
            "The bundled translator runs a non-Claude model on the user's own subscription, so each provider connects by signing in rather than with an API key, and one provider can hold several accounts at once. Two sign-in shapes ride these routes: a code typed on a device page, which finishes by itself, and a redirect whose landing address is handed back.",
    },
    {
        name: "endpoints",
        shelf: "models",
        label: "Endpoints",
        summary: "A model server you configured, and the free trial's allowance",
        description:
            "Every built-in provider's catalogue is one fixed route, because there is one of each. Endpoints are user-created and unbounded, so the id rides in the address and the answer is whatever the configured server says about itself. The trial belongs here because the trial is an endpoint — the one the daemon provisions rather than you.",
    },
    {
        name: "providers",
        shelf: "models",
        label: "Providers",
        summary: "A built-in provider's model catalogue",
        description:
            "One read, for the providers the sandbox ships with. Never empty, and left in the provider's own preference order rather than rearranged.",
    },
    {
        name: "usage",
        shelf: "models",
        label: "Usage",
        summary: "What has been spent, grouped",
        description:
            "One read: the spending record over a range of days, grouped finely enough that every cost screen is a rearrangement of it rather than a second call.",
    },

    // Ship and share
    {
        name: "ci",
        shelf: "ship",
        label: "Pipelines",
        summary: "Continuous integration runs, and asking an agent to fix a failed one",
        description:
            "Read the runs and the jobs inside them, re-run or cancel one, and mark the board read. The interesting one hands a failing run to an agent rather than to you.",
    },
    {
        name: "forge",
        shelf: "ship",
        label: "Issues and pull requests",
        summary: "Read and manage issues and pull requests from connected forges",
        description:
            "List the workspace repositories linked to GitHub or GitLab and read their issues and pull requests. Comment on an item, close or reopen it, or merge a pull request.",
    },
    {
        name: "offload",
        shelf: "ship",
        label: "Offloaded work",
        summary: "Send heavy commands such as tests and typechecks to a runner on one of your machines",
        description:
            "Heavy commands are sorted into kinds (tests, typechecks, verify…), and the owner can send each kind to a runner on one of their machines instead of running it here. The sandbox's own `offload-run` command drives the run: it asks whether the runner can take the work, hands it a snapshot of the code and streams the output back, ending with the exit code and every file the command changed. The rest lists the kinds and the recent runs.",
    },
    {
        name: "public",
        shelf: "ship",
        label: "Outbox",
        summary: "Files published to a public address, with no sign-in",
        description:
            'What the outbox holds and its address. Publishing copies a workspace file or folder in; withdrawing the last one removes the outbox, so its existing always means exactly "something is published". There is no route to read a published file back, because that is what the open address is for.',
    },
    {
        name: "share",
        shelf: "ship",
        label: "Sharing",
        summary: "Conversations published as read-only pages",
        description:
            "What is currently shared, publishing a conversation, re-rendering one from how it stands now, and taking it down. As with the outbox, the page itself is the read.",
    },
    {
        name: "shareLinks",
        shelf: "ship",
        label: "Shared links",
        summary: "Share encrypted copies of files, folders and conversations",
        description:
            "Shared links open while the sandbox is offline. List the links, refresh their contents, change who may open them or when they expire, and revoke them.",
    },
    {
        name: "approvals",
        shelf: "ship",
        label: "Approvals",
        summary: "Things the agent has prepared, waiting for you to say yes",
        description:
            "The owner's side of the queue: posts to publish, actions to carry out. The agent writes the files directly; this is the inbox, the one call that covers approving, editing and retrying, and the deletion that is a rejection.",
    },

    // The sandbox itself
    {
        name: "system",
        shelf: "daemon",
        label: "System",
        summary: "The daemon itself: its identity, its event stream, its terminals, its browsers, its helpers",
        description:
            "The group with the widest job. The identity read is what the daemon says it is, including the routes it implements, which is the one call that tells a newer client what this sandbox can do. The event stream is the sandbox-wide live feed. The rest is the machinery an agent leaves running: terminals and their history, browsers, and the records of helpers it delegated to.",
    },
    {
        name: "deviceBatches",
        shelf: "daemon",
        label: "Device sandbox batches",
        summary: "Start, stop, restart or update several sandboxes on one connected computer",
        description:
            "The daemon runs one batch at a time per computer and reports each sandbox's result as it goes. List running batches or follow a batch from its first result, including for a few minutes after it finishes.",
    },
    {
        name: "browser",
        shelf: "daemon",
        label: "Browser tools",
        summary: "Downloads, file pickers, site permissions and page tools of the sandbox's browser windows",
        description:
            "Everything a browser window does besides its pages. Downloads from every window: fetched to your own computer with a short-lived ticket, saved into the workspace, stopped or removed. Answers to what a page asks for: its file chooser, files dropped onto it, a site's permission. Each site's permissions and stored data in a window's profile. Printing a page to PDF, its source, DevTools, and recording the window as an MP4. All of it is operating the window, so every route is a maintainer's, reads included: a download's name and a site's permissions say where the person has been.",
    },
    {
        name: "bookmarks",
        shelf: "daemon",
        label: "Bookmarks",
        summary: "The bookmarks each of the sandbox's browser profiles keeps",
        description:
            "One tree per profile, read whole: the bookmarks bar and everything else, in the order they were put there. The writes add, rename, move and remove a bookmark or a folder, and every one reaches each open view of that profile at once. Your own window's profile is `_own`. Like the browsers they belong to, these are a maintainer's, and no control token reaches them.",
    },
    {
        name: "activity",
        shelf: "daemon",
        label: "Activity",
        summary: "The audit feed of what the agent did out in the world",
        description:
            "Read-only by design. Entries are written by the sandbox alone and never by a caller, which is the whole reason the record can be trusted.",
    },
    {
        name: "audit",
        shelf: "daemon",
        label: "Audit trail",
        summary: "The tamper-evident record of who did what, its check, its export and its outside copy",
        description:
            "Reading the trail, checking that no entry was changed or removed since it was written, downloading a period of it, and whether the copy kept outside this sandbox is keeping up.",
    },
    {
        name: "compliance",
        shelf: "daemon",
        label: "Data protection",
        summary: "Where data can leave this sandbox, what protects it, and the documents that say so",
        description:
            "Every outbound path as configured right now, with its destination, whether personal data can travel on it and whether the privacy shield covers it; the technical and organisational measures and whether each is in place; a data protection document filled in from this sandbox; and what the public-office preset would change, with a way to apply it.",
    },
    {
        name: "logs",
        shelf: "daemon",
        label: "Logs",
        summary: "The sandbox's durable debug record",
        description: "What log files exist, and a window of one. Captured terminal output, command runs, and the daemon's own log.",
    },
    {
        name: "undertakings",
        shelf: "daemon",
        label: "Long work in progress",
        summary: "Work a client started, kept so a reload or another computer finds it still going",
        description:
            "A client claims a key before long work it drives itself (a runner registration it waits on, a fan-out over your computers), so a second claim of the key is refused or joins the first, and two computers never start the same thing. The claimant reports how far it got, which renews its lease, and settles the record with its answer or refusal; one that stops renewing is released as abandoned. Every window follows the records as they move. Settled records are kept for some minutes. An extension's token reaches only the keys under its own `ext/<publisher.name>/`.",
    },
    {
        name: "push",
        shelf: "daemon",
        label: "Push notifications",
        summary: "So a finished turn can reach you when the tab is closed",
        description:
            "What a device needs in order to subscribe, subscribing and unsubscribing, and a test. The test earns its place because there are four separate places a notification can be lost that nobody can inspect from outside.",
    },
    {
        name: "sandboxMoves",
        shelf: "daemon",
        label: "Moving sandboxes",
        summary: "Carrying a sandbox, whole, to another of your computers",
        description:
            "The plan reads, without stopping anything, what a move would copy, whether it can copy while the sandbox runs and about how long it is offline, or why it cannot happen and which computer's switch or update fixes that. The move carries the workspace, history, Docker data, keys and settings over a channel encrypted end to end, and streams each side's progress to its outcome. Your press is the consent, so no card is raised. A failed move leaves the sandbox where it was, and the old computer keeps a stopped copy for 7 days. Moving the sandbox that answers the call ends the stream at the handover. An evacuation plan also checks the available disk space. The evacuation moves the selected sandboxes one at a time.",
    },
    {
        name: "sandboxBackups",
        shelf: "daemon",
        label: "Sandbox backups",
        summary: "Back up sandboxes to a drive and restore them on another computer",
        description:
            "Back up a computer's sandboxes to a folder, list the backups it holds, and restore a sandbox from one. A passphrase-protected recovery kit carries the keys to another computer. The remaining routes control daily backups and delete a sandbox's backup from the computer's own disk.",
    },
];

/** Tag objects for the OpenAPI document, in the editorial order above. */
export const specTags = (): { name: string; description: string }[] =>
    SPEC_GROUPS.map((group) => ({
        name: group.label,
        description: group.description,
    }));

const byName = new Map(SPEC_GROUPS.map((group) => [group.name, group]));

/** The group a contract key belongs to, or undefined when the contract has grown one nobody has described. */
export const specGroup = (name: string): SpecGroup | undefined => byName.get(name);

/** Each shelf paired with its groups, in reading order: what the reference rail is built from. */
export const specShelves = (): { shelf: SpecShelf; groups: SpecGroup[] }[] =>
    SPEC_SHELVES.map((shelf) => ({ shelf, groups: SPEC_GROUPS.filter((group) => group.shelf === shelf.name) }));
