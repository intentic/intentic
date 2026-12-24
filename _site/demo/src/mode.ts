import { legacyPathOf, page } from "@intentic/sandbox-contract/app-routes";
import {
    AUDIT_AGENT_ID,
    AWAITING_AGENT_ID,
    DEP_AUDIT_AGENT_ID,
    FEATURED_AGENT_ID,
    LATENCY_AGENT_ID,
    RELEASE_NOTES_AGENT_ID,
    REVIEW_AGENT_ID,
} from "./fixture/fleet";

// Three levels of how full the recording is, picked by `?mode=` (no on-screen switcher; minimal is the default). Mainly two knobs, which agents the
// roster carries and which extensions are on, plus teammate presence and open chats. Applied where served (daemon.ts,
// sandbox.ts), not by rewriting the fixtures.

export type DemoModeId = `minimal` | `default` | `full` | `busy` | `showcase` | `home` | `hero` | `desk` | `fresh` | `first` | `welcome`;

export interface DemoMode {
    readonly id: DemoModeId;
    /** Switcher's button label. */
    readonly label: string;
    /** Line beside the label, in the product's own terms. */
    readonly note: string;
    /** Agents on the board, fleet order; `undefined` is the whole roster. */
    readonly agents?: readonly string[];
    /** Extensions left on; `undefined` means all of them. */
    readonly extensions?: readonly string[];
    /** Whether a second member is in the workspace. */
    readonly teammate: boolean;
    // Whether the window opens holding chats: the featured run plus one per role.
    readonly openChats: boolean;
    /** Served quiet (see `demoQuiet` below) whatever the session asks. */
    readonly quiet?: true;
    /** Serves the home recording: the person's home conversation, three sandboxes in the rail and connected plan usage. */
    readonly homeRecording?: true;
    /** An account with no sandbox at all: Home's first run (`@intentic/web` features/home/HomeNoSandbox.vue). */
    readonly noSandboxes?: true;
    /** No session either: the anonymous Home a visitor lands on before signing in. */
    readonly signedOut?: true;
}

// One agent kept: the featured run, since its card is the one with a real conversation behind it.
const MINIMAL: DemoMode = {
    id: `minimal`,
    label: `Minimal`,
    note: `One agent, no extensions.`,
    agents: [FEATURED_AGENT_ID],
    extensions: [],
    teammate: false,
    openChats: false,
    quiet: true,
};

// Three agents matching the landing page's three claims; three extensions plus viewers for file previews.
const DEFAULT: DemoMode = {
    id: `default`,
    label: `Curated`,
    note: `Three agents, three extensions.`,
    agents: [FEATURED_AGENT_ID, AWAITING_AGENT_ID, REVIEW_AGENT_ID],
    extensions: [`intentic.acceptance`, `intentic.documentation`, `intentic.pipelines`, `intentic.viewers`],
    teammate: true,
    openChats: true,
    quiet: true,
};

// Every lane and extension, and the one mode served loud: every state a surface distinguishes, there to be explored.
const FULL: DemoMode = {
    id: `full`,
    label: `Everything`,
    note: `The whole fleet, every extension, every state.`,
    teammate: true,
    openChats: true,
};

// The whole fleet and a working day's worth more in Active (fixture/fleet.ts `busyFleet`), with two drafts: the crowded
// lane the Active groups (working, up next, drafts) are designed and checked against; and a Finished longer than its
// window over a foot of routines with their earlier runs (`busyFinished`).
const BUSY: DemoMode = { ...FULL, id: `busy`, label: `Busy`, note: `The whole fleet, twenty sessions in Active and a full Finished lane.` };

// What the site's screenshots are taken of (_tools/e2e/shots/capture.mts), and served quiet: the curated three plus two
// more at work (one on Codex, one on Opus) and two more finished (one landed by hand, one started from Discord by the
// nightly automation), so the board reads as an ordinary afternoon with a few things moving: one card asking for you,
// three working, three done. No extensions, so the rail is the core and nothing else.
const SHOWCASE: DemoMode = {
    id: `showcase`,
    label: `Showcase`,
    note: `A calm afternoon: what the site's screenshots show.`,
    agents: [FEATURED_AGENT_ID, AWAITING_AGENT_ID, LATENCY_AGENT_ID, AUDIT_AGENT_ID, REVIEW_AGENT_ID, RELEASE_NOTES_AGENT_ID, DEP_AUDIT_AGENT_ID],
    extensions: [],
    teammate: true,
    openChats: true,
    quiet: true,
};

// A sample document workspace retained for existing demo links. The roster is its
// own (fixture/desk.ts), so `agents` is not a filter here; the one extension is the viewers that draw a document.
const DESK: DemoMode = {
    id: `desk`,
    label: `Documents`,
    note: `One assistant working on your files.`,
    extensions: [`intentic.viewers`],
    teammate: false,
    openChats: true,
    quiet: true,
};

// A sandbox on its first day, which no other mode can show: nothing started, nothing connected, and an empty
// workspace. What the getting-started checklist and the first-run board are designed and checked against.
const FRESH: DemoMode = {
    id: `fresh`,
    label: `Fresh`,
    note: `A sandbox on its first day: nothing started, nothing connected.`,
    agents: [],
    extensions: [],
    teammate: false,
    openChats: false,
    quiet: true,
};

const HOME: DemoMode = {
    id: `home`,
    label: `Home`,
    note: `Your assistant, three sandboxes and connected model plans.`,
    agents: [],
    extensions: [],
    teammate: false,
    openChats: false,
    quiet: true,
    homeRecording: true,
};

// What the landing page's hero runs live (src/embed.ts): the fleet board, kept as calm as a board can be. One agent at
// work on the checkout and one that finished, nothing asking for the visitor, no home conversation card. The showcase's
// seven cards in every state were a wall to someone who had only just arrived (the owner's, 2026-10-28). The checkout
// agent's own chat is docked beside the board (fixture/openChats.ts), and only that one: with no chat open, half the
// frame was an empty "Start a conversation" pane, and the landing page lost to its competitors on exactly that half
// (the owner's, 2026-11-26).
const HERO: DemoMode = {
    id: `hero`,
    label: `Hero`,
    note: `A calm board, one agent at work and one finished, its chat beside it: what the landing page runs live.`,
    agents: [FEATURED_AGENT_ID, RELEASE_NOTES_AGENT_ID],
    extensions: [],
    teammate: false,
    openChats: true,
    quiet: true,
};

// Before the first sandbox, which every other mode is past: Home's first run, what a new account opens on. Signed in it
// is someone who has just made an account; signed out, the visitor who has not, on the anonymous Home.
const FIRST: DemoMode = {
    id: `first`,
    label: `First run`,
    note: `A new account with no sandbox yet.`,
    agents: [],
    extensions: [],
    teammate: false,
    openChats: false,
    quiet: true,
    noSandboxes: true,
};

const WELCOME: DemoMode = { ...FIRST, id: `welcome`, label: `Welcome`, note: `A visitor before signing in.`, signedOut: true };

export const DEMO_MODES: readonly DemoMode[] = [MINIMAL, DEFAULT, FULL, BUSY, SHOWCASE, HOME, HERO, DESK, FRESH, FIRST, WELCOME];

// Session storage: per tab, surviving the reload a switch causes but not a new visit.
const STORAGE_KEY = `intentic.demo.mode`;

const resolve = (): DemoMode => {
    const url = new URL(window.location.href);
    const asked = url.searchParams.get(`mode`);
    if (asked !== null) {
        // Consumed from the URL so a stale `?mode=` can't outrank the switcher on the next reload.
        url.searchParams.delete(`mode`);
        window.history.replaceState(window.history.state, ``, url);
    }
    const mode = DEMO_MODES.find((candidate) => candidate.id === (asked ?? window.sessionStorage.getItem(STORAGE_KEY)));
    if (mode !== undefined) {
        window.sessionStorage.setItem(STORAGE_KEY, mode.id);
    }
    return mode ?? MINIMAL;
};

/** State this page load serves, resolved once before boot; every fixture reads it. */
export const demoMode = resolve();

// WHICH TIER IS READING, from `?as=`, sticky per tab like the mode above it. Not a fullness and not an audience: a
// grant, which changes what the shell draws at all. A desk is a different app — two rail seats, no hub, no files —
// and without this the recording could only ever be looked at as the owner, which is the one tier none of that
// narrowing applies to. `?as=owner` (or a fresh tab) is the way back.
//
// `?as=home` is a guest with a home conversation and nothing else (members.ts `agents: "home"`), whose pages are the
// master view and the phone they carry.
const TIER_KEY = `intentic.demo.tier`;
const READERS = [`owner`, `maintainer`, `collaborator`, `viewer`, `guest`, `home`] as const;
type DemoReader = (typeof READERS)[number];
export type DemoTier = Exclude<DemoReader, `home`>;

const resolveReader = (): DemoReader => {
    const url = new URL(window.location.href);
    const asked = url.searchParams.get(`as`);
    if (asked !== null) {
        url.searchParams.delete(`as`);
        window.history.replaceState(window.history.state, ``, url);
    }
    const reader = READERS.find((candidate) => candidate === (asked ?? window.sessionStorage.getItem(TIER_KEY)));
    if (reader !== undefined) {
        window.sessionStorage.setItem(TIER_KEY, reader);
    }
    return reader ?? `owner`;
};

const demoReader = resolveReader();

/** Whether the reader is a guest with a home and nothing else. */
export const demoHomeOnly = demoReader === `home`;

/** The grant this page load is read with; the platform's sandbox row carries it, as a real one would. */
export const demoTier: DemoTier = demoReader === `home` ? `guest` : demoReader;

// WHICH AI ACCOUNTS THE READER IS HELD TO, from `?ai=` (comma-separated keys as Access ▸ People writes them:
// `codex:chatgpt-ada`, or `gemini` for every account of a provider), sticky per tab like the tier above. `?ai=all` lifts
// it. Read only below the owner, as the daemon reads a roster row: the owner's own turns run on every account.
const AI_KEY = `intentic.demo.aiAccounts`;

const resolveAiAccounts = (): readonly string[] | undefined => {
    const url = new URL(window.location.href);
    const asked = url.searchParams.get(`ai`);
    if (asked !== null) {
        url.searchParams.delete(`ai`);
        window.history.replaceState(window.history.state, ``, url);
        if (asked === `all`) {
            window.sessionStorage.removeItem(AI_KEY);
        } else {
            window.sessionStorage.setItem(AI_KEY, asked);
        }
    }
    const held = window.sessionStorage.getItem(AI_KEY);
    return held === null ? undefined : held.split(`,`).map((key) => key.trim()).filter((key) => key !== ``);
};

/** The AI accounts the demo's reader may run on; undefined is every one. */
export const demoAiAccounts = resolveAiAccounts();

// WHICH PARTS OF THE SANDBOX THE READER WAS GIVEN, from `?manages=` (comma-separated rights as Access ▸ People hands them
// out: `people`, `secrets`, `privacy`, `ownAccounts`), sticky per tab like the tier. `?manages=none` takes them back.
// Read only below Full access, as the daemon reads a roster row: the owner and Full access run every part.
const MANAGES_KEY = `intentic.demo.manages`;
const RIGHTS = [`people`, `secrets`, `privacy`, `ownAccounts`] as const;
export type DemoRight = (typeof RIGHTS)[number];

const resolveManages = (): readonly DemoRight[] => {
    const url = new URL(window.location.href);
    const asked = url.searchParams.get(`manages`);
    if (asked !== null) {
        url.searchParams.delete(`manages`);
        window.history.replaceState(window.history.state, ``, url);
        if (asked === `none`) {
            window.sessionStorage.removeItem(MANAGES_KEY);
        } else {
            window.sessionStorage.setItem(MANAGES_KEY, asked);
        }
    }
    const held = window.sessionStorage.getItem(MANAGES_KEY)?.split(`,`).map((right) => right.trim()) ?? [];
    return RIGHTS.filter((right) => held.includes(right));
};

/** The parts of the sandbox the demo's reader runs besides their own work, below Full access. */
export const demoManages = resolveManages();

/** Whether this page load is the desk recording: the one switch every fixture seam reads. */
export const deskEdition = demoMode.id === `desk`;

/** Whether this page load is a first-day sandbox: every seam that carries the recording's history serves it empty. */
export const freshEdition = demoMode.id === `fresh`;

/** Whether this page load serves the home recording (home conversation, three sandboxes, plan usage). */
export const homeRecording = demoMode.homeRecording === true;

/** Whether this page load's account has no sandbox (Home's first run), and whether it has no session either. */
export const noSandboxes = demoMode.noSandboxes === true;
export const signedOut = demoMode.signedOut === true;

// WHETHER ANYTHING IS CONNECTED TO RUN A CHAT ON this page load, from `?models=`, sticky per tab like the mode and the
// outage: `?models=none` is a sandbox with no account, no subscription and no endpoint, however full the mode, where the
// chat's account notice, its disabled Send and Home's in-place Models (`@intentic/web` lib/routes/homeDetour.ts) are
// designed and checked against, which the fresh mode shows only on its first day. `?models=any` ends it.

const MODELS_KEY = `intentic.demo.models`;

const resolveModels = (): boolean => {
    const url = new URL(window.location.href);
    const asked = url.searchParams.get(`models`);
    if (asked !== null) {
        url.searchParams.delete(`models`);
        window.history.replaceState(window.history.state, ``, url);
        if (asked === `none`) {
            window.sessionStorage.setItem(MODELS_KEY, `none`);
        } else {
            window.sessionStorage.removeItem(MODELS_KEY);
        }
    }
    return window.sessionStorage.getItem(MODELS_KEY) === `none`;
};

/** Whether this page load's sandbox has nothing a chat can run on, resolved once before boot. */
export const noModels = resolveModels();

// WHETHER AN ORGANIZATION HAS TURNED OFF CLAUDE CODE for every Claude account here, from `?seats=`, sticky per tab like
// the models above: `?seats=off` is the wall no account of the provider gets past, which only a person can fix (the
// chat's access card, `@intentic/web` models/conversations/endings/accessWall.ts, and the account rows' "Off" line).
// No mode shows it, since every Claude chat on the page then stops. `?seats=on` ends it.

const SEATS_KEY = `intentic.demo.seats`;

const resolveSeats = (): boolean => {
    const url = new URL(window.location.href);
    const asked = url.searchParams.get(`seats`);
    if (asked !== null) {
        url.searchParams.delete(`seats`);
        window.history.replaceState(window.history.state, ``, url);
        if (asked === `off`) {
            window.sessionStorage.setItem(SEATS_KEY, `off`);
        } else {
            window.sessionStorage.removeItem(SEATS_KEY);
        }
    }
    return window.sessionStorage.getItem(SEATS_KEY) === `off`;
};

/** Whether every Claude account on this page load is turned off by its organization, resolved once before boot. */
export const seatsOff = resolveSeats();

// The standalone documents recording keeps its original light look and simplified wording, and its letters' diffs read as
// prose, as its reader left them.
// index.html sets them before paint. Switching recordings restores the reader's preferences.
const DESK_LOOK: Record<string, string> = { "ui-color-scheme": `light`, "ui-skin": `none`, "ui-audience": `maker`, "ui-diff-prose": `on` };

const applyLook = (desk: boolean): void => {
    for (const [key, value] of Object.entries(DESK_LOOK)) {
        if (desk) {
            window.localStorage.setItem(key, value);
        } else {
            window.localStorage.removeItem(key);
        }
    }
};

// Which extensions start on, with one override the switcher never writes: the marketing shots harness pins it so a
// board screenshot can carry this mode's agents AND an empty rail. The two are one knob otherwise — every enabled
// extension adds an icon and a badge — and a shot of the fleet wants the roster without the chrome around it.
const EXTENSIONS_KEY = `intentic.demo.extensions`;

export const enabledExtensions = (): readonly string[] | undefined => {
    const pinned = window.sessionStorage.getItem(EXTENSIONS_KEY);
    if (pinned === null) {
        return demoMode.extensions;
    }
    try {
        const parsed: unknown = JSON.parse(pinned);
        return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === `string`) : demoMode.extensions;
    } catch {
        return demoMode.extensions;
    }
};

// QUIET: the same recording on an uneventful afternoon. The recording is built to show every state a surface
// distinguishes (a prompt cache about to cool, a key an agent is waiting for, a failing pipeline, a teammate's reaction, a
// plugin's warning), which is right for a visitor hunting edge cases and wrong for one meeting the product, and for a
// picture whose job is to show the workspace at rest. Quiet takes those out where they are served (daemon.ts,
// needs.ts, turn.ts) and leaves every agent, file and conversation where it was. Every mode but Everything is quiet;
// Everything is too when the session holds the key below, which only the screenshots harness writes. The key's value
// is a JSON list of the disturbances a shot still needs, since some pictures are OF one: the Environment shot is of
// the change an agent proposed.
const QUIET_KEY = `intentic.demo.quiet`;

/** A disturbance a quiet session can ask to keep. */
export type QuietKeep = `proposal`;

const resolveQuiet = (): { readonly on: boolean; readonly keeps: ReadonlySet<QuietKeep> } => {
    const asked = window.sessionStorage.getItem(QUIET_KEY);
    if (asked === null) {
        return { on: demoMode.quiet === true, keeps: new Set() };
    }
    try {
        const parsed: unknown = JSON.parse(asked);
        return { on: true, keeps: new Set(Array.isArray(parsed) ? parsed.filter((keep): keep is QuietKeep => keep === `proposal`) : []) };
    } catch {
        return { on: true, keeps: new Set() };
    }
};

const quiet = resolveQuiet();

/**
 * Whether the screenshots harness opened this page: it writes the quiet key and nothing else does. A photographed
 * page is the published recording even on a dev server, so the dev build's extras (the transcript specimen) stay out.
 */
export const photographed = window.sessionStorage.getItem(QUIET_KEY) !== null;

/** Whether this page load is served quiet, and so without the disturbance named unless the session kept it. */
export const demoQuiet = (keeping?: QuietKeep): boolean => quiet.on && (keeping === undefined || !quiet.keeps.has(keeping));

// Switching reloads: extensions activate once per app load, so a live rebroadcast would go half-stale. Lands on the
// fleet board, since the current route might belong to an extension about to switch off.
export const setDemoMode = (id: DemoModeId): void => {
    window.sessionStorage.setItem(STORAGE_KEY, id);
    if ((id === `desk`) !== deskEdition) {
        applyLook(id === `desk`);
    }
    // The board's address from before frames, since this module cannot name the demo's sandbox (world/account.ts reads
    // the mode): the editor opens it in the sandbox open last, which every load seeds as the demo's own (main.ts).
    window.location.assign(`${import.meta.env.BASE_URL}${legacyPathOf(page.agents()).slice(1)}`);
};

// WHETHER A MOVE OF THE SANDBOX SERVING THE PAGE FAILS AFTER ITS HANDOVER, from `?move=`, sticky per tab like the outage:
// `?move=fails` brings it back on the computer it left once its quiet ends, the source starting it again as a real
// failed move does, so the page's plain "back on" receipt can be looked at (daemon/moves/sandboxMoves.handler.ts).
// `?move=lands` ends it.

const MOVE_KEY = `intentic.demo.move`;

const resolveMove = (): boolean => {
    const url = new URL(window.location.href);
    const asked = url.searchParams.get(`move`);
    if (asked !== null) {
        url.searchParams.delete(`move`);
        window.history.replaceState(window.history.state, ``, url);
        if (asked === `fails`) {
            window.sessionStorage.setItem(MOVE_KEY, `fails`);
        } else {
            window.sessionStorage.removeItem(MOVE_KEY);
        }
    }
    return window.sessionStorage.getItem(MOVE_KEY) === `fails`;
};

/** Whether this page load's move of its own sandbox fails after the handover, resolved once before boot. */
export const selfMoveFails = resolveMove();
