// The groups of the daemon's surface, hand-written since the contract can't state reading order or audience. Order
// is editorial, not alphabetical; shelves are consecutive runs of it, enforced by spec.test.ts, which also fails a
// contract group missing here or an entry with no routes.

import { CONNECTION_GROUPS } from "./connection-groups.js";
import { SPEC_SHELVES, type SpecShelf } from "./shelves.js";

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
    {
        name: "backlogs",
        shelf: "agents",
        label: "Backlogs",
        summary: "Long lists an agent works through a batch at a time, at the pace you set",
        description:
            "A backlog is a list with a brief: what to do with each item and what counts as done. Agents take a few items at a time, once a day or batch after batch until you say stop, and record what came of each. Reading the lists and their items, making one, adding to it, setting its pace, and answering what an agent asked about an item. Only a person answers a question; a yes goes into the next batch.",
    },
    {
        name: "findings",
        shelf: "agents",
        label: "Findings",
        summary: "The problems found that agents will start on by themselves, and when",
        description:
            "An issue, a vulnerable package or an error in production that nobody has to look at now waits here for one start a night. Reading what waits and when it starts, changing the hour or starting on each as it is found, leaving one out, and starting on all of them now. Whatever is urgent, such as a failed pipeline, is never on this list: an agent was started on it already.",
    },
    {
        name: "blocks",
        shelf: "agents",
        label: "Blocks",
        summary: "Whose input starts no agent, who decided so, and what each block stopped",
        description:
            "An agent that meets spam or an attack flags whoever sent it, and from then on nothing that comes in from them starts an agent by itself: not an issue, a message, a mail, a webhook or a failed run. Reading the blocks and what they stopped, asking whether a block would stop an input, adding one, keeping one past its end and lifting one. An agent's block ends by itself; only a person keeps one or blocks somebody the sandbox never heard from.",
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
        name: "downloads",
        shelf: "workspace",
        label: "Downloads",
        summary: "Everything that arrived in this sandbox, in one list",
        description:
            "What the sandbox's browser downloaded, what you sent here from a computer or another sandbox, and what contacts sent you, newest first and cut to what the caller may read. The one write stops a download still under way or clears a failed one. A finished file belongs to the workspace, or to the message it came with, and is opened there.",
    },
    {
        name: "sends",
        shelf: "workspace",
        label: "Sending files",
        summary: "Send files to this sandbox's downloads, another of your sandboxes, or a contact",
        description:
            "Files of the workspace, of a message or on a connected computer. Starting a send answers at once and the sandbox carries the bytes, so the list is where to see how far each one is; those that ended stay on it for half an hour. Stopping one drops what had not landed yet. These are a person's own presses, so an access token cannot make them.",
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
        name: "members",
        shelf: "workspace",
        label: "People",
        summary: "Who besides the owner may reach this sandbox, and what each may do",
        description:
            "One row per person: the tier their access makes, the folders they are kept to, and what their agents may use. Whoever runs people and access grants and revokes; anyone may read their own access, give it up, or ask for more.",
    },
    {
        name: "accessProfiles",
        shelf: "workspace",
        label: "Access profiles",
        summary: "Named sets of what a holder may reach, shared by people and services",
        description:
            "A profile names the folders, connections, secrets, AI accounts and tools its holders reach, so a team or a service is pointed at one answer rather than given its own copy. A maintainer reads them; both writes are the sandbox owner's, since editing one changes what everybody holding it may do and closes their open connections. A profile anyone or anything still holds cannot be deleted.",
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
        name: "notes",
        shelf: "kit",
        label: "Notes",
        summary: "The notes agents look up, and which conversations opened them",
        description:
            "One read: the notes each installed extension keeps, by folder, with how many conversations opened each and how long an unopened one stays before it is moved to the trash. A note is a workspace file, so writing, keeping and deleting one are the workspace's own routes.",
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
        name: "manage",
        shelf: "kit",
        label: "Managing the sandbox",
        summary: "What an agent may do of what you do in the editor",
        description:
            "Most of what the editor's buttons do, an agent may ask for: a runner added, a conversation's work landed, an extension updated. This is the list of those actions, each with what it takes and what it waits for. The guardrail for managing the sandbox decides most of them; a few ask a person every time. The actions themselves are the routes the buttons already call, and a call an agent makes to one waits there for its answer.",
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

    ...CONNECTION_GROUPS,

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
        summary: "A model server you configured",
        description:
            "Every built-in provider's catalogue is one fixed route, because there is one of each. Endpoints are user-created and unbounded, so the id rides in the address and the answer is whatever the configured server says about itself.",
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
        summary: "A conversation's turns to pick from, and older editors' way to share one",
        description:
            "Lists a conversation's turns, to share some of them. The rest shares one from this sandbox's own address in the words of older editors; Shared links does all of it and more.",
    },
    {
        name: "shareLinks",
        shelf: "ship",
        label: "Shared links",
        summary: "Share encrypted copies of files, folders and conversations",
        description:
            "A link the platform keeps opens while the sandbox is offline; one the sandbox keeps opens while it runs. List the links, refresh their contents, change who may open them or when they expire, and revoke them.",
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
        name: "engines",
        shelf: "daemon",
        label: "Agent engines",
        summary: "Which version of each agent engine runs here, and moving it",
        description:
            "The engines are the programs that run a conversation: Claude Code, Codex and the rest. Each comes with the sandbox's image, and a newer version can be installed over it without a rebuild. A channel says where versions come from, and the version before an update is kept to go back to.",
    },
    {
        name: "environment",
        shelf: "daemon",
        label: "The sandbox's image",
        summary: "What is installed here, what an agent proposed adding, and the rebuild that adds it",
        description:
            "A sandbox is built from an image, and an agent that needs a tool proposes the step that installs it. A person approves or declines the proposal; the next rebuild builds what was approved, on the computer the sandbox runs on, and can wait until no agent is working.",
    },
    {
        name: "passkeys",
        shelf: "daemon",
        label: "Passkeys",
        summary: "The passkeys that open this sandbox, and whether one is required",
        description:
            "Anyone who can sign in may add a passkey of their own. The owner can require one to open the sandbox, which signs out every browser that has not proved one, and is given one-time recovery codes in case the passkeys are lost. Signing in with a passkey happens before there is a session and so is not here.",
    },
    {
        name: "signIn",
        shelf: "daemon",
        label: "Signed-in browsers",
        summary: "Sign out every browser at once",
        description:
            "One write. It ends every browser session this sandbox has given out, the caller's included, so each has to sign in again. Access tokens and paired machines keep working.",
    },
    {
        name: "controlTokens",
        shelf: "daemon",
        label: "Access tokens",
        summary: "The tokens programs use to call this sandbox, minted and revoked",
        description:
            "A program calls the sandbox with a token rather than a person's session. Each has a scope that bounds what it may do and can be made to act as a service. The token itself is shown once, when it is minted; the list only names them. Revoking one takes effect on its next call.",
    },
    {
        name: "speech",
        shelf: "daemon",
        label: "Speech",
        summary: "Whether speech can be heard here yet, the voices it can speak with, and wake words",
        description:
            "Dictation and spoken answers run on models kept inside the sandbox. These routes say how far a model has got, start loading it ahead of the first phrase, list the voices, and settle which of several listening devices answers a wake word. The audio itself is not here: those routes carry sound and sit outside this contract.",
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
        name: "phoneRules",
        shelf: "daemon",
        label: "Phone rules",
        summary: "What a managed phone is held to, what it reports, and time asked for or given on it",
        description:
            "Each phone's rules and signals, readable by whoever manages the phone and whoever carries it. Asking for more time is open to both: it is given at once when it fits what the manager lets an agent give in a day, and otherwise waits for the manager's answer. Changing the rules, closing apps for a while and reading the recovery code that releases the phone from its own screen need a maintainer.",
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
        name: "secondHost",
        shelf: "daemon",
        label: "A second computer",
        summary: "Name the computer that takes this sandbox over when the one it runs on is lost",
        description:
            "Naming one hands it the key of this sandbox's backups, sealed so that only that computer opens it, and the place they are kept. From then on it asks the platform whether you pressed to take over; nothing takes over by itself. A computer that cannot read the backups yet is named all the same, and the answer says why it cannot.",
    },
    {
        name: "sandboxBackups",
        shelf: "daemon",
        label: "Sandbox backups",
        summary: "Back up sandboxes to a drive and restore them on another computer",
        description:
            "Back up a computer's sandboxes to a folder, list the backups it holds, and restore a sandbox from one. A passphrase-protected recovery kit carries the keys to another computer. The remaining routes control daily backups and delete a sandbox's backup from the computer's own disk.",
    },
    {
        name: "bundles",
        shelf: "daemon",
        label: "Exports",
        summary: "Pack this sandbox into one file, and download it",
        description:
            "An export holds the workspace and its history, for moving the sandbox somewhere else or keeping a copy. It is packed on the sandbox and stays there until it is deleted. The credentials are left out unless you ask for them.",
    },
    {
        name: "definition",
        shelf: "daemon",
        label: "Sandbox definition",
        summary: "This sandbox written down as a file another can be made from",
        description:
            "The definition is a sandbox.toml: the repositories, the steps added to the image, the settings and the names of what is connected, never a secret. It names where the workspace itself is kept, so publishing the workspace to a git remote is here too.",
    },
    {
        name: "copies",
        shelf: "daemon",
        label: "Copying between sandboxes",
        summary: "Make this sandbox more like another of yours",
        description:
            "Apps with their sign-ins, files, repositories, connections, skills, settings: anything one of your sandboxes has can be copied to another, all of it or one thing. The sandbox copied from makes an offer only the receiving one can use, the receiving one compares it with what it has, and you pick. The two go their own ways afterwards.",
    },
    {
        name: "arrivals",
        shelf: "daemon",
        label: "Moving in",
        summary: "Bring an assistant or model API keys over from another computer",
        description:
            "Everything that arrives is read into a plan first: what it would add, change or skip. You tick what you want and apply the plan by its token. Model API keys that tools on your computers already hold can be connected the same way, and are never shown.",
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
