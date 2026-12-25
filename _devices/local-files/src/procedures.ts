import { type FixtureRouter, Frames, refuse, servedProcedures } from "@intentic/contract-serve";
import type { HostAgents } from "@intentic/host-agents";
import type { Hello, SystemEvent } from "@intentic/sandbox-contract/events/system-events";
import { TRANSLATOR_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import { TranslatorAccountsSchema } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { RgRunner } from "@intentic/text-search";
import { toRelPath } from "@intentic/workspace-ignore";
import type { Archives } from "./archives/archives.js";
import { childrenThrough, resolveThrough, through } from "./archives/through.js";
import type { DerivedTexts } from "./derived.js";
import { type Grant, isHandoff } from "./grants.js";
import { readWindow } from "./files.js";
import type { MediaTickets } from "./media.js";
import { hides, hidesReal, within } from "./paths.js";
import { placeOf } from "./ripgrep.js";
import { resolveIn, searchFolder } from "./search.js";
import { type Ask, treeVerbsFor } from "./tree-verbs.js";
import { walkTree } from "./walk.js";
import type { Watches } from "./watch.js";

// The contract's procedures a window on a folder needs, answered for that window's grant: the explorer's reads and its
// four verbs (tree-verbs.ts), the text of a file, search and the lookup of a written path (search.ts), a document's
// text for the quick look (derived.ts), the event stream the editor holds open (its liveness, and what moved on disk),
// and the two extension reads the viewers activate with. Everything else the contract declares answers 404, and
// server.ts logs why.

// Liveness: the editor's watchdog drops a stream that goes quiet for ten seconds.
const HEARTBEAT_MS = 2_000;

// The one extension with settings the local face activates: the browser engine, since no Docker runs on this side.
// A local window has no sandbox settings for the viewer to offer.
const OFFICE_ID = `intentic.onlyoffice`;
const OFFICE_SETTINGS = { engine: `browser`, localWindow: true };

// A folder holds no model accounts: every provider the contract knows, with none.
const NO_TRANSLATOR_ACCOUNTS = TranslatorAccountsSchema.parse(Object.fromEntries(TRANSLATOR_PROVIDERS.map((provider) => [provider, []])));

// What the editor's own chrome reads on every screen, whatever the screen shows: the fleet, model accounts, running apps,
// connected tools, roles, the review count. A folder has none of them, and says so rather than answering a 404 each
// one retries.
const NO_SANDBOX_CHROME = {
    agents: {
        list: () => ({ agents: [], rev: 0, held: [] }),
        archived: () => ({ agents: [], rev: 0, held: [] }),
    },
    agent: {
        refusals: () => ({ refusals: {}, switchOffs: {} }),
        commands: () => ({ commands: [] }),
    },
    accounts: { accounts: () => ({ accounts: [] }) },
    translator: { accounts: () => NO_TRANSLATOR_ACCOUNTS },
    providers: {
        list: () => ({ native: [], agents: [], endpoints: [], loops: {} }),
        models: () => ({ models: [], default: `` }),
    },
    usage: { refreshPlanLimits: () => ({ ok: true as const, held: [] }) },
    git: { changes: () => ({ repos: [], originAgents: {} }) },
    panels: { list: () => ({ panels: [] }) },
    capabilities: { list: () => ({ capabilities: [] }) },
    roles: { list: () => ({ roles: [], connected: [] }) },
} satisfies FixtureRouter;

export interface ProcedureContext {
    readonly watches: Watches;
    // Keys the editor's persisted cache, so an upgraded sidecar never hydrates what an older one answered.
    readonly build: string;
    readonly startedAt: number;
    // Asks the app for what only it may do: a delete, which goes to the system's trash (asks.ts).
    readonly ask: Ask;
    // Documents' text for the quick look, kept in the app's cache.
    readonly derived: DerivedTexts;
    // What the archives opened as folders hold, kept there too.
    readonly archives: Archives;
    // What searches a folder and lists its files, where this computer has it (ripgrep.ts); without it they are read here.
    readonly rg?: RgRunner | undefined;
    // The agents that run on this computer itself (@intentic/host-agents); absent where the app started this side
    // without them.
    readonly agents?: HostAgents | undefined;
}

// Whether a window's folder may have agents work in it: a folder opened to be written, by one of the app's own
// windows. A document opened on its own, a read-only window and a handed-over document have none.
const mayHostAgents = (grant: Grant): boolean => grant.file === undefined && grant.readOnly !== true && !isHandoff(grant);

// What the hello frame says this side is: a folder, answering exactly these routes. The editor offers only what is
// listed (useDaemonRoutes.ts in the web app), so a verb a folder has no answer for (a terminal, a ZIP) is not shown
// rather than refused. No payload fingerprints ride along, as they do from a daemon: the sidecar and the page that reads
// it ship in one build of the app.
type Advertised = Required<Pick<Hello, `routes` | `surface`>>;

const TREE_VERBS = [`workspace.move`, `workspace.copy`, `workspace.mkdir`, `workspace.delete`];

// The routes a grant answers only by refusing, which its hello leaves out so the editor never offers them: a document
// opened on its own changes nothing beside itself, and a read-only window changes nothing at all.
const refusedWhole = (grant: Grant): ReadonlySet<string> =>
    new Set([...(grant.file !== undefined || grant.readOnly === true ? TREE_VERBS : []), ...(grant.readOnly === true ? [`POST /workspace/upload`] : [])]);

const advertisedOf = (grant: Grant, routes: readonly string[]): Advertised => {
    const refused = refusedWhole(grant);
    return { routes: routes.filter((route) => !refused.has(route)).toSorted(), surface: `folder` };
};

// The event stream a window holds open: its liveness, and what moved on disk under its folder, but for what is hidden
// from a document's own window (paths.ts, Reach).
const eventsFor = (grant: Grant, context: ProcedureContext, advertised: Advertised): Frames<SystemEvent> =>
    new Frames<SystemEvent>((sink) => {
        sink.emit({
            kind: `hello`,
            workspaceId: `local-${grant.id}`,
            build: context.build,
            boot: { ready: true, startedAt: context.startedAt, steps: [] },
            ...advertised,
        });
        // allow(product-polling): the event stream's keepalive the editor reads as this server's liveness, as a
        // daemon's; runs only while a window holds the stream open
        const beat = setInterval(() => sink.emit({ kind: `heartbeat`, rev: 0 }), HEARTBEAT_MS);
        const unsubscribe = context.watches.subscribe(grant.root, (paths) => {
            const told = paths.filter((path) => !hides(grant, path));
            // A batch of nothing but hidden paths is not told at all: an empty one means "everything moved".
            if (paths.length === 0 || told.length > 0) {
                sink.emit({ kind: `workspaceChanged`, paths: told });
            }
        });
        // This folder's conversations, as a daemon says its roster: whole, each time one of them moves.
        const unfollow = mayHostAgents(grant) ? context.agents?.subscribe(grant.root, (event) => sink.emit(event)) : undefined;
        // A document's text landing, as a daemon says it (`derivedChanged`): the text view that read `deriving` reloads.
        const unheard = context.derived.onLanded((abs) => {
            if (abs !== grant.root && within(grant.root, abs) && !hidesReal(grant, abs)) {
                sink.emit({ kind: `derivedChanged`, paths: [toRelPath(grant.root, abs)] });
            }
        });
        return () => {
            clearInterval(beat);
            unsubscribe();
            unfollow?.();
            unheard();
        };
    });

// What the editor's chrome reads in this window: the empty truths, with the agents of this computer answering for their
// own groups (the conversations, the turns, the harnesses and their sign-ins) in a folder they may work in.
const chromeFor = (grant: Grant, context: ProcedureContext): FixtureRouter => {
    if (context.agents === undefined || !mayHostAgents(grant)) {
        return NO_SANDBOX_CHROME;
    }
    return { ...NO_SANDBOX_CHROME, ...context.agents.proceduresFor({ root: grant.root, place: placeOf(grant.root) }) };
};

const NO_CONVERSATIONS = `This folder has no conversations.`;

// A document's text, of one in an archive too, under the path the window knows it by.
const derivedThrough = async (grant: Grant, path: string, { archives, derived }: ProcedureContext, verb: `read` | `derive`) => {
    const at = await through(grant, path, archives);
    return at.kind === `refused` ? refuse(at.why, 400) : { ...(await derived[verb](at.reach, at.path)), path };
};

// Every procedure but the event stream, which advertises them.
const answersFor = (grant: Grant, context: ProcedureContext, tickets: MediaTickets) =>
    ({
        ...chromeFor(grant, context),
        system: {
            // Nobody else looks at a folder on this computer.
            presence: () => ({ ok: true as const }),
        },
        workspace: {
            // A conversation's own copy exists only in a sandbox; asking for one here is asking for nothing.
            tree: ({ agent }) => (agent === undefined ? walkTree(grant) : refuse(NO_CONVERSATIONS, 404)),
            children: async ({ path, depth, agent }) => {
                if (agent !== undefined) {
                    return refuse(NO_CONVERSATIONS, 404);
                }
                const listed = await childrenThrough(grant, path, depth, context.archives);
                return `kind` in listed ? refuse(listed.why, 400) : listed;
            },
            file: async ({ path, offset, limit, agent }) => {
                if (agent !== undefined) {
                    return refuse(NO_CONVERSATIONS, 404);
                }
                const resolved = await resolveThrough(grant, path, context.archives);
                if (resolved.kind === `refused`) {
                    return refuse(resolved.why, 400);
                }
                const window = resolved.kind === `found` ? await readWindow(resolved.abs, offset, limit) : undefined;
                return window === undefined ? { present: false as const, path } : { present: true as const, path, shared: true, ...window };
            },
            search: (query, { signal }) => searchFolder(grant, query, { rg: context.rg, signal }),
            resolve: ({ path, agent }, { signal }) =>
                agent === undefined ? resolveIn(grant, path, { rg: context.rg, signal }) : refuse(NO_CONVERSATIONS, 404),
            // The pass an element streaming one of the folder's recordings carries (media.ts): minted for the file as it
            // resolves now, so a ticket never names a path outside the folder.
            mediaTicket: async ({ path, agent }) => {
                if (agent !== undefined) {
                    return refuse(NO_CONVERSATIONS, 404);
                }
                const resolved = await resolveThrough(grant, path, context.archives);
                if (resolved.kind === `refused`) {
                    return refuse(resolved.why, 400);
                }
                return resolved.kind === `found` ? tickets.mint(grant, resolved.abs) : refuse(`not found`, 404);
            },
            derived: ({ path }) => derivedThrough(grant, path, context, `read`),
            derive: ({ path }) => derivedThrough(grant, path, context, `derive`),
            ...treeVerbsFor(grant, context.ask),
        },
        extensions: {
            // Empty: which of its compiled-in extensions run is the local face's own choice (src/local in the web app).
            list: () => ({ extensions: [], invalid: [], pending: [], updateDefaults: { updates: `notify`, advisories: `auto-disable` } }),
            settings: ({ id }) => ({ settings: id === OFFICE_ID ? OFFICE_SETTINGS : {}, secretsSet: [] }),
        },
    }) satisfies FixtureRouter;

// A window's procedures. `raw` names the routes it serves outside oRPC (raw.ts, media.ts), which its hello advertises
// beside these; `tickets` is where the streams its recordings play from are minted.
export const proceduresFor = (grant: Grant, context: ProcedureContext, raw: readonly string[], tickets: MediaTickets) => {
    const answers = answersFor(grant, context, tickets);
    const advertised = advertisedOf(grant, [...servedProcedures(answers), `system.events`, ...raw]);
    return { ...answers, system: { ...answers.system, events: () => eventsFor(grant, context, advertised) } } satisfies FixtureRouter;
};
