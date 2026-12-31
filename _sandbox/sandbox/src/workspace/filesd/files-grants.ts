import { relative, resolve, sep } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import {
    type Answer,
    FILES_PASS_VERSION,
    type FilesFence,
    type FilesGrant,
    type FilesHeader,
    type FilesPass,
    type FilesReach,
    type FilesRules,
    type Question,
} from "@intentic/sandbox-contract/netd-wire";
import { type Fence, foldPath } from "@intentic/sandbox-contract/policy/fence-paths";
import { orgSectionOfRoute } from "@intentic/sandbox-contract/policy/org-locks";
import { memberRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import { REQUEST_ID_HEADER } from "@intentic/sandbox-contract/protocol/headers";
import { ATTACHMENTS_DIR, LOCKED_STATE_ENTRIES, PLAN_DOCUMENTS_DIR } from "@intentic/sandbox-contract/state/workspace-state";
import { AGENT_WORKTREES_DIR, BROWSER_PROFILES_DIR, IGNORED_DIRS, REFERENCE_DIR } from "@intentic/workspace-ignore/constants";
import { decodeJwt } from "jose";
import type { ProvenCaller } from "../../auth/auth.js";
import { callerEditFence, callerFence } from "../../auth/caller-fence.js";
import { LISTENER_HEADER } from "../../auth/proofs/listener.js";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { planOfBinding } from "../files/download/workspace-download.js";
import { resolveWithin } from "../files/workspace-files-paths.js";

/* WHAT NETD MAY SERVE OF THE WORKSPACE'S FILES WITHOUT THIS DAEMON (2026-12-31). netd asks once about each credential it
is shown on a file route, and the answer says everything filesd (_sandbox/filesd) needs to serve its requests as the
routes here would (files/workspace-bytes.routes.ts, workspace.routes.ts): the folders that person sees and those they
change, what the sandbox keeps for itself, the header fields every answer carries. What an answer does not allow is not
refused there: filesd leaves it to this daemon, which refuses in its own words. So this only ever has to be right about
what it allows, and a rule filesd does not know keeps the whole credential here.

netd goes by an answer for seconds while this daemon is up and for minutes while it is not (netd's filesd/grants.blood),
and is told at once of whatever could make it wrong (`changed`). */

/** The routes filesd serves, by the names the contract gives them. */
export const CARRIED_ROUTES = [
    "GET /workspace/raw",
    "GET /workspace/media",
    "GET /workspace/download",
    "POST /workspace/upload",
    "workspace.file",
    "workspace.children",
] as const;

type FilesQuestion = Extract<Question, { readonly question: "files" }>;

type GrantDeps = Pick<Services, "auth" | "mediaTickets" | "audit" | "workspace" | "boot">;

export interface FilesGrants {
    // netd's question, answered as things stand when the answer leaves. Throws while the workspace is not open yet, which
    // leaves netd with what it was told before.
    readonly answer: (question: FilesQuestion) => Promise<Answer>;
    // Something an answer rests on may have changed: one being worked out starts over.
    readonly changed: () => void;
}

// How often an answer is started over because something changed under it, before netd is told to ask again.
const ATTEMPTS = 4;

// What a daemon without sign-in tells netd: there is nobody whose access could end.
const NOBODY_SIGNS_IN_MS = 24 * 60 * 60 * 1000;

// A selection of more than this is this daemon's to send: the answer travels with every request (netd's PASS_MOST).
const MAX_ITEMS = 200;

// What holds for everybody, spelled out from the tables the routes here go by, so neither can gain an entry alone.
export const filesRules = (): FilesRules => ({
    state: STATE_DIR,
    locked: [".git", ...[...LOCKED_STATE_ENTRIES].map((entry) => `${STATE_DIR}/${entry}`)],
    unlocked: [PLAN_DOCUMENTS_DIR],
    attachments: ATTACHMENTS_DIR,
    ignoredNames: [...IGNORED_DIRS],
    ignoredFolders: [`/${REFERENCE_DIR}`, AGENT_WORKTREES_DIR, BROWSER_PROFILES_DIR],
});

// A folder that folds to nothing sensible is no folder of theirs, as it is to the fence itself.
const fenceOf = (fence: Fence): FilesFence =>
    fence === undefined ? { kind: "everything" } : { kind: "folders", folders: fence.map(foldPath).filter((folder) => folder !== undefined) };

const EVERYTHING: FilesReach = { as: "person", read: fenceOf(undefined), edit: fenceOf(undefined), reads: true, writes: true, attaches: true };

// What the tier floor says of each route, asked the way the bearer middleware asks it (app.ts).
const reachOf = (caller: ProvenCaller): FilesReach | undefined => {
    const open = (method: string, path: string, target?: string): boolean => memberRefusal(caller, method, path, target) === undefined;
    // allow(route-literal): the daemon's own routes, never an address of the app's pages.
    const reads = ["/workspace/raw", "/workspace/file", "/workspace/children"].every((path) => open("GET", path));
    const mayPut = (path: string): boolean => open("POST", "/workspace/upload", path); // allow(route-literal): as above
    const writes = mayPut("a");
    const attaches = mayPut(`${ATTACHMENTS_DIR}/a`);
    return reads || writes || attaches
        ? { as: "person", read: fenceOf(callerFence(caller)), edit: fenceOf(callerEditFence(caller)), reads, writes, attaches }
        : undefined;
};

// A path as it is spelled below the shared tree, or undefined for one that is not in it.
const below = (root: string, absPath: string): string | undefined => {
    const path = relative(root, absPath);
    return path === "" || path === ".." || path.startsWith(`..${sep}`) ? undefined : path.replaceAll(sep, "/");
};

// The parameters of a request that brings a ticket, each there once and none but these: a scope of its own, a rendition or
// two paths at once is this daemon's.
const parametersOf = (query: string, known: readonly string[]): URLSearchParams | undefined => {
    const parameters = new URLSearchParams(query);
    const names = [...parameters.keys()];
    return names.every((name) => known.includes(name)) && new Set(names).size === names.length ? parameters : undefined;
};

type Standing = Pick<FilesGrant, "member" | "until" | "key"> & { readonly reach: FilesReach };

const mediaStanding = ({ auth, mediaTickets, workspace }: GrantDeps, query: string): Standing | undefined => {
    const parameters = parametersOf(query, ["path", "ticket", "download"]);
    const path = parameters?.get("path") ?? undefined;
    const spelled = path === undefined ? undefined : resolveWithin(workspace.root, path);
    if (path === undefined || spelled === undefined) {
        return undefined;
    }
    if (auth === undefined) {
        return { reach: { as: "file", path, read: fenceOf(undefined) }, until: Date.now() + NOBODY_SIGNS_IN_MS };
    }
    const ticket = mediaTickets.workspaceTicket(parameters?.get("ticket") ?? "");
    // A conversation's copy, a branch's or an archive's member resolved to somewhere else than its name in the shared tree.
    if (ticket === undefined || ticket.path !== spelled) {
        return undefined;
    }
    return { reach: { as: "file", path, read: fenceOf(ticket.fence) }, until: ticket.expiresAt, ...opt("member", ticket.email) };
};

const downloadStanding = ({ mediaTickets, workspace }: GrantDeps, query: string): Standing | undefined => {
    const ticket = mediaTickets.workspaceTicket(parametersOf(query, ["ticket"])?.get("ticket") ?? "");
    const plan = planOfBinding(ticket?.path);
    if (ticket === undefined || plan === undefined || plan.items.length > MAX_ITEMS) {
        return undefined;
    }
    const items = plan.items.map(({ target, name, root }) => ({ path: root === workspace.root ? below(root, target) : undefined, name }));
    if (!items.every((item): item is { path: string; name: string } => item.path !== undefined)) {
        return undefined;
    }
    return {
        reach: { as: "selection", items, filename: plan.filename, read: fenceOf(ticket.fence) },
        until: ticket.expiresAt,
        ...opt("member", ticket.email),
    };
};

// A session of this daemon's and no other bearer: a first sign-in binds the sandbox, and every other proof is checked with
// somebody else (auth/auth.ts). One that does not stand is refused here, not there, so what is wrong with it does not matter.
const sessionStanding = async (auth: NonNullable<GrantDeps["auth"]>, bearer: string, listener: string | undefined): Promise<Standing | undefined> => {
    const caller = await auth.authorizeSession(bearer, listener).catch(() => undefined);
    const reach = caller === undefined ? undefined : reachOf(caller);
    const until = caller === undefined ? undefined : decodeJwt(bearer).exp;
    if (caller === undefined || reach === undefined || until === undefined) {
        return undefined;
    }
    return { reach, member: caller.email.toLowerCase(), until: until * 1000, ...opt("key", caller.key && { x: caller.key.x, y: caller.key.y }) };
};

const standingOf = async (deps: GrantDeps, { bearer, ticket, listener }: FilesQuestion): Promise<Standing | undefined> => {
    switch (ticket?.path) {
        case "/workspace/media": // allow(route-literal): as above
            return mediaStanding(deps, ticket.query);
        case "/workspace/download": // allow(route-literal): as above
            return downloadStanding(deps, ticket.query);
        case undefined:
            break;
        default:
            return undefined;
    }
    if (deps.auth === undefined) {
        return { reach: EVERYTHING, until: Date.now() + NOBODY_SIGNS_IN_MS };
    }
    return bearer === undefined ? undefined : sessionStanding(deps.auth, bearer, listener);
};

// Header fields about one answer's own body, which filesd writes for the body it sends.
const OF_ONE_ANSWER = new Set(["content-type", "content-length", "content-encoding", "date", REQUEST_ID_HEADER]);

// The header fields the app puts on every answer to a page from `origin` (its hardening, and what CORS says), taken off an
// answer of its own: a file asked for by nobody, which reads nothing. They hang on the configuration alone, so each is
// asked for once; the pages of one sandbox come from a handful of origins.
const HEADERS_KEPT = 64;

export const createHeadersFor = (
    fetchApp: (request: Request) => Response | Promise<Response>,
): ((origin: string | undefined, listener: string | undefined) => Promise<readonly FilesHeader[]>) => {
    const kept = new Map<string, readonly FilesHeader[]>();
    return async (origin, listener) => {
        const key = JSON.stringify([origin, listener]);
        const known = kept.get(key);
        if (known !== undefined) {
            return known;
        }
        const answer = await fetchApp(
            new Request("http://localhost/workspace/raw", { headers: { ...opt("origin", origin), ...opt(LISTENER_HEADER, listener) } }),
        );
        // 401 where people sign in, 400 for the path it does not name where nobody does.
        if (answer.status !== 401 && answer.status !== 400) {
            throw new Error(`the app answered a file asked for by nobody with ${answer.status}`);
        }
        const headers = [...answer.headers].flatMap(([name, value]): FilesHeader[] => {
            if (name === "vary") {
                const varies = value
                    .split(",")
                    .map((part) => part.trim())
                    .filter((part) => part.toLowerCase() !== "accept-encoding");
                return varies.length === 0 ? [] : [{ name, value: varies.join(", ") }];
            }
            return OF_ONE_ANSWER.has(name) ? [] : [{ name, value }];
        });
        if (kept.size >= HEADERS_KEPT) {
            kept.clear();
        }
        kept.set(key, headers);
        return headers;
    };
};

export const createFilesGrants = (deps: GrantDeps, fetchApp: (request: Request) => Response | Promise<Response>): FilesGrants => {
    const headersFor = createHeadersFor(fetchApp);
    const rules = filesRules();
    // An organisation's lock is a refusal filesd knows nothing of (org/org-locks.middleware.ts). None covers a file route.
    const mayBeLocked = CARRIED_ROUTES.some((name) => orgSectionOfRoute(name) !== undefined);
    let changes = 0;
    const grantFor = async (question: FilesQuestion): Promise<FilesGrant | undefined> => {
        // Every read is written down while the owner asks for that, and only a request that comes here is.
        if (mayBeLocked || deps.audit.recordsReads()) {
            return undefined;
        }
        const standing = await standingOf(deps, question);
        if (standing === undefined) {
            return undefined;
        }
        const { reach, ...whose } = standing;
        const headers = [...(await headersFor(question.origin, question.listener))];
        const pass: FilesPass = { version: FILES_PASS_VERSION, root: resolve(deps.workspace.root), rules, reach, headers };
        return { pass, ...whose };
    };
    return {
        answer: async (question) => {
            if (!deps.boot.isOpen("files")) {
                throw new Error("the workspace is not open yet");
            }
            for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
                const at = changes;
                const grant = await grantFor(question);
                if (at === changes) {
                    return { answer: "files", ...opt("grant", grant) };
                }
            }
            throw new Error("who may reach the workspace's files is changing");
        },
        changed: () => {
            changes += 1;
        },
    };
};
