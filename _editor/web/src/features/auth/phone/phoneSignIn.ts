import { renderSVG } from "uqr";
import { computed, onScopeDispose, ref, shallowRef, toValue, watch, type MaybeRefOrGetter } from "vue";
import { usePoll } from "@intentic/ui/async";
import { apiClient } from "../../../lib/useApi";
import { phoneSignInLink } from "./phoneLink";

/* SIGNING IN ON THE READER'S PHONE (2026-12-21). Intentic OS's screen has no browser to finish Google's sign-in in, and the
   emailed code signs in to the platform without a Google proof, which a sandbox bound with Google asks for: the owner got
   in and stopped at their own sandbox's wall. The desktop app's sign-in already finishes in a browser that is not the
   window that asked. /desktop-auth parks a hand-off on the platform under a challenge, and whoever holds the challenge's
   verifier finds it (desktop.routes.ts `pending`) and redeems it (redeemHandoff.ts). So this page mints the attempt itself,
   draws /desktop-auth as a QR code, the reader's phone signs in there with whatever that browser can do (Google, its
   second factor, a passkey, an emailed code), and this page takes the hand-off where it stands (signInDialog.ts
   `arriveFromPhone`). The verifier never leaves this page; the code carries only the challenge and a nonce (phoneLink.ts). */

/** One attempt: what the phone opens, and the verifier only this page holds. */
export interface PhoneAttempt {
    readonly state: string;
    readonly verifier: string;
    readonly challenge: string;
    /** The /desktop-auth page the code opens (phoneLink.ts). */
    readonly link: string;
    readonly expiresAt: number;
}

/** How long one code is good for: past it the code is dropped and a press draws a new one. */
export const PHONE_ATTEMPT_MS = 10 * 60_000;
/** How often the platform is asked whether the phone parked a hand-off; the app's own wait asks as often (auth.rs). */
export const PHONE_POLL_MS = 3_000;

const base64url = (bytes: Uint8Array): string =>
    btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, `-`)
        .replace(/\//g, `_`)
        .replace(/=+$/, ``);

/** The challenge the platform keys the hand-off by: base64url SHA-256 of the verifier, as desktop.routes.ts `challengeOf`. */
export const challengeOf = async (verifier: string): Promise<string> =>
    base64url(new Uint8Array(await crypto.subtle.digest(`SHA-256`, new TextEncoder().encode(verifier))));

/** A fresh attempt: 32 random bytes of verifier (43 characters, the contract's least), its challenge, and a nonce. */
export const mintPhoneAttempt = async (origin: string, base: string, now = Date.now()): Promise<PhoneAttempt> => {
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
    const challenge = await challengeOf(verifier);
    return { state, verifier, challenge, link: phoneSignInLink(origin, base, state, challenge), expiresAt: now + PHONE_ATTEMPT_MS };
};

/** The code drawn from the link alone, black on white whatever the theme: a camera reads dark on light. */
const phoneCodeSvg = (link: string): string => renderSVG(link, { border: 2, whiteColor: `#ffffff`, blackColor: `#000000` });

/** The platform's answer for one attempt: the hand-off the phone parked under its challenge, once it has. */
export type AskPlatform = (verifier: string) => Promise<{ readonly handoff?: string }>;
const askPlatform: AskPlatform = (verifier) => apiClient.desktop.pending({ verifier });

/**
 * The code and its wait, while `active` holds: an attempt minted as it turns on, the platform asked every few seconds
 * whether the phone parked a hand-off, and `arrive` handed the hand-off and its verifier once it has. Turning off, or the
 * scope ending, forgets the attempt; past its lifetime it is dropped and `expired` says so until `renew`.
 */
export const usePhoneSignIn = (
    active: MaybeRefOrGetter<boolean>,
    arrive: (handoff: string, verifier: string) => Promise<void>,
    ask: AskPlatform = askPlatform,
) => {
    const attempt = shallowRef<PhoneAttempt | undefined>(undefined);
    const expired = ref(false);
    const arriving = ref(false);
    let deadline: ReturnType<typeof setTimeout> | undefined;

    // `true` ends the wait: the attempt is gone (forgotten, or spent here).
    const look = async (): Promise<boolean> => {
        const held = attempt.value;
        if (held === undefined) {
            return true;
        }
        const { handoff } = await ask(held.verifier);
        if (handoff === undefined || attempt.value !== held) {
            return attempt.value !== held;
        }
        // Spent once: the hand-off is single-use, so the code goes as the redemption starts.
        clearTimeout(deadline);
        attempt.value = undefined;
        arriving.value = true;
        try {
            await arrive(handoff, held.verifier);
        } finally {
            arriving.value = false;
        }
        return true;
    };
    // allow(product-polling): the platform parks the phone's hand-off with no push to a page that has no session; asked only while the code is on screen, ten minutes at most
    const poll = usePoll({ everyMs: PHONE_POLL_MS, check: look, immediate: false });

    const forget = (): void => {
        poll.stop();
        clearTimeout(deadline);
        attempt.value = undefined;
    };

    // Only the newest renew's attempt is drawn: one turned off, or overtaken by another, while it minted is dropped.
    let generation = 0;
    const renew = async (): Promise<void> => {
        forget();
        expired.value = false;
        const mine = ++generation;
        const minted = await mintPhoneAttempt(location.origin, import.meta.env.BASE_URL);
        if (mine !== generation || !toValue(active)) {
            return;
        }
        attempt.value = minted;
        poll.start(PHONE_ATTEMPT_MS);
        deadline = setTimeout(() => {
            if (attempt.value === minted) {
                forget();
                expired.value = true;
            }
        }, PHONE_ATTEMPT_MS);
    };

    watch(
        () => toValue(active),
        (on) => {
            if (on) {
                void renew();
                return;
            }
            generation += 1;
            forget();
            expired.value = false;
        },
        { immediate: true },
    );
    onScopeDispose(forget);

    const code = computed(() => (attempt.value === undefined ? `` : phoneCodeSvg(attempt.value.link)));
    return { attempt, code, expired, arriving, renew };
};
