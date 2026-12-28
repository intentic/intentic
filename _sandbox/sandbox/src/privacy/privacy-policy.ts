import { FRESH_PRIVACY_SHIELD, type PrivacyShieldPolicy, PrivacyShieldPolicySchema } from "@intentic/sandbox-contract/schemas/privacy";
import { mapValue } from "../store/evolution/conversions.js";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";
import type { Pin } from "../compliance/org-pins.js";

// The owner's privacy shield policy, stored beside the credential gates and host guards (mode 0600, off the workspace)
// for the same reason they are: `.intentic/config/` is agent-editable, and a turn must not be able to switch off the
// shield it is held to. Read fresh on every request and every turn, so a change holds from the next model call.

export const privacyShieldDocument = defineDocument({
    root: "auth",
    path: "privacy-shield.json",
    schema: PrivacyShieldPolicySchema,
    history: [
        // 2026-10-01: images are always sent, their personal data painted over; holding every image back and sending its
        // read text instead both became that.
        mapValue("images", { withhold: "mask", read: "mask" }),
    ],
});

export interface PrivacyPolicyStore {
    // The policy in force. Throws when the file exists but cannot be read: reading it as a default would change the
    // shield without anybody deciding to.
    readonly get: () => Promise<PrivacyShieldPolicy>;
    readonly set: (policy: PrivacyShieldPolicy) => Promise<void>;
    // Hears every write through this store, once it is down; answers the unsubscribe.
    readonly onSet: (listener: () => void) => () => void;
}

export class PrivacyPolicyUnreadableError extends Error {
    constructor(path: string, detail: string) {
        super(`the privacy shield's policy at ${path} could not be read (${detail}); fix or remove it before any model request can be shielded`);
        this.name = "PrivacyPolicyUnreadableError";
    }
}

// `pin` is the organisation's (compliance/org-pins.ts), as for settings.json: reads come back with the pinned items applied,
// a looser file is written back pinned, and a write is stored pinned.
export const filePrivacyPolicy = (path: string, pin?: Pin<PrivacyShieldPolicy>, warn?: (message: string, error: Error) => void): PrivacyPolicyStore => {
    const file = openDocument(privacyShieldDocument, path, {
        // A sandbox that never wrote a policy is a new one: an older one had its off policy written down at boot.
        fallback: (): PrivacyShieldPolicy => ({ ...FRESH_PRIVACY_SHIELD }),
        mode: 0o600,
        // Set aside, a file the owner wrote would be replaced by an off switch.
        onUnreadable: "refuse",
    });
    const listeners = new Set<() => void>();
    return {
        get: async () => {
            const state = await file.state();
            if (state.unreadable) {
                throw new PrivacyPolicyUnreadableError(path, state.detail);
            }
            if (pin === undefined) {
                return state.value;
            }
            const outcome = await pin(state.value);
            if (outcome.loosened.length > 0) {
                void file.update(outcome.reapply).catch((error: Error) => warn?.("privacy: writing the organisation's pinned values back failed", error));
            }
            return outcome.value;
        },
        set: async (policy) => {
            const parsed = PrivacyShieldPolicySchema.parse(policy);
            const stored = pin === undefined ? parsed : (await pin(parsed)).value;
            await file.update(() => stored);
            for (const listener of listeners) {
                listener();
            }
        },
        onSet: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
};
