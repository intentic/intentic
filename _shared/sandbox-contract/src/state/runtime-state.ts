// Twin of workspace-state.ts for state with no file to watch: tmux sessions, dev-server panels, sockets, browsers,
// spawned children. The daemon pushes a domain on the existing stream instead of the browser polling; keeping the
// mapping here only prevents drift. A key belongs to whoever queries it, so one entry can refresh several surfaces.

// A segment per level, so a binding can name a nested key, not only a top-level one: the review's key is
// ["git","changes"], distinct from the commit log's ["git","log"].
export type QueryKeyPath = readonly string[];

export interface RuntimeDomainBinding {
    // What moved, in the daemon's words; wire data riding the runtimeChanged frame.
    readonly domain: string;
    // Reaches only queries something is observing, so pushing a domain eagerly costs unwatched tabs nothing.
    readonly invalidates: readonly QueryKeyPath[];
}

// Declared `as const` so domain names survive as literal types (RuntimeDomain below).
const RUNTIME_DOMAINS = [
    // Every attachable tmux session: the tab strip, activity badge and process rows; sampled once, daemon-side.
    { domain: "terminals", invalidates: [["terminals"]] },

    // A dev server's state (running, healthy, preview URL); apps shares it, same underlying managed-process fact.
    { domain: "panels", invalidates: [["panels"], ["apps"]] },

    // Every listening socket and which are forwarded publicly; only the LISTEN set is sampled cheaply.
    { domain: "ports", invalidates: [["ports"]] },

    // The agent's Chromiums and open pages, daemon-held, minted from its own browser tool-call hooks.
    { domain: "browsers", invalidates: [["browsers"]] },

    // A browser profile's bookmarks: added, renamed, moved or removed from any window (browser/bookmarks/), which every
    // address bar's star, bookmarks bar and manager reads.
    { domain: "bookmarks", invalidates: [["bookmarks"]] },

    // The sandbox's own desktop: up, and how many windows are open on it, watched off its window manager's client list.
    { domain: "desktop", invalidates: [["desktop"]] },

    // A connection's status as its last probe found it: pushed when a probe behind a served answer finds another one, and
    // when a browser sign-in is saved or cleared, which is what moves an account's card off "log in".
    { domain: "capabilities", invalidates: [["capabilities"]] },

    // Daemon-held; changes continuously (tokens, tool uses), so it's rate-limited rather than pushed per mutation.
    { domain: "subagents", invalidates: [["subagents"]] },

    // Machines on the other end of a socket (devices, browsers, phones, runners); "online" is the socket itself, never
    // sampled. hosts/webext/phones land on capabilities since a pairing card's state is literally the hub's online answer,
    // and each on the roster its dialogs and rows read (`hosts`, `webext`, `phones`; the editor's PAIRED_* families).
    // `hosts` also carries a desktop-sync enrollment made or revoked, which is what moves `sync-health` (GET /system/sync).
    { domain: "hosts", invalidates: [["capabilities"], ["devices"], ["hosts"], ["sync-health"]] },
    // A machine's reading landing with news: its first, a change in whether it answers or in the containers it holds, or
    // one saying anything new in place of a copy old enough to read as quiet (hosts/device-listing.ts). Only the Devices read moves with it: it
    // rode `hosts` until 2026-11-06, which re-read the capability list, the rosters and the sync state in every window too.
    { domain: "devices", invalidates: [["devices"]] },
    { domain: "webext", invalidates: [["capabilities"], ["webext"]] },
    { domain: "phones", invalidates: [["capabilities"], ["phones"]] },
    { domain: "runners", invalidates: [["runners"]] },

    // Watched because rows act on their own while nobody's watching (coming due, a turn writing back).
    { domain: "approvals", invalidates: [["approvals"]] },

    // A batch list whose driving session starts or stops or holds (limit, outage) without the ledger file being rewritten: web and native backlog cards read one standing.
    { domain: "backlogs", invalidates: [["backlogs"]] },

    // Landed commit subjects and tracked writers' start and finish can follow the roster change.
    { domain: "landings", invalidates: [["git", "changes"]] },

    // A pipeline run or one of its jobs moved: every webhook delivery, in flight or ended (2026-10-20), or the REST poll
    // for a repo with no hook. The board's own poll is the freshness floor, not the answer: somebody watching a run
    // must not wait out a poll interval. Runs only: the frame doesn't name which run moved, and re-reading every open
    // row's job graph would cost a vendor call per row. An open in-flight row re-reads its own graph when the board's
    // runs land (useRunJobs.ts); the daemon's CI-shaped watches recheck on it too (watchers.ts).
    { domain: "ci", invalidates: [["ci-runs"]] },

    // An engine install starting or ending, whoever started it; the card's only feed, since a read costs registry calls.
    { domain: "engines", invalidates: [["engines"]] },

    // The audit log grew or a gateway's status moved or aged out; the log lives outside /work, so no file push carries it.
    { domain: "activity", invalidates: [["activity"], ["activity-status"]] },

    // An automatic update started waiting, changed what it waits on, began counting down or handed itself to the
    // machine: what every page needs to hear before the sandbox goes quiet under it, wherever the reader is.
    { domain: "update", invalidates: [["update"]] },
    // (2026-12-16) What the machine says of this sandbox's next update moved: a download started, went on to its next step
    // or ended (`ic` wrote, removed or stopped refreshing update-preparing.json), one was staged or given up on, or the
    // owner skipped a release. /info carries all of it; the download's percent within a step is not pushed, so only an
    // update card drawing the bar reads it on a timer. A daemon that names this domain is one a window need not poll
    // to hear a download start (update cards before it re-read every half minute).
    { domain: "update-download", invalidates: [["update"]] },

    // The disk watch's level moved or it removed build output to make room (system/resources/storage/disk-pressure.ts):
    // the attention row and the Storage card read it, and no file under /work changes when the history volume fills.
    { domain: "disk", invalidates: [["disk"]] },

    // A standing yes written or taken back outside a need's answer: a permission card's pass, a release, a purge. They
    // live under the auth root, which no file push watches, and the Allowed list must move with the card that wrote one.
    // A workspace extension's approval is one of them, so the extensions list (and the editor's extension host, which
    // loads what it lets run) moves with it too.
    { domain: "grants", invalidates: [["grants"], ["extensions"]] },

    // Somebody asked the owner for more access, or a request was answered (auth/members/access-requests.ts): the owner's
    // list beside the roster moves, and so does the asker's own "asked" (GET /members/self). Like grants, they live under
    // a root no file push watches.
    { domain: "access-requests", invalidates: [["access-requests"], ["members-self"]] },

    // A message between this sandbox and a contact moved: one arrived, one sent was filed, delivered, refused or read on
    // the far side, a thread was read or removed, a contact changed, or anything else a contact sent was taken (a task, a
    // receipt), or a chat began or stopped following one. All of it lives in s2s.db and the contacts file under /history, which no file push watches, so the
    // Contacts page and its badge heard of it only on their next poll, up to a minute late (2026-12-07). The frame carries
    // no words or names: each window reads back only the threads, contacts and tasks it may see.
    { domain: "messages", invalidates: [["s2s-threads"], ["s2s-thread"], ["s2s-outbox"], ["s2s-contacts"], ["s2s-tasks"], ["s2s-follows"]] },

    // A file on its way into `downloads/`, or one that landed there (workspace/downloads/landing.ts), and how far a person's
    // sends are (sends/jobs.ts). The folder ignores itself, so the file push may not name it.
    { domain: "downloads", invalidates: [["downloads"], ["sends"]] },

    // A contact began or stopped writing to this sandbox (s2s/messages/typing.ts): a list of contact ids held in memory, apart
    // from the threads, which reading again every few seconds of somebody's typing would be for nothing.
    { domain: "typing", invalidates: [["s2s-typing"]] },

    // A call began to ring here, was answered, declined or ended, or somebody joined or left one (s2s/live/): held in memory
    // like who is writing. A window in the call itself is streamed it (liveCalls.watch) and waits for no read.
    { domain: "live-calls", invalidates: [["s2s-live-calls"]] },

    // Somebody's composer draft was written, cleared or sent. The frame names no conversation and carries no words, since
    // every member hears it: each window reads back its own caller's drafts (agents.drafts). The key is the editor's draft
    // store's, which reads them back itself rather than through a cached query (models/conversations/drafts/).
    { domain: "drafts", invalidates: [["drafts"]] },

    // The pushes below replaced an editor timer each (2026-12-07): every one is state the daemon itself moves, which a
    // page used to ask about every few seconds while it waited.

    // An environment export starting, landing or failing (portability/exports.ts): the export card's list, under /history.
    { domain: "bundles", invalidates: [["bundle-exports"]] },

    // A model connection's tool-call test starting or landing its verdict (endpoints/endpoint-tool-calls.ts).
    { domain: "endpoints", invalidates: [["endpoint-tool-calls"]] },

    // Local model weights moving, a speech model's among them: a download's bytes (folded by the feed's window), its end,
    // a delete.
    { domain: "local-models", invalidates: [["local-model-fit"], ["speech-models"]] },

    // A credential ask raised to the owner's computers, or answered there (secrets/device/keyring-needs.ts): the waiting
    // list Secrets draws, kept under the auth root no file push watches.
    { domain: "keyring-needs", invalidates: [["secrets-wants"]] },

    // This sandbox's listing heard back from the platform's directory (s2s/directory/directory-listing.ts).
    { domain: "directory", invalidates: [["s2s-listing"]] },

    // A desktop sync agent filed a report (POST /system/sync/report), the only way "its watcher stopped" is learned.
    { domain: "sync", invalidates: [["sync-health"]] },

    // A git command run (a push, a stage-all or commit-all) moved: started, a phase passed, settled. No cached read: the
    // page following one waits on this frame instead of asking every half second (policy/command-run.ts `changed`).
    { domain: "git-runs", invalidates: [["git-runs"]] },

    // Whether the work is backed up moved (git/remote/backup/backup-status.ts): a push started or settled, versions began waiting,
    // a problem was met, handed to an agent or cleared. The restore points, the attention list and `backup status` read it.
    { domain: "backup", invalidates: [["git-backup"]] },

    // GPU work paused after a GPU reset on the computer this sandbox runs on, or resumed: read with the settings
    // (`gpu.pausedFor`), kept on the history volume no file push watches.
    { domain: "gpu-pause", invalidates: [["settings"]] },

    // A step a person promised for later, held by the sandbox, moved: a commit queued on its message or a conflict fix
    // queued on a turn was pressed, taken back, made, or withdrawn (schemas/git/queued-commit.ts, schemas/queued-fix.ts).
    // Every window draws "Queued" from it and hears how it ended, wherever its reader is.
    { domain: "intents", invalidates: [["intents"]] },

    // A rebuild or a checkout's swap waiting for the agents to go idle moved on (hosts/idle/): handed to the device, let
    // through, failed, withdrawn. /environment carries it; the agents it still waits on ride the roster's own frames.
    // /environment/contents too: a tool found to have come, gone or changed version since its page was last read.
    { domain: "environment", invalidates: [["environment"], ["environment-contents"]] },
    // An app installed, removed, started or stopped, or an install moving (native-apps): the Apps view's docks and Get apps.
    { domain: "apps", invalidates: [["native-apps"]] },
    // What is being copied here from another sandbox (copies/): a plan read or measured, a job's items moving.
    { domain: "copies", invalidates: [["copies"]] },

    // A conversation opened or wrote a note agents look up, or one nobody opened left (notes/): the count is the daemon's own,
    // on the history volume. A change to a note's file is the workspace watcher's to say.
    { domain: "notes", invalidates: [["notes"]] },

    // Long work a client started moved (schemas/undertakings.ts): claimed, reported, settled, or abandoned by a claimant
    // that stopped renewing. No cached read: the editor's operations ledger follows each record it shows on this frame,
    // which is how a reload, another window or another computer sees a run still going and hears how it ended.
    { domain: "undertakings", invalidates: [["undertakings"]] },

    // Something the "Needs you" list stands on moved (GET /system/needs-you): the daemon knows which of the domains above,
    // the files and the refs those are (system/needs-you/needs-you-push.ts), so a window or a phone drawing the list
    // listens to this one alone.
    { domain: "needs-you", invalidates: [["needs-you"]] },

    // An alert was raised, answered, ran out of time or heard what came of it (alerts/alerts-store.ts): in memory, worth a
    // person's hand for minutes, so a window must draw it the moment it stands and drop it the moment it does not.
    { domain: "alerts", invalidates: [["alerts"]] },

    // A block was made, kept, lifted or ended, or stopped something (blocks/blocks-service.ts): the Blocked list, and the
    // mark on what it stopped.
    { domain: "blocks", invalidates: [["blocks"]] },

    // What waits for the night's agents moved: a source said what it is owed, one was left out, the hour came
    // (extensions/problems/findings-night.ts).
    { domain: "findings", invalidates: [["findings"]] },

    // The organisation's policy moved (org/org-policy.ts): a rule its admins changed, a section they opened for a while and
    // the moment it closes again, an answer to something asked. Held under the auth root, which no file push watches.
    { domain: "org-policy", invalidates: [["org-policy"]] },
] as const satisfies readonly RuntimeDomainBinding[];

export const RUNTIME_DOMAIN_BINDINGS: readonly RuntimeDomainBinding[] = RUNTIME_DOMAINS;

// Every declared domain as a type, so a rename is a compile error rather than a silently dropped frame.
export type RuntimeDomain = (typeof RUNTIME_DOMAINS)[number]["domain"];

// Dedupes by joined segments: two domains can feed the same key, but each path is its own array so a Set won't catch
// it. Exact, since a segment is always this file's own identifier, never a caller's string.
const dedupe = (keys: readonly QueryKeyPath[]): readonly QueryKeyPath[] => [...new Map(keys.map((key) => [key.join(`/`), key])).values()];

// The query keys a pushed domain set makes stale, deduped; called by the browser's /events handler so daemon and
// browser share one table. An unknown domain is dropped rather than throwing, for forward compatibility.
export const staleRuntimeQueryKeys = (domains: readonly string[]): readonly QueryKeyPath[] =>
    dedupe(RUNTIME_DOMAIN_BINDINGS.filter((binding) => domains.includes(binding.domain)).flatMap((binding) => binding.invalidates));
