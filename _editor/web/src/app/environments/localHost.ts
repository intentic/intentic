import type { User } from "@intentic/api-contract";
import type { ViewBadge } from "@intentic/extension-api";
import type { Component, Ref } from "vue";
import type { DesktopPresence } from "./presence/desktopPresence";
import { askLocalApp } from "./local";
import type { LocalDeviceAccount } from "./localHost/localAccountAnswers";
import type { LocalAgentsHost } from "./localHost/localAgentsHost";
import type { LocalBrowserHost } from "./localHost/localBrowserHost";
import type { LocalRepairHost } from "./localHost/localRepairHost";
import type { LocalTerminalsHost } from "./localHost/localTerminalsHost";
import type { LocalNewSandboxHost, LocalProcessesHost } from "./processes/localProcessHost";

// THE APP'S HALF OF A LOCAL WINDOW'S SHELL. The editor draws the shell around a folder of this computer (local/LocalShell.vue):
// its rail, its Files view, the place chip and the way to agents. What only the desktop app can answer comes from here:
// the folders and documents this computer has opened, pointing the window at another folder, whether this install has an
// account, who the workspace last said is signed in and which sandboxes it listed, the account itself (asked of the
// platform by the app, with the session the workspace signed in with, which this page never holds), and the views the
// app adds to the rail (This device, titled This computer). The app installs its host on the window before the
// editor's modules run (`__INTENTIC_LOCAL_HOST__`, _editor/desktop-app/src/host.ts), so it is there when the router
// builds its routes. A window without one (a dev server, a test) gets `LINK_HOST`: what any local window can ask by link.

/**
 * Whose a folder's sandbox is, as the app can tell from who is signed in (its project.rs `holder`): the signed-in
 * account's (or one shared with it), another account's, which this account cannot open, or nobody's to say while
 * nobody is signed in.
 */
export type LocalSandboxHolder = `mine` | `other` | `signedOut`;

/** A folder or a document of this computer the app remembers opening, newest first (the app's state.rs `RecentView`). */
export interface LocalPlace {
    readonly path: string;
    readonly folder: boolean;
    /** When it was last opened: Unix seconds, epoch ms or an ISO instant, as the app kept it. */
    readonly openedAt: number | string;
    /** Still there when the list was read: one that has moved is drawn as moved, and opens nothing. */
    readonly exists: boolean;
    /** It has a sandbox of its own, kept in sync with it (the app's projects.json). */
    readonly sandbox: boolean;
    /** Whose that sandbox is; absent from an older app, read as the signed-in account's. */
    readonly holder?: LocalSandboxHolder;
    /** The account it belongs to, when that is another one the app has seen list it. */
    readonly owner?: string;
}

/** What this install knows that the shell draws differently by. */
export interface LocalFacts {
    /** A sign-in has completed here, or the workspace was shown: the way to agents is the workspace, not a sign-in. */
    readonly accountSeen: boolean;
    /** The folder the app opens its main window on when nothing else is asked for (`~/intentic/local` at first). */
    readonly homeFolder: string;
}

/**
 * A subscription some AI tool on this computer is signed in to (the app's found.rs `FoundProvider`): named by who it is
 * for, never by a token. The sandbox signs in to it on its own (Connect), so the tool here keeps its login.
 */
export interface LocalFoundProvider {
    /** The sandbox's id for it (`claude`, `codex`, `gemini`, `grok`, `kimi`, `devin`), as `PROVIDER_SPECS` names them. */
    readonly provider: string;
    /** The tools it was found signed in through: `claude-code`, `codex`, `gemini-cli`, `opencode`, `hermes`, `openclaw`, `devin`. */
    readonly tools: readonly string[];
    readonly email: string | null;
    /** The plan as the tool recorded it (`max`, `team`, `plus`…). */
    readonly plan: string | null;
    /** The WSL distro it was found in, when it was found nowhere else. */
    readonly wsl: string | null;
}

/** A folder some AI tool or editor on this computer worked in, from that tool's own history (found.rs `FoundProject`). */
export interface LocalFoundProject {
    /** Where this computer opens it (`\\wsl.localhost\<distro>\…` for a distro's): what `point` takes. */
    readonly path: string;
    /** How the tools spelled it: the Linux path for a distro's, otherwise `path`. */
    readonly shown: string;
    readonly name: string;
    /** The histories that named it: `claude-code`, `codex`, `vscode`, `cursor`, `vscodium`, `windsurf`, `jetbrains`. */
    readonly sources: readonly string[];
    /** Unix seconds of the newest use any of them recorded. */
    readonly lastActive: number | null;
    readonly wsl: string | null;
    readonly git: boolean;
    /** It has a sandbox of its own already (the app's projects.json). */
    readonly sandbox: boolean;
    /** Whose that sandbox is, as for `LocalPlace`. */
    readonly holder?: LocalSandboxHolder;
    readonly owner?: string;
}

/** What this computer's own tools say. Read on this computer and never sent anywhere. */
export interface LocalFound {
    readonly providers: readonly LocalFoundProvider[];
    readonly projects: readonly LocalFoundProject[];
}

export const NOTHING_FOUND: LocalFound = { providers: [], projects: [] };

/** A sandbox of the account, as the workspace's switcher last listed it (the app's setup_link.rs `RosterEntry`). */
export interface LocalSandbox {
    readonly id: string;
    readonly name: string;
    /** Where it runs, as the workspace's switcher marked it: a placement kind, read by placement.ts `placementOfKind`. */
    readonly place: string;
    /** Somebody else's sandbox, shared with this account. */
    readonly shared: boolean;
    /** Its logo as a small `data:image/` URL, when the workspace sent one (desktopRoster.ts `DesktopRosterEntry`). */
    readonly image?: string;
}

/** Who is signed in to the workspace, as it last told the app (the app's setup_link.rs `RosterAccount`). */
export interface LocalAccount {
    readonly email: string;
    readonly name?: string;
    /** An https address; an uploaded avatar does not ride along. */
    readonly image?: string;
}

/** What the workspace last told the app about its account: who is signed in, and its sandboxes in the switcher's order. */
export interface LocalRoster {
    readonly account: LocalAccount | null;
    readonly sandboxes: readonly LocalSandbox[];
}

/** A view the app adds to the local shell: a rail tile and the route it opens (This device, in the desktop app). */
export interface LocalView {
    /** The route's path under the shell, without its slash (`device`), which is also the route's name. */
    readonly path: string;
    /** The section its tile is drawn and ranked as (`devices`: the kit's glyph for this computer, `sectionIcon`). */
    readonly section: string;
    /** Its name on the rail and in the window, asked for when drawn so it follows the reader's language. */
    readonly title: () => string;
    /** Its screen, fetched the first time it is opened (the router wraps it as every in-shell view is, `asyncView`). */
    readonly load: () => Promise<{ readonly default: Component }>;
    /** What its tile carries (a setup running here, an update waiting), when it carries anything. */
    readonly badge?: Readonly<Ref<ViewBadge | undefined>>;
    /**
     * This computer's own page: opened by the rail's top tile, This computer's logo, as a sandbox's logo opens its
     * assistant, so it has no tile of its own and its badge is worn on the logo (SandboxSwitcher.vue). One view at most.
     */
    readonly logo?: boolean;
    /**
     * False for a view that is routed but has no rail tile, opened from where it is needed. Drawn when absent.
     * A ref for a tile that comes and goes (Passwords, on the rail once this computer has it set up); a view the reader
     * is on keeps its tile either way.
     */
    readonly inRail?: boolean | Readonly<Ref<boolean>>;
}

/* FIRST RUN (2026-10-09): what a new computer needs before agents can run on it, answered by the app (the read-only
   `ic docker prepare --dry-run`, the download it starts at first launch, the PC's own setup) and drawn by the app's
   own This computer view (its src/device/pcSetup/PcSetupCard.vue; the local shell's Agents view until 2026-10-12). The
   PC's own setup (WSL, the container engine) needs no account: it runs on the reader's one "Set up this PC". A folder's
   sandbox is made once someone is signed in (LocalSetupState). The first task is written while the PC is set up, kept on
   disk by the app so a restart keeps it, and sent once its folder's own sandbox has the folder in. */

/** One line of the check of this PC: already fine, done by Intentic, the reader's to do, or impossible here. */
export interface LocalCheckRow {
    /** The requirement's id as `ic docker prepare` names it (`wsl-features`, `virtualization`, `memory`…). */
    readonly id: string;
    readonly state: `met` | `ours` | `yours` | `blocked`;
    /** The line in the reader's words, as the app wrote it. */
    readonly label: string;
    readonly detail: string | undefined;
    /** Windows asks for permission to do it. */
    readonly admin: boolean;
}

/** What the read-only check of this PC found, before anything was asked or changed. */
export interface LocalPcCheck {
    /** `ready`: agents can run here now; `needsSetup`: Intentic can get it ready; `cantRun`: no sandbox can run here. */
    readonly state: `checking` | `ready` | `needsSetup` | `cantRun` | `unknown`;
    readonly rows: readonly LocalCheckRow[];
    /** The machine in one line (`Windows 11, 16 GB memory, 214 GB free`), when the check could say. */
    readonly machine: string | undefined;
    /** Getting it ready needs a Windows restart. */
    readonly restart: boolean;
    /** Windows asks for permission once. */
    readonly admin: boolean;
    /** Everything getting it ready downloads, the sandbox's image included. */
    readonly downloadBytes: number;
    /** A rough estimate of the whole setup, the restart left out. */
    readonly minutes: number;
    /** The container engine the sandbox runs on here. */
    readonly engine: `dockerDesktop` | `intentic` | `native` | undefined;
}

/** The download of what agents need: started on an unmetered connection once someone is signed in or this PC's setup is asked for; `idle` until then. */
export interface LocalPrefetch {
    /** `yielded`: stepped aside while a sandbox's setup downloads the image itself; `skipped`: there was nothing to fetch. */
    readonly state: `idle` | `running` | `paused` | `metered` | `yielded` | `done` | `skipped` | `failed`;
    readonly done: number;
    readonly total: number;
    /** Failed: the last thing it said about why, with no path in it. */
    readonly reason?: string;
    /** Failed, and about to try once more by itself. */
    readonly retrying?: boolean;
}

/** How the move of this PC's sandboxes to another engine stands, as ic's `intentic-move:` lines say it. */
export interface LocalPcMove {
    /** The sandbox in hand, and which of how many (from 0). */
    readonly slug?: string;
    readonly index?: number;
    readonly count?: number;
    /** ic's step: `source` (Docker Desktop starting) or `engine` before any sandbox, then `begin`, `stopping`, `image`,
     *  `volume`, `starting` and `moved` for each one. */
    readonly step?: string;
    /** The copy under way: bytes so far, and of how many (ic's estimate, for an image). */
    readonly done?: number;
    readonly total?: number;
}

/** Which requirement a running setup is on, and how it stands. */
export interface LocalPcSetupRow {
    /** The requirement (ic's row id), said in the reader's words; ic's own sentence for it is the setup's `step`. */
    readonly row?: string;
    /** A later sentence of ic's about that row than the one it opened with: a wait counting down, a window to look for. */
    readonly reading?: string;
    /** While the row is the move of this PC's sandboxes: from the row's start, `{}` until ic says more. */
    readonly moving?: LocalPcMove;
}

/** The PC's own setup (WSL, the container engine), started by the reader's "Set up this PC", with or without an account. */
export type LocalPcSetup =
    | { readonly state: `idle` }
    | ({
          readonly state: `running`;
          readonly step: string | undefined;
          readonly percent: number;
          readonly needsYou?: boolean;
          /** It has said nothing for this many minutes (twenty or more): it may be stuck, or waiting on a window. */
          readonly quietMinutes?: number;
      } & LocalPcSetupRow)
    | { readonly state: `waiting`; readonly for: `admin` | `restart` | `signOut`; readonly restartAt?: number }
    | { readonly state: `ready` }
    | { readonly state: `failed`; readonly reason: string };

/** The first task, written while the PC is set up. */
export interface LocalFirstTask {
    /** The folder it works on, as the reader picked it. */
    readonly folder: string;
    readonly text: string;
    readonly queuedAt: number;
    readonly state: `queued` | `sending` | `sent` | `failed`;
    readonly reason: string | undefined;
}

/** When to restart, while the PC's setup waits for one. `later` leaves it to the next time Windows starts. */
export type LocalRestartWhen = `now` | `in10Minutes` | `later`;

export interface LocalOnboardingHost {
    readonly check: Readonly<Ref<LocalPcCheck | undefined>>;
    readonly prefetch: Readonly<Ref<LocalPrefetch | undefined>>;
    readonly setup: Readonly<Ref<LocalPcSetup>>;
    readonly firstTask: Readonly<Ref<LocalFirstTask | undefined>>;
    /** The check again, after the reader changed something (a firmware setting, freed disk space). */
    recheck(): Promise<void>;
    /** "Set up this PC": the reader's one consent. Windows asks for permission once; a restart is asked for on its own. */
    setUp(): Promise<void>;
    pause(paused: boolean): Promise<void>;
    /** The download again, after it stopped. */
    retryPrefetch?(): Promise<void>;
    /** Stop a setup that has gone quiet, and start it again. */
    setUpAgain?(): Promise<void>;
    /** The setup's log, shown in the file manager. */
    showSetupLog?(): Promise<void>;
    restart(when: LocalRestartWhen): Promise<void>;
    /** Sign out of Windows now, for a setup that asked for it; the app resumes the setup at the next sign-in. */
    signOut?(): Promise<void>;
    /** The system's folder dialog for the first task's folder: undefined when nothing was chosen. */
    pickFolder(): Promise<string | undefined>;
    queueFirstTask(task: { readonly folder: string; readonly text: string }): Promise<void>;
    clearFirstTask(): Promise<void>;
    /** A machine we host instead, for a PC that cannot run a sandbox: the workspace's setup, after sign-in. */
    useCloud(): Promise<void>;
    /** A product event, sent as the app sends its own: outcomes, ids and timings only, never a task's text or a path. */
    track(event: string, properties?: Readonly<Record<string, string | number | boolean>>): void;
}

/* THE FIRST TASK'S WAY INTO THE WORKSPACE: once the task's folder is in its own sandbox, the app
   opens the workspace on the folder's project with `?task=<base64url(JSON LocalTaskHandoff)>`. The workspace starts one
   new chat with the text, sends it once (the id is remembered, so a reload sends nothing twice), takes the query off
   the address, and tells the app with `intentic://first-task?do=sent&id=<id>`, or `do=failed&id=<id>&reason=<text>`. */
export const TASK_QUERY = `task`;

export interface LocalTaskHandoff {
    readonly v: 1;
    readonly id: string;
    readonly text: string;
}

/* A FOLDER'S WAY TO AN AGENT: "Work on this with an agent" asks the app on the folder's own page for it
   (local/setup/LocalSandboxSetup.vue), and the folder gets a sandbox of its own, which the app makes on the press (its
   folder_setup.rs), one setup at a time on this computer, and follows until the folder's first copy is in. Nothing waits
   on it: the page, its tile on the rail and the folder's own button say how far it is. A folder that already has a
   sandbox keeps opening that one. The folder is never named here: the app always means the window's own (its
   project.rs). (2026-10-21: every folder used to go into one sandbox the app kept for the whole computer.) */

/** Why a folder cannot have a sandbox, by kind, drawn in the reader's words (local/projectWords.ts). */
export type LocalProjectRefusal =
    { readonly kind: `disk` | `home` | `holdsHome` | `homes` | `aHome` | `system` } | { readonly kind: `inside` | `around`; readonly other: string };

/** What to beware of before a folder gets its sandbox. */
export type LocalProjectCaution = { readonly kind: `synced`; readonly service: string };

/** Why Docker is in the way of a folder's sandbox. */
export type LocalDockerReason = `notInstalled` | `notRunning` | `notAllowed`;

/**
 * Where this window's folder stands on its way to a sandbox of its own: in line (behind another folder's setup when one
 * goes first), nobody signed in yet, signed in moments ago in the browser with the account still on its way, Docker in
 * the way (never started for the reader), being made (its setup's running phase, the app's setupPlan.ts ids, and how
 * far), stopped on a question (`needs`: what this computer needs, in its own words), its first copy under way, in, its
 * setup failed, or picked up after a quit.
 */
export type LocalSetupState =
    | { readonly state: `signedOut` | `signedIn` | `copying` | `ready` | `interrupted` }
    | { readonly state: `queued`; readonly behind: string | undefined }
    | { readonly state: `needsDocker`; readonly reason: LocalDockerReason }
    | {
          readonly state: `creating`;
          readonly phase: string | undefined;
          readonly step: string | undefined;
          readonly percent: number;
          // Roughly how many seconds are left, by the setup's plan; undefined while it is not known.
          readonly left: number | undefined;
      }
    | { readonly state: `waiting`; readonly for: `consent` | `restart` | `signOut`; readonly needs: readonly string[] }
    | { readonly state: `failed`; readonly reason: string };

/** This window's folder on its way to its own sandbox, as its page and button draw it. */
export type LocalFolderSetup = LocalSetupState & {
    /** The folder's name inside its sandbox's /work. */
    readonly name: string;
    /** The first copy's status: paused, or the sync's word while it runs. */
    readonly status: string | undefined;
    /** While it is paused, why the machine agent holds its sync still (its `heldBy`), the reader's own pause first. */
    readonly heldBy: readonly string[];
    /** The sandbox is made: what is left is the copy, and a failure is the copy's, not the sandbox's. */
    readonly made: boolean;
    /** Its last setup's transcript can be shown. */
    readonly hasLog: boolean;
    /** When its last setup started, Unix milliseconds; undefined before one has. */
    readonly startedAt: number | undefined;
    /** When the sandbox was made and its first copy began, Unix milliseconds; undefined before. */
    readonly madeAt?: number | undefined;
    /** How far the first copy is, in the sync's own counts; undefined until it has said, and from an older agent. */
    readonly copy?: LocalFolderCopy | undefined;
};

/** How far a folder's first copy is: the folder's files and bytes, and of the pass its sandbox stages, how many files
 * are in and how many bytes have crossed. Each undefined until the sync has said it. */
export interface LocalFolderCopy {
    readonly files?: number | undefined;
    readonly bytes?: number | undefined;
    readonly stagedFiles?: number | undefined;
    readonly stagingFiles?: number | undefined;
    readonly stagedBytes?: number | undefined;
}

/** What the folder's page says before the press. */
export type LocalProjectPreview =
    // The folder has its sandbox already: the press opens it.
    | { readonly kind: `existing` }
    // A document opened on its own: a sandbox works on a whole folder.
    | { readonly kind: `document` }
    | { readonly kind: `refused`; readonly refusal: LocalProjectRefusal }
    | {
          readonly kind: `new`;
          // The folder's own name, which its sandbox and its name there are derived from.
          readonly name: string;
          readonly path: string;
          // What the first copy carries, counted as the sync counts it; `more` when the count stopped short.
          readonly files: number;
          readonly bytes: number;
          readonly more: boolean;
          // Enough that the first copy is a long upload.
          readonly large: boolean;
          readonly cautions: readonly LocalProjectCaution[];
          // Someone is signed in, as the platform says now: the press makes the sandbox at once, else signs in first.
          readonly signedIn: boolean;
          // Roughly how many seconds making the sandbox takes, by the setup's plan (the app's setup_progress.rs).
          readonly seconds: number;
      };

/** What a press of the page's button came to: the folder's own sandbox on its way, or the one it has opened. */
export type LocalProjectStart = `started` | `opened`;

/** What the page's buttons ask of the app: sign in, start Docker (on the reader's press, never by itself), try the setup
 * again, go ahead with what this computer needs first, restart or sign out of Windows for it, show the last setup's
 * transcript, put a setup that stopped away. */
export type LocalSetupAction = `signIn` | `startDocker` | `retry` | `consent` | `restart` | `signOut` | `log` | `dismiss`;

export interface LocalProjectHost {
    preview(): Promise<LocalProjectPreview>;
    /** A sandbox of this window's folder's own, with the folder as `project` in its /work. Never waits. */
    create(project: string): Promise<LocalProjectStart>;
    /** This window's folder on its way to its own sandbox, while it is, and for a moment once it is in. */
    readonly setup: Readonly<Ref<LocalFolderSetup | undefined>>;
    /** The folder's sandbox, opened on the folder. */
    open(): Promise<void>;
    act(action: LocalSetupAction): Promise<void>;
    /** The route of this shell where this computer is drawn: Docker, and this PC's own setup. */
    readonly detailsPath: string;
}

/** This computer's own sandboxes, as the app runs them through `ic`: the remove dialog's door onto this machine, which no
 *  sandbox's daemon can carry from a local window's page (they refuse its origin). Rejects with the app's sentence. */
export interface LocalMachineHost {
    /** Whether this computer's container engine holds the sandbox with this slug. */
    holds(slug: string): Promise<boolean>;
    /** Deletes it here: the container and its volumes, the files kept for the recovery window as `ic` keeps them. */
    remove(slug: string): Promise<void>;
}

/** The tab the app's main window stands in on Intentic OS's screen (the app's windows.rs `own_tab_shows`). */
export interface LocalTabHost {
    /** What this window shows now, for the tab's glyph and words: the page, by the first word of its route, and its name. */
    shows(page: string, title: string): void;
    /** The page is done with, and the tab goes. */
    done(): void;
}

/** Every verb rejects with a sentence written for the reader, shown where the press was. */
export interface LocalHost {
    /** Whether this host reaches the app itself; the link-only host cannot read anything the app keeps. */
    readonly native: boolean;
    readonly views: readonly LocalView[];
    facts(): Promise<LocalFacts>;
    /** The recent folders and documents, newest first. */
    places(): Promise<readonly LocalPlace[]>;
    /**
     * Who is signed in and the account's sandboxes, as the workspace last told the app (desktop.ts `announceDesktopRoster`):
     * a local window cannot ask the platform itself. Empty before the workspace has said, and after a sign-out.
     */
    roster(): Promise<LocalRoster>;
    /** How each of those stands, as the workspace says it (presence/desktopPresence.ts); empty before it has been up. */
    readonly presence?: Readonly<Ref<readonly DesktopPresence[]>>;
    /** Show `path`, a folder, in THIS window, in place of the folder it shows now. */
    point(path: string): Promise<void>;
    /** Open `path` where the app puts it: raised where a window shows it, handed to the folder window holding it, or a window of its own. */
    open(path: string): Promise<void>;
    /** The system's folder dialog, then the folder chosen shown in this window; nothing chosen changes nothing. */
    pickFolder(): Promise<void>;
    /** The system's file dialog, then the document chosen opened as `open` opens one. */
    pickFile(): Promise<void>;
    /** Take one entry off the recents; the folder or document itself is not touched. */
    forget(path: string): Promise<void>;
    /**
     * The folder at `path` stops syncing with a sandbox of ANOTHER account (the app's project.rs `unlink_other`); the
     * folder and that sandbox are both left as they are. Refused for any other folder.
     */
    unlink(path: string): Promise<void>;
    /**
     * What this computer's AI tools say (the app's found.rs): the subscriptions signed in here and the folders their
     * histories name, newest first. Nothing where no app is behind the page.
     */
    found(): Promise<LocalFound>;
    /**
     * Platform sign-in, in the default browser: the account comes back to the app, which opens the workspace. With
     * `switchAccount`, the page asks which account rather than answering with the one the browser is signed in as.
     */
    signIn(options?: { readonly switchAccount?: boolean }): Promise<void>;
    /** The workspace (agents and sandboxes), in this window's place, at its root or a path under it. */
    openWorkspace(path?: string): Promise<void>;
    /**
     * Who is signed in, asked of the platform now (client/auth/useAccount.ts): null when nobody is. Rejects when the
     * platform cannot be reached, which says nothing about whether anyone is.
     */
    account(): Promise<User | null>;
    /** A new name, or a new picture as a data URL, as Settings › Profile saves them. */
    updateAccount(change: { readonly name?: string; readonly image?: string }): Promise<void>;
    /**
     * Signs out on the platform, for the workspace too, of EVERY account signed in there: the app forgets the session
     * and the sandboxes.
     */
    signOut(): Promise<void>;
    /**
     * Every account signed in where the workspace signs in, the one signed in now among them, asked of the platform now.
     * Rejects when it cannot be asked.
     */
    deviceAccounts(): Promise<readonly LocalDeviceAccount[]>;
    /** Makes another of those accounts the one signed in; the app reloads the workspace as it. */
    switchAccount(token: string): Promise<void>;
    /**
     * Signs out of that one account alone. Ending the one signed in now makes the platform carry on as another still
     * signed in, and the app reloads the workspace as it.
     */
    revokeAccount(token: string): Promise<void>;
    /** A sandbox for this window's folder, made here; absent where the app cannot (a page with no app behind it). */
    readonly project?: LocalProjectHost;
    /** What a new computer needs before agents run on it, and the first task; absent where no app is behind the page. */
    readonly onboarding?: LocalOnboardingHost;
    /** Repair, the agent that runs on this computer outside every sandbox; absent where no app is behind the page. */
    readonly repair?: LocalRepairHost;
    /** The reader's own harnesses run in this window's folder; absent where no app is behind the page, or one from before them. */
    readonly agents?: LocalAgentsHost;
    /** The browser whose pages run on this computer; absent where no app is behind the page. */
    readonly browser?: LocalBrowserHost;
    /** This computer's own shells, in the window's folder; absent where no app is behind the page, and in a window on a document alone. */
    readonly terminals?: LocalTerminalsHost;
    /** This computer's own sandboxes; absent where no app is behind the page. */
    readonly machine?: LocalMachineHost;
    /**
     * The app's processes, the one list both faces draw (processReport.ts): this window's rail tiles and pages, answered
     * here. Absent where no app is behind the page, or one from before the list.
     */
    readonly processes?: LocalProcessesHost;
    /** A new sandbox made from this window, as Home makes one in the workspace; absent where no app is behind the page. */
    readonly newSandbox?: LocalNewSandboxHost;
    /** The tab this window stands in; absent but in the app's main window on Intentic OS. */
    readonly tab?: LocalTabHost;
}

// The agents that run on this computer itself, as the app answers for them (localHost/localAgentsHost.ts).
export type { DesktopPresence } from "./presence/desktopPresence";
export type { LocalAgentsHost } from "./localHost/localAgentsHost";
// The browser on this computer, as the app keeps it (localHost/localBrowserHost.ts).
export type {
    LocalBrowserAct,
    LocalBrowserAgents,
    LocalBrowserAsk,
    LocalBrowserAsking,
    LocalBrowserBarField,
    LocalBrowserBarItem,
    LocalBrowserBarSaid,
    LocalBrowserBarUnder,
    LocalBrowserCut,
    LocalBrowserBlocker,
    LocalBrowserH264,
    LocalBrowserHides,
    LocalBrowserBusy,
    LocalBrowserTranslate,
    LocalBrowserTranslating,
    LocalBrowserTranslation,
    LocalBrowserTranslationJob,
    LocalBrowserTranslator,
    LocalBrowserDark,
    LocalBrowserDeed,
    LocalBrowserDone,
    LocalBrowserDownload,
    LocalBrowserExtension,
    LocalBrowserExtensionReach,
    LocalBrowserExtensionStore,
    LocalBrowserFind,
    LocalBrowserHost,
    LocalBrowserLogin,
    LocalBrowserSharing,
    LocalBrowserFolder,
    LocalBrowserListed,
    LocalBrowserSandboxApp,
    LocalBrowserLook,
    LocalBrowserOtherAccount,
    LocalBrowserPlace,
    LocalBrowserPlay,
    LocalBrowserPlaying,
    LocalBrowserPointer,
    LocalBrowserRoom,
    LocalBrowserRoomPlace,
    LocalBrowserRoster,
    LocalBrowserRow,
    LocalBrowserSandbox,
    LocalBrowserScript,
    LocalBrowserSource,
    LocalBrowserBeside,
    LocalBrowserSide,
    LocalBrowserState,
    LocalBrowserTab,
    LocalBrowserTrouble,
    LocalBrowserUnnamed,
    LocalBrowserWanted,
} from "./localHost/localBrowserHost";
export type { LocalPrinting, LocalPrints, LocalPrintSheet } from "./localHost/localPrinting";
// Repair, the agent that runs on this computer outside every sandbox (localHost/localRepairHost.ts).
export type { LocalRepairContext, LocalRepairHost, LocalRepairMessage, LocalRepairSession, LocalRepairTool } from "./localHost/localRepairHost";
// This computer's own shells (localHost/localTerminalsHost.ts).
export type { LocalTerminal, LocalTerminalsHost } from "./localHost/localTerminalsHost";

// The account's answers as the app hands them over (its src/account.ts), read as the editor reads its own
// (localHost/localAccountAnswers.ts).
export { accountOfSession, deviceAccountsOf, type LocalDeviceAccount, refusalOf } from "./localHost/localAccountAnswers";

declare global {
    interface Window {
        __INTENTIC_LOCAL_HOST__?: LocalHost;
    }
}

const nothing = (): Promise<void> => Promise.resolve();

/** What any local window can do without the app's host: ask by link for a dialog, which opens in a window of its own. */
export const LINK_HOST: LocalHost = {
    native: false,
    views: [],
    facts: () => Promise.resolve({ accountSeen: false, homeFolder: `` }),
    places: () => Promise.resolve([]),
    roster: () => Promise.resolve({ account: null, sandboxes: [] }),
    point: nothing,
    open: nothing,
    pickFolder: () => {
        askLocalApp(`open-folder`);
        return Promise.resolve();
    },
    pickFile: () => {
        askLocalApp(`open-file`);
        return Promise.resolve();
    },
    forget: nothing,
    unlink: nothing,
    found: () => Promise.resolve(NOTHING_FOUND),
    signIn: nothing,
    openWorkspace: nothing,
    account: () => Promise.resolve(null),
    updateAccount: nothing,
    signOut: nothing,
    deviceAccounts: () => Promise.resolve([]),
    switchAccount: nothing,
    revokeAccount: nothing,
};

export const localHost = (): LocalHost => window.__INTENTIC_LOCAL_HOST__ ?? LINK_HOST;
