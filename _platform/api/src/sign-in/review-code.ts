import { SIGN_IN_CODE_LENGTH } from "@intentic/constants";
import type { Config } from "../config.js";

/* THE STORE REVIEWER'S SIGN-IN CODE (2026-12-23). Google Play wants sign-in details that work every time, with no inbox
 * to read, and this platform has no passwords. So one address (SIGN_IN_REVIEW_EMAIL) is always given the same code
 * (SIGN_IN_REVIEW_CODE), and it is never mailed. Everything else about signing in stays: a code is asked for first, it
 * expires, it dies after a few wrong tries, and the address has an hourly allowance (../sign-in.ts), which is what bounds
 * guessing at a code that never changes. Changing or emptying the two variables ends it at the next start. */

const addressesOf = (list: string): string[] => list.split(`,`).map((entry) => entry.trim().toLowerCase());

// Why the two variables give nobody a standing code, for the boot log; undefined when both are unset or both are right.
export const reviewCodeProblem = (config: Pick<Config, `signIn` | `admin` | `hosted`>): string | undefined => {
    const email = config.signIn.reviewEmail.trim().toLowerCase();
    const code = config.signIn.reviewCode;
    if (email === `` && code === ``) {
        return undefined;
    }
    if (email === `` || code === ``) {
        return `SIGN_IN_REVIEW_EMAIL and SIGN_IN_REVIEW_CODE go together: one of them is unset`;
    }
    if (!new RegExp(`^\\d{${SIGN_IN_CODE_LENGTH}}$`, `u`).test(code)) {
        return `SIGN_IN_REVIEW_CODE must be ${SIGN_IN_CODE_LENGTH} digits, what the sign-in form takes`;
    }
    // A code that never changes and is written in a store's console must not open an operator's account or the canary's.
    if ([...addressesOf(config.admin.emails), ...addressesOf(config.hosted.canaryEmail)].includes(email)) {
        return `SIGN_IN_REVIEW_EMAIL names an operator's address or the canary's: the review account must be its own`;
    }
    return undefined;
};

// The code an address is always given, or undefined for every address but the review account's.
export const reviewCodeFor = (config: Pick<Config, `signIn` | `admin` | `hosted`>, email: string): string | undefined =>
    config.signIn.reviewEmail !== `` &&
    email.trim().toLowerCase() === config.signIn.reviewEmail.trim().toLowerCase() &&
    reviewCodeProblem(config) === undefined
        ? config.signIn.reviewCode
        : undefined;
