import { sandboxRef } from "@intentic/extension-api";
import type { TerminalsList, TerminalSessionSchema } from "@intentic/sandbox-contract/schemas/terminal";
import { computed, type ComputedRef } from "vue";
import type { z } from "zod";
import { optimisticUpdate } from "../../lib/optimistic";
import { queryClient } from "../../lib/queryPersistence";
import { rpcQuery } from "../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { rpcKey } from "../../lib/queryKeys";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";

// Single cache entry shared by the rail badge, background-process rows, and the panel's tab strip. Unpolled: the daemon
// pushes changes instead of each surface polling. A pending entry claims a `web-*` name from creation until the daemon
// lists it or the session ends.

// Exported so the background loader warms the exact entry every surface here observes: the daemon's whole answer.
export const terminalsKey = rpcKey(`system.terminals`);

export type TerminalSession = z.infer<typeof TerminalSessionSchema>;

export const fetchTerminals = (): Promise<TerminalsList> => sandboxRpc.system.terminals();

// How old a read may be and still count as current; mutations bypass it via refreshTerminals.
const FRESH_MS = 1000;

// Claims against one daemon's list, so a switch drops them all.
const pending = sandboxRef<TerminalSession[]>(() => []);

// Claims a name this browser just created, so it appears in the strip and count before tmux has it.
export const addPendingTerminal = (session: TerminalSession): void => {
    if (!pending.value.some((entry) => entry.name === session.name)) {
        pending.value = [...pending.value, session];
    }
};
// Gives up a claim: the tab was killed or its session ended before the daemon ever listed it.
export const dropPendingTerminal = (name: string): void => {
    pending.value = pending.value.filter((entry) => entry.name !== name);
};

// A listed name's claim is spent, so it's filtered here rather than pruned; keeps this pure and safe against a list
// that raced the handshake.
const withPending = (listed: TerminalSession[]): TerminalSession[] => {
    const known = new Set(listed.map((session) => session.name));
    return [...listed, ...pending.value.filter((entry) => !known.has(entry.name))];
};

export const useTerminalsQuery = (): { sessions: ComputedRef<TerminalSession[]>; refetch: () => Promise<unknown> } => {
    const { query } = useSandboxQuery(rpcQuery(`system.terminals`));
    return { sessions: computed(() => withPending(query.data.value?.sessions ?? [])), refetch: () => query.refetch() };
};

// Imperative read behind the tab strip's spawn/kill/restart relists. Cache-first within FRESH_MS; writes the shared
// entry so the badge and process rows stay in step.
export const listTerminals = async (): Promise<TerminalSession[]> => {
    const { sessions: listed } = await queryClient.fetchQuery({ queryKey: terminalsKey, queryFn: fetchTerminals, staleTime: FRESH_MS });
    const known = new Set(listed.map((session) => session.name));
    pending.value = pending.value.filter((entry) => !known.has(entry.name));
    return withPending(listed);
};

// Drops a session from the shared list the moment its kill is issued, ahead of the daemon's confirmation, so the badge
// falls with the tab. A refused kill puts the row straight back, and the list is re-read either way; the refusal is
// the caller's to say.
export const killTerminal = async (name: string): Promise<void> => {
    dropPendingTerminal(name);
    await optimisticUpdate<TerminalsList, unknown>(
        terminalsKey,
        (listed) => ({ ...listed, sessions: listed.sessions.filter((session) => session.name !== name) }),
        () => sandboxRpc.system.killTerminal({ name }),
        { settle: true },
    );
};

// How long a close can be taken back: the daemon's window for the sandbox's own sessions, kept by this browser for the
// ones it closes itself (a computer's, a runner's), and the guess the strip holds until the daemon answers its deadline.
export const UNDO_MS = 10_000;

// The panel's ×: off the shared list the moment it is issued, as a kill is, and ended by the daemon at the answer's
// `closeAt` (epoch ms) unless reopened first. A refused close puts the row back, and the refusal is the caller's to say.
export const closeTerminal = async (name: string): Promise<number> => {
    dropPendingTerminal(name);
    const { closeAt } = await optimisticUpdate<TerminalsList, { closeAt: number }>(
        terminalsKey,
        (listed) => ({ ...listed, sessions: listed.sessions.filter((session) => session.name !== name) }),
        // allow(sandbox-scope): the panel's tabs are the active sandbox's sessions; its cache and tabs reset on a switch
        () => sandboxRpc.system.closeTerminal({ name }),
        { settle: true },
    );
    return closeAt;
};

// Takes a close back while the daemon still holds the session: true then, false once it has been ended. The list is
// re-read either way, so a session that came back is listed again.
export const reopenTerminal = async (name: string): Promise<boolean> => {
    try {
        // allow(sandbox-scope): an Undo after a switch finds nothing held (closeLedger.ts is per sandbox), so never gets here
        const { reopened } = await sandboxRpc.system.reopenTerminal({ name });
        return reopened;
    } finally {
        await refreshTerminals();
    }
};

// Kills what a session runs in front, its shell spared; the list follows on the daemon's own push.
export const forceQuitTerminal = async (name: string): Promise<void> => {
    // allow(sandbox-scope): pressed on a pill of the panel, whose tabs are the active sandbox's sessions
    await sandboxRpc.system.forceQuitTerminal({ name });
};

// Forces the shared entry to catch up with a write the caller just made, instead of waiting for its next poll.
export const refreshTerminals = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: terminalsKey });
};
