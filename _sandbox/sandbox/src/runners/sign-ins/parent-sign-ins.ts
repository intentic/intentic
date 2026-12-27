import { errorMessage } from "@intentic/base/errors";
import {
    RunnerSignInAnswerSchema,
    type RunnerSignInCall,
    runnerModelsUrl,
    runnerSignInsUrl,
} from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { forwardModelRequest } from "../../sandboxes/credential-lending.js";
import type { RunnerIdentity } from "../runner-identity.js";
import { LENT_CALLS, type LentStore, type LentStores } from "./lent-stores.js";

// The runner's side of its parent's sign-ins: the stores a composition reads (`lent`), and the two calls behind them.

// A turn is being planned while this is asked: long enough for a parent at the far end of a slow link.
const ASK_TIMEOUT_MS = 20_000;

/** The parent's sign-ins, as this runner reaches them. */
export interface ParentSignIns {
    // One call of one lent store. `lends: false` is a parent from before it lent any, which leaves this daemon its own.
    readonly call: (asked: RunnerSignInCall) => Promise<{ readonly lends: true; readonly value: unknown } | { readonly lends: false }>;
    // One model request, sent on to `source` (runner-protocol.ts runnerModelsUrl) under the credential the parent keeps for it.
    readonly model: (source: string, request: Request, rest: string) => Promise<Response>;
}

// What a turn planned meanwhile says: never that an account is missing, which is what an empty answer would have read as.
const outOfReach = (reason: string): Error =>
    new Error(`This runner could not reach the sandbox it works for to read its sign-ins (${reason}). Send again once it is back.`);

export const parentSignIns = (identity: Pick<RunnerIdentity, "parentUrl" | "token">, fetchImpl: typeof fetch = fetch): ParentSignIns => ({
    call: async (asked) => {
        let response: Response;
        try {
            response = await fetchImpl(runnerSignInsUrl(identity.parentUrl), {
                method: "POST",
                headers: { authorization: `Bearer ${identity.token}`, "content-type": "application/json" },
                body: JSON.stringify(asked),
                signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
            });
        } catch (error) {
            throw outOfReach(errorMessage(error));
        }
        if (response.status === 404) {
            return { lends: false };
        }
        if (!response.ok) {
            throw outOfReach(`it answered ${String(response.status)}`);
        }
        return { lends: true, value: RunnerSignInAnswerSchema.parse(await response.json()).value };
    },
    model: (source, request, rest) =>
        forwardModelRequest(request, `${runnerModelsUrl(identity.parentUrl, source)}${rest}`, { authorization: `Bearer ${identity.token}` }, fetchImpl),
});

/**
 * A store every loop reads, as this daemon composes it: its own calls on a sandbox, the parent's on a runner. `parent` is
 * read per call, since a runner enrolls long after its stores are built. What the parent does not lend stays `own`.
 */
export const lent = <S extends LentStore, T extends LentStores[S]>(name: S, own: T, parent: () => ParentSignIns | undefined): T => {
    // SAFETY: LENT_CALLS lists each lent store's own members, every one an async function, so each is replaced by one of its shape.
    const calls = own as unknown as Readonly<Record<string, (...args: unknown[]) => Promise<unknown>>>;
    const asked = Object.keys(LENT_CALLS[name]).map((call) => [
        call,
        async (...args: unknown[]): Promise<unknown> => {
            const answer = await parent()?.call({ store: name, call, args });
            return answer?.lends === true ? answer.value : await calls[call]?.(...args);
        },
    ]);
    return { ...own, ...Object.fromEntries(asked) };
};
