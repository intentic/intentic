import type { Caller } from "../passwords/callers.js";
import { type Consent, type ConsentAnswer, type ConsentRequest, PROBLEM_LEAD } from "./consent.js";

// ASKING ON INTENTIC OS (2026-12-30), where the system says which program asks (passwords/callers.ts). In Comfort nobody is
// ever asked: what the person's app wants is what the person just did, and a sandbox's signed grant for an entry shared
// with it is what they allowed. In Secure the passphrase is typed on a screen of the system's own (base/passwords.blood),
// which no program of the person's can read or type into. A forgotten one is no end: the PC's recovery key, the one it asks
// to be written down, opens Passwords too, and the system checks it there.

export type ScreenAnswer =
    | { readonly kind: "typed"; readonly text: string }
    // The PC's own recovery key, which the system checked.
    | { readonly kind: "recovery-key" }
    | { readonly kind: "cancelled" }
    // That screen could not be shown: another is there, or there is none.
    | { readonly kind: "unavailable" };

/** The system's own screen, for the request being answered. `problem`: the last try was wrong. */
export type ScreenPrompt = (notice: { readonly title: string; readonly message: string; readonly problem: boolean }) => Promise<ScreenAnswer>;

export interface OsConsentParts {
    readonly caller: () => Caller;
    readonly prompt: ScreenPrompt;
    // The vault key by the service's own secret (service-key.ts).
    readonly ownKey: () => Promise<Buffer | undefined>;
}

const TRIES = 3;
const NOT_THEIRS = "Only the person at this computer can allow that, in Passwords.";

export const osConsent = ({ caller, prompt, ownKey }: OsConsentParts): Consent => {
    const opened = async (request: ConsentRequest, how: "comfort" | "recovery-key"): Promise<ConsentAnswer> => {
        if (!request.unlock) {
            return { ok: true, vaultKey: undefined, how };
        }
        const vaultKey = await ownKey();
        return vaultKey === undefined ? { ok: false, code: "locked", reason: "Passwords' own key on this computer is gone: a backup brings them back." } : { ok: true, vaultKey, how };
    };
    const typed = async (request: ConsentRequest): Promise<ConsentAnswer> => {
        for (let attempt = 1; attempt <= TRIES; attempt++) {
            const answer = await prompt({ title: request.title, message: request.message, problem: attempt > 1 });
            switch (answer.kind) {
                case "cancelled":
                    return { ok: false, code: "declined", reason: "The person at the computer said no." };
                case "unavailable":
                    return { ok: false, code: "busy", reason: "This computer's screen could not ask for the passphrase just now." };
                case "recovery-key":
                    return await opened(request, "recovery-key");
                case "typed": {
                    const vaultKey = await request.opener?.withPassphrase(answer.text);
                    if (vaultKey !== undefined) {
                        return { ok: true, vaultKey, how: "passphrase" };
                    }
                }
            }
        }
        return { ok: false, code: "declined", reason: `${PROBLEM_LEAD} The passphrase was wrong ${String(TRIES)} times.` };
    };
    return {
        hello: undefined,
        ask: async (request) => {
            const isScreen = caller() === "screen";
            if (request.posture !== "secure" && (isScreen || request.granted === true)) {
                return await opened(request, "comfort");
            }
            return isScreen ? await typed(request) : { ok: false, code: request.unlock ? "locked" : "declined", reason: NOT_THEIRS };
        },
    };
};
