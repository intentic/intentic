import { retry, sleep } from "@intentic/base/async";
import type { MessageReceipt } from "@intentic/sandbox-contract/schemas/agent";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { orRefusal, SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { type ProcedureInput, sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { unheard } from "../../../client/sandbox/unheard";
import type { Conversation } from "./conversation";

// A message sent again under the same id while no answer comes back: the daemon answers a resend with what it did the
// first time, so trying again can never deliver the words twice. Bounds a network blip, not an outage.
const SEND_ATTEMPTS = 3;
const SEND_RETRY_MS = 500;

// The waits before each resend of a send refused on the way to the daemon (client/sandbox/unheard.ts), doubling, 15 s in
// all: room for the edge to see a sandbox's tunnel back after an edge restart or a dropped carrier, and for netd to see its
// daemon back after a restart. Past that it is no answer, as a request nothing came back for is: the words wait in the outbox.
const RESEND_WAITS_MS = [1_000, 2_000, 4_000, 8_000] as const;

// The one door a conversation's words go through to the sandbox (TurnClient); throws where no answer came at all, the
// refusals written on the way included. A fresh session's origin
// (Conversation.pendingFreshOf) and a branch start (Conversation.pendingFromBranch) ride the first send the daemon takes,
// sent now or booked, and that one alone: a refusal keeps them for the retry, an answer spends them.
export const postTurn = async (
    host: Pick<Conversation, "box" | "pendingFreshOf" | "pendingFromBranch">,
    body: ProcedureInput<`agent.run`>,
    signal: AbortSignal,
): Promise<MessageReceipt | SandboxHttpError> => {
    const freshOf = host.pendingFreshOf.value;
    const fromBranch = host.pendingFromBranch.value;
    const send = () =>
        retry(() => orRefusal(sandboxRpc.agent.run({ ...body, freshOf, fromBranch }, { signal, context: { at: host.box.value } })), {
            attempts: SEND_ATTEMPTS,
            delayMs: (attempt) => SEND_RETRY_MS * attempt,
            signal,
        });
    let receipt = await send();
    // allow(product-polling): retry backoff: a send the edge did not acknowledge is sent again on a fixed short ladder
    for (const waitMs of RESEND_WAITS_MS) {
        // A conversation in the active sandbox calls with no `at`; the edge's verdict is noted under the sandbox's own id.
        if (!unheard(receipt, host.box.value ?? activeSandboxId.value)) {
            break;
        }
        // resends are sequential by definition
        await sleep(waitMs, { signal });
        // A Stop during the wait ends the tries as retry's own wait does, with the signal's reason.
        signal.throwIfAborted();
        receipt = await send();
    }
    if (unheard(receipt, host.box.value ?? activeSandboxId.value)) {
        throw receipt;
    }
    if (!(receipt instanceof SandboxHttpError)) {
        host.pendingFreshOf.value = undefined;
        host.pendingFromBranch.value = undefined;
    }
    return receipt;
};
