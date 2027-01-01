import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { actsForInvitee, rosterHasInvitees } from "../../../access/invitee-turns.js";
import type { Services } from "../../../composition.js";
import { type JailAccess, jailAccessOf } from "../../tools/jobs/jailed/jail-access.js";
import { sealJailWanted } from "../../../conversations/seal/seal-jail.js";
import { startAnchor, type TurnPlacement,type AnchorOptions } from "../../../conversations/worktrees/isolation.js";
import { jailPlanOf, peopleShellArgs } from "../../../conversations/worktrees/turn-sandbox.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";
import type { IsolationRefusal } from "./fence-refusal.js";
import { enterJailStore, leaveJailStore } from "../../../sessions/jail-store.js";
import { armShellJail, disarmShellJail, shellJailFiles } from "../../../terminal/shell-jail.js";
import { gitsRoot } from "../../../workspace/layout/git-dir-owners.js";
import { opt } from "../../../opt.js";

/* THE JAIL PRIVATE CONVERSATIONS PUT EVERY TURN IN (2026-11-04). While the house rule lets a conversation be private, or
   one still is (conversations/seal/seal-jail.ts), a turn that would run as root over the shared tree, in a worktree of
   its own or in the main checkout, runs in the sandbox a fenced turn gets (conversations/worktrees/turn-sandbox.ts),
   fenced to the whole workspace: every folder as before and git whole (its control files read-only, git/jail-guard.ts),
   but the history volume, the workspace's secrets
   and every other conversation's runtime files out of its reach. Asked as each turn is placed, so a change applies from
   the next turn; while it is not wanted, a turn is placed exactly as it always was. A fenced conversation is already
   in a sandbox of its own and never comes here.

   THE SAME JAIL FOR A CONVERSATION ACTING FOR AN INVITEE (2026-12-20, access/invitee-turns.ts). A conversation acting for
   anyone but the owner and Full access members is jailed whatever the house rule, so a person held to no connections
   cannot have their agent read the vault, or anyone's transcript, off the disk as root. Only its own turns: the people's
   shells stay as the house rule puts them. */

// Why a turn is jailed: conversations here can be private, or this one acts for someone below Full access.
export type JailReason = "private" | "invitee";

export type JailDecision = { readonly jailed: false } | { readonly jailed: true; readonly reason: JailReason } | IsolationRefusal;

export interface JailAsks {
    readonly wanted: () => Promise<JailReason | undefined>;
    readonly sandboxAvailable: () => Promise<boolean>;
}

const BECAUSE: Record<JailReason, string> = {
    private: "Conversations in this sandbox can be private, so every turn runs in an isolated environment",
    invitee: "This conversation acts for someone without Full access here, so its turns run in an isolated environment",
};

// Only a runtime whose own state the sandbox can carry runs in it, as for a fenced turn (stream-agent.ts fencedRefusal):
// Codex and Cursor keep one sandbox-wide home holding every conversation's sessions, and a runtime that never enters a
// namespace would read the whole volume. Refused, never run open.
export const jailDecision = async (asks: JailAsks, input: Pick<RoutedTurn, "agent" | "harness">): Promise<JailDecision> => {
    const reason = await asks.wanted();
    if (reason === undefined) {
        return { jailed: false };
    }
    const capabilities = capabilitiesOf(input.agent, input.harness);
    if (capabilities.isolation !== "namespace" || capabilities.runtime !== "claude-code") {
        return { refused: `${BECAUSE[reason]}, and only Claude Code can run in one so far. Switch this conversation to a Claude model to continue.`, code: "isolation-unsupported" };
    }
    if (!(await asks.sandboxAvailable())) {
        return { refused: `${BECAUSE[reason]}, and this sandbox cannot build one (bubblewrap with user namespaces). Ask a maintainer to recreate the sandbox.`, code: "isolation-unavailable" };
    }
    return { jailed: true, reason };
};

type ReasonServices = Pick<Services, "sealHouse" | "orgPolicy" | "agents" | "ownerEmail" | "members" | "services" | "logger">;

/**
 * Why any turn here could run in the jail now, or undefined when none could: conversations can be private, or someone
 * below Full access could have one act for them. Read for what a jailed agent may have written, a repository's hooks
 * above all: a person's commit (git/attribution/panel-commit.ts), a push (git/ops/push-run.ts) and an extension's checkout
 * (capabilities/git-checkout.ts) run them only while this is undefined. Unreadable reads as yes.
 */
export const jailMayRun = async (services: ReasonServices): Promise<JailReason | undefined> => {
    const sealed = await sealJailWanted(services).catch((error: Error) => {
        services.logger.warn({ err: error }, "jail: the house rule could not be read, so conversations here are taken as able to be private");
        return true;
    });
    if (sealed) {
        return "private";
    }
    const invitees = await rosterHasInvitees({ ownerEmail: services.ownerEmail, members: services.members, services: services.services }).catch((error: Error) => {
        services.logger.warn({ err: error }, "jail: the roster could not be read, so it is taken as holding someone below Full access");
        return true;
    });
    return invitees ? "invitee" : undefined;
};

/**
 * Why a conversation's turns, and the checks it arms, run in the jail, or undefined when they run as before: private
 * conversations first, since that jails every turn, then who this one acts for, with `also` naming whom a turn starting
 * now adds before the conversation latches them. A roster that cannot be read jails rather than runs open.
 */
export const jailReasonOf = async (
    services: ReasonServices,
    conversationId: string | undefined,
    also: { readonly people?: readonly string[]; readonly services?: readonly string[] } = {},
): Promise<JailReason | undefined> => {
    if (await sealJailWanted(services)) {
        return "private";
    }
    const deps = { ownerEmail: services.ownerEmail, members: services.members, services: services.services, entry: (id: string) => services.agents.entry(id) };
    const invitee = await actsForInvitee(deps, conversationId, also).catch((error: Error) => {
        services.logger.warn({ err: error, conversationId }, "jail: who the conversation acts for could not be read, so its turn runs in the jail");
        return true;
    });
    return invitee ? "invitee" : undefined;
};

type ShellServices = Pick<Services, "sealHouse" | "orgPolicy" | "agents" | "workspace" | "config" | "sshAgent">;
type JailServices = ShellServices & ReasonServices & Pick<Services, "turnIsolation" | "principalChain">;

/** What the conversation of a turn being placed in a jail may reach now, whom the turn itself adds included. */
export const turnAccessOf = (services: Pick<Services, "principalChain" | "members" | "ownerEmail" | "agents">, input: RoutedTurn): Promise<JailAccess | undefined> =>
    jailAccessOf(services, input.conversationId, {
        people: input.owner === undefined ? [] : [input.owner.email],
        services: input.runAs === undefined ? [] : [input.runAs],
        role: { id: input.actsAs },
    });

/**
 * People's shells follow the same rule (terminal/shell-jail.ts): every new one in the jail while it is wanted, with the
 * owner's ssh agent the server hands every pane, and the server's own line back once it is not. Asked before netd opens
 * a terminal, and as each jailed turn is placed, so a shell opened before the jail is ended without waiting for the next.
 */
export const placePeopleShells = async (services: ShellServices, wanted?: boolean): Promise<void> => {
    if (!(wanted ?? (await sealJailWanted(services)))) {
        await disarmShellJail();
        return;
    }
    const jail = { gits: gitsRoot(services.config.historyRoot), sshSocket: services.sshAgent.owner };
    await armShellJail(await peopleShellArgs(services.workspace.root, jail, shellJailFiles().empty));
};

/**
 * Where an unfenced root-mode turn runs while private conversations need the jail: a placement in it, a refusal, or
 * undefined when the jail is not wanted, for the caller to place the turn as before (once the conversation's sessions
 * are back in the shared store, if an earlier turn moved them out).
 */
export const jailedPlacementOf = async (
    services: JailServices,
    input: RoutedTurn,
    localCwd: string,
    sshSocket: string | undefined,
    notes: AnchorOptions,
): Promise<TurnPlacement | IsolationRefusal | undefined> => {
    const also = { people: input.owner === undefined ? [] : [input.owner.email], services: input.runAs === undefined ? [] : [input.runAs] };
    const decision = await jailDecision(
        { wanted: () => jailReasonOf(services, input.conversationId, also), sandboxAvailable: () => services.turnIsolation.sandboxAvailable() },
        input,
    );
    if ("refused" in decision) {
        return decision;
    }
    const id = input.conversationId;
    const entry = services.agents.entry(id);
    if (!decision.jailed) {
        if (entry !== undefined) {
            await leaveJailStore(services.workspace.root, services.config.historyRoot, { id, identity: entry.identity });
        }
        return undefined;
    }
    if (decision.reason === "private") {
        void placePeopleShells(services, true).catch((error) => services.logger.warn({ err: error }, "jail: people's shells could not be placed in it"));
    }
    // The store the jailed turn's runtime writes: the conversation's own, its current session moved in first.
    const sessions = await enterJailStore(services.workspace.root, services.config.historyRoot, { id, sessionId: entry?.sessionId, identity: entry?.identity ?? {} });
    const base = await services.turnIsolation.planFor(localCwd, undefined);
    const plan = jailPlanOf(base, sessions, { gits: gitsRoot(services.config.historyRoot), ...opt("sshSocket", sshSocket) });
    // Read before the jail is made, so what is taken back while it starts is taken from it too.
    const access = await turnAccessOf(services, input);
    return { plan, anchor: await startAnchor(plan, notes), ...opt("access", access) };
};
