import type { LiveCalls, LiveFrame, LiveIce, LiveInvite, LiveJoin, LiveSay, LiveSeated, LiveStart, S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";

// WHAT A CALL ASKS OF ITS SANDBOX (contracts/live-calls.contract.ts), the only file that names those routes. A call belongs
// to the sandbox it was made at for as long as it lasts, whichever one is on screen meanwhile, so every one of these is
// asked of a sandbox by its id.

export interface CallsApi {
    readonly list: () => Promise<LiveCalls>;
    readonly ice: (contact?: string) => Promise<LiveIce>;
    readonly start: (input: LiveStart) => Promise<LiveSeated>;
    readonly invite: (id: string, input: LiveInvite) => Promise<LiveSeated>;
    readonly join: (id: string, input: LiveJoin) => Promise<LiveSeated>;
    readonly decline: (id: string) => Promise<void>;
    readonly signal: (id: string, said: LiveSay) => Promise<void>;
    readonly leave: (id: string, seat: string) => Promise<void>;
    readonly watch: (id: string, seat: string, after: number, signal: AbortSignal) => Promise<AsyncIterable<LiveFrame>>;
    /** Whom this sandbox knows, for ringing one more of them into a call. */
    readonly contacts: () => Promise<readonly S2sContact[]>;
}

export const callsApiAt = (at: string | undefined): CallsApi => {
    const context = { at };
    return {
        list: () => sandboxRpc.liveCalls.list(undefined, { context }),
        ice: (contact) => sandboxRpc.liveCalls.ice(contact === undefined ? {} : { contact }, { context }),
        start: (input) => sandboxRpc.liveCalls.start(input, { context }),
        invite: (id, input) => sandboxRpc.liveCalls.invite({ id, ...input }, { context }),
        join: (id, input) => sandboxRpc.liveCalls.join({ id, ...input }, { context }),
        decline: async (id) => {
            await sandboxRpc.liveCalls.decline({ id }, { context });
        },
        signal: async (id, said) => {
            await sandboxRpc.liveCalls.signal({ id, ...said }, { context });
        },
        leave: async (id, seat) => {
            await sandboxRpc.liveCalls.leave({ id, seat }, { context });
        },
        watch: (id, seat, after, signal) => sandboxRpc.liveCalls.watch({ id, seat, after }, { context, signal }),
        contacts: async () => (await sandboxRpc.contacts.list(undefined, { context })).contacts,
    };
};
