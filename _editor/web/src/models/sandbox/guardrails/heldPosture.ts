import { GuardrailPostureSchema, type GuardrailPosture } from "@intentic/sandbox-contract/schemas/guardrails";
import { removeStoredValue, sandboxKeys, storedValue, storeValue } from "@intentic/ui/storage";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { rpcKeyAt } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";

// THE POSTURE A NEW SANDBOX WAS MADE WITH (2026-12-19). The Create dialog asks how careful the sandbox should be beside
// how it runs (features/setup/add/AddSandboxForm.vue), but the guardrails live in the sandbox's own daemon, which does
// not answer until the sandbox has started, minutes later on another machine. So the answer is held in this browser,
// under the sandbox's id, and written the first time that sandbox answers here (shell/WorkspaceRuntime.vue, beside the
// timezone offer). Comfort is what a sandbox starts with, so only Secure is ever held.
//
// Written once and let go: a write that lands, or one the daemon refused for good (a daemon from before guardrails, a
// reader who is not its owner), drops the hold; one that did not reach it (still starting, offline) keeps it for the next
// time the sandbox answers. A person who changes the posture before then is answered by their own change, which a later
// write of the held answer could undo, so any write through the guardrails page lets the hold go too (useGuardrails.ts).

const keyOf = sandboxKeys(`intentic:held-posture:`);

/** Holds the posture a sandbox was made with until it answers; Comfort, its default, holds nothing. */
export const holdPosture = (sandboxId: string, posture: GuardrailPosture): void => {
    if (posture === `secure`) {
        storeValue(keyOf(sandboxId), posture);
    }
};

/** Lets the hold go: written, refused for good, or overtaken by a change of the owner's own. */
export const releasePosture = (sandboxId: string): void => removeStoredValue(keyOf(sandboxId));

const heldFor = (sandboxId: string): GuardrailPosture | undefined => {
    const parsed = GuardrailPostureSchema.safeParse(storedValue(keyOf(sandboxId)));
    return parsed.success ? parsed.data : undefined;
};

// allow(module-state): one write in flight per sandbox, across every caller in this window.
const writing = new Set<string>();

// A refusal the daemon will give again however often it is asked: not found (no guardrails routes), forbidden, invalid.
const refusedForGood = (status: number): boolean => status >= 400 && status < 500 && status !== 408 && status !== 429;

/** Writes the held posture to the sandbox it was made for, once it answers; silent, as the timezone offer is. */
export const writeHeldPosture = async (sandboxId: string): Promise<void> => {
    const posture = heldFor(sandboxId);
    if (posture === undefined || writing.has(sandboxId)) {
        return;
    }
    writing.add(sandboxId);
    try {
        // Named, not the active one: a switch while it is in flight must not write one sandbox's answer into another.
        const view = await sandboxRpc.guardrails.setPosture({ posture }, { context: { at: sandboxId } });
        releasePosture(sandboxId);
        queryClient.setQueryData(rpcKeyAt(sandboxId, `guardrails.get`), view);
    } catch (failure) {
        if (failure instanceof SandboxHttpError && refusedForGood(failure.status)) {
            releasePosture(sandboxId);
        }
    } finally {
        writing.delete(sandboxId);
    }
};
