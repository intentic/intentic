import { pathExists } from "@intentic/base/fs";
import type { Answer, TerminalPlan } from "@intentic/sandbox-contract/netd-wire";
import { orgTerminalRefusal } from "@intentic/sandbox-contract/policy/org-locks";
import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import { AGENT_SESSION_PREFIX, JOB_SESSION_PREFIX, PANEL_SESSION_PREFIX } from "@intentic/sandbox-contract/session-names";
import { redeemTicket, type WsTickets } from "../auth/tokens/ws-tickets.js";
import { resolveWithin } from "../workspace/files/workspace-files-paths.js";
import { isValidSessionName, SERVICE_SESSION_PREFIX } from "./terminal-session.js";
import { opt } from "../opt.js";
import { serverLabel, serverOf } from "./servers/session-server.js";

// A terminal socket is netd's (_sandbox/netd, term/): it asks here, once per socket, whether the socket may open
// and onto what, and none of its bytes ever pass through this process.

export interface TerminalPlanDeps {
    // Undefined when the daemon runs without auth: every socket opens, for no member.
    readonly auth: unknown;
    readonly wsTickets: WsTickets;
    readonly root: string;
    readonly logPathOf: (key: string) => string | undefined;
    readonly warn: (fields: object, message: string) => void;
}

export type TerminalAnswer = Extract<Answer, { answer: "terminal" }>;

// Panel, agent and job sessions are attach-only, so a missing one fails honestly, not as a bare shell in its place; any
// other is created where the socket asked when it does not exist yet. netd composes the tmux command itself.
const attachOnly = (session: string): boolean =>
    [PANEL_SESSION_PREFIX, AGENT_SESSION_PREFIX, JOB_SESSION_PREFIX].some((prefix) => session.startsWith(prefix));

// `cwd` is workspace-relative; one that escapes the workspace or does not exist opens at the root instead.
const directoryOf = async (root: string, cwd: string | null): Promise<string> => {
    const requested = cwd === null || cwd === "" ? undefined : resolveWithin(root, cwd);
    return requested !== undefined && (await pathExists(requested)) ? requested : root;
};

// A `svc-<key>` session is no tmux session: it is its service's log, followed from the first line.
const planOf = async (deps: TerminalPlanDeps, session: string, cwd: string | null): Promise<TerminalPlan> => {
    if (session.startsWith(SERVICE_SESSION_PREFIX)) {
        const path = deps.logPathOf(session.slice(SERVICE_SESSION_PREFIX.length));
        return path === undefined ? { plan: "exit", code: 0, reason: "no such service" } : { plan: "tail", path };
    }
    const on = opt("server", serverLabel(await serverOf(session)));
    return attachOnly(session)
        ? { plan: "session", name: session, ...on }
        : { plan: "session", name: session, createIn: await directoryOf(deps.root, cwd), ...on };
};

/**
 * A shell refused because the organisation keeps terminals to its admins; a service's log is not one, and stays open.
 * The words fit a close frame, which holds 123 bytes; the editor says the organisation's name (GET /org/policy).
 */
export const heldTerminal = (answer: TerminalAnswer, policy: OrgPolicy | undefined): TerminalAnswer =>
    answer.plan.plan === "session" && orgTerminalRefusal(policy, answer.member) !== undefined
        ? { ...answer, plan: { plan: "refused", code: 1008, reason: "your organisation keeps terminals to its admins" } }
        : answer;

export const planTerminal = async (deps: TerminalPlanDeps, query: string): Promise<TerminalAnswer> => {
    const params = new URLSearchParams(query);
    let member: string | undefined;
    try {
        // A terminal is a shell over the whole sandbox: the ship-and-operate tier, not the driving one.
        member = redeemTicket(deps, params, "maintainer")?.email.toLowerCase();
    } catch (err) {
        // The close frame says only "unauthorized"; whether the ticket was unknown, spent or expired is logged here.
        deps.warn({ err }, "terminal ticket rejected");
        return { answer: "terminal", plan: { plan: "refused", code: 1008, reason: "unauthorized" } };
    }
    const session = params.get("session") ?? "";
    // The name reaches netd's tmux argv: checked, so a name like `-C` is never read as a flag.
    const plan: TerminalPlan = isValidSessionName(session)
        ? await planOf(deps, session, params.get("cwd"))
        : { plan: "refused", code: 1008, reason: "invalid session" };
    return { answer: "terminal", plan, ...(member === undefined ? {} : { member }) };
};
