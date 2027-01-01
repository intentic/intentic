import { join } from "node:path";
import { resolveGuardrail } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import { controlTokensDocument, fileControlTokens } from "../auth/tokens/control-tokens.js";
import { capabilitiesDocument, fileCapabilitiesStore } from "../capabilities/capabilities-store.js";
import { fileGuardrails, guardrailsDocument } from "../guardrails/guardrails-store.js";
import type { StateRoots } from "../store/evolution/state-convergence.js";
import { openDocument } from "../store/open-document.js";
import { updatePolicyDocument } from "../system/updates/update-policy.js";
import { skippedUpdateDocument } from "../system/updates/update-skip.js";
import { readWorkspaceFile } from "../workspace/files/workspace-files.js";
import { builtOnHere } from "./built-on-here.js";

/* WHETHER THIS VERSION MAY BE PUT IN WHILE NOBODY IS HERE TO PRESS, read off a sandbox that is asleep. (2027-01-01) A
 * cloud sandbox updates itself when it is awake and quiet (update-when-quiet.ts), and most are awake only while somebody
 * works in them, so a person who came back after a week had the week-old version and its bugs. The platform now moves a
 * sleeping one, and the owner's say lives on the sandbox's own disk, so the planner it runs there anyway answers this too:
 * `yes`, or the first thing that keeps it. The same rules as the sandbox's own, except that one something was built on is
 * left to itself whatever the release's notes say: only it knows which releases it skipped over. */
export type UnaskedAnswer = "yes" | "off" | "paused" | "skipped" | "guardrails" | "built-on" | "unread";

interface UnaskedQuestion {
    readonly roots: StateRoots;
    // The version asked about: the build that asks.
    readonly version: string;
    readonly now?: number | undefined;
}

const restartAsks = async (roots: StateRoots): Promise<boolean> => {
    const { guardrails } = await fileGuardrails(join(roots.auth, guardrailsDocument.path)).get();
    return resolveGuardrail(guardrails, "sandbox.restart").rule !== "allow";
};

const builtOn = (roots: StateRoots): Promise<boolean> =>
    builtOnHere(
        {
            workspace: { root: roots.workspace },
            files: { read: readWorkspaceFile },
            capabilities: fileCapabilitiesStore(join(roots.workspace, capabilitiesDocument.path)),
            // Nothing the image ships counts as built on it, so its own extensions need no listing.
            config: { extensionsDir: "", historyRoot: roots.history },
        },
        fileControlTokens(join(roots.history, controlTokensDocument.path)),
    );

export const unaskedUpdate = async ({ roots, version, now = Date.now() }: UnaskedQuestion): Promise<UnaskedAnswer> => {
    try {
        const [policy, skip] = await Promise.all([
            openDocument(updatePolicyDocument, join(roots.history, updatePolicyDocument.path), { fallback: () => ({}) }).state(),
            openDocument(skippedUpdateDocument, join(roots.history, skippedUpdateDocument.path), { fallback: () => ({}) }).state(),
        ]);
        if (policy.unreadable || skip.unreadable) {
            return "unread";
        }
        if (policy.value.auto === false) {
            return "off";
        }
        if (policy.value.pausedUntil !== undefined && policy.value.pausedUntil > now) {
            return "paused";
        }
        if (skip.value.version === version) {
            return "skipped";
        }
        if (await restartAsks(roots)) {
            return "guardrails";
        }
        return (await builtOn(roots)) ? "built-on" : "yes";
    } catch {
        // A file that cannot be opened at all: the plan beside this answer must still be printed.
        return "unread";
    }
};
