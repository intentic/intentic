import { createBackoff, Latest, pollFor } from "@intentic/base/async";
import type { KeyedProvider } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import type { TranslatorVerification } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { shallowRef } from "vue";

/* ACCOUNTS THEIR OWNER IS VERIFYING ON THE PROVIDER'S PAGE, each followed on its own from the press that opened its page
   until the provider serves it again. The provider calls nobody back, so each is asked about: on every return to this
   window, and while it stays in view, which hears of one finished on a phone or in a window beside it.

   Nothing here holds a press. Until 2026-12-27 one flag stood for the whole provider: once any page had been opened, every
   return re-measured every account of every provider, and until that landed each Verify on the panel span, was dead to a
   press, and did it again at the next return for as long as one account was left unverified. */

/** One account, as its provider's list names it. */
export interface VerifiedAccount {
    readonly provider: KeyedProvider;
    readonly name: string;
}

/** What the provider says of one account when asked: it is served, its owner is still wanted, or there was no answer. */
export type VerificationAnswer = TranslatorVerification[`verification`];

/** Where one account stands since its page was opened: not asked yet, being asked, or as the last answer left it. */
export type VerificationPhase = `opened` | `asking` | Exclude<VerificationAnswer, `clear`>;

export interface VerificationSeams {
    /** Asks about one account; a throw is no answer. */
    readonly ask: (account: VerifiedAccount) => Promise<VerificationAnswer>;
    /** Whether the account's row still wants its owner, however this window came to know. */
    readonly wanted: (account: VerifiedAccount) => boolean;
    /** The provider serves it again: reads what the rows are drawn from, so they say so at once. */
    readonly cleared: (account: VerifiedAccount) => Promise<void>;
    /** The provider still wants its owner, and may have handed back a newer link: reads the row once on return so Open again follows it. */
    readonly renewed?: (account: VerifiedAccount) => Promise<void>;
    readonly shown: () => boolean;
    /** The wait between two questions about one account, ended early by the signal. */
    readonly wait: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
}

// How long an account is followed from its last press. A page nobody came back from is let go then: its row offers Verify
// as it did before, and the sandbox's own sweeps still notice one finished later.
const FOLLOWED_MS = 20 * 60_000;
// Close together at first, for a provider that takes a moment to hear what its own page was told, then once a minute.
const ASK_AGAIN = { floorMs: 4_000, capMs: 60_000 };

export interface Verifications {
    /** The reader went to this account's page. Pressed again, it is followed for as long again. */
    readonly opened: (account: VerifiedAccount) => void;
    /** Where the account stands; undefined for one whose page was not opened from here lately. */
    readonly phaseOf: (account: VerifiedAccount) => VerificationPhase | undefined;
    /** The reader is back: every account still wanted is asked about now, each on its own. */
    readonly returned: () => void;
    /** Drops this provider's finished ones, whose rows have said so to a reader who then left them. */
    readonly forgetFinished: (provider: KeyedProvider) => void;
    readonly dispose: () => void;
}

interface Followed {
    readonly account: VerifiedAccount;
    readonly until: number;
    readonly asks: Latest;
}

const keyOf = ({ provider, name }: VerifiedAccount): string => `${provider}:${name}`;

export const createVerifications = (seams: VerificationSeams): Verifications => {
    const phases = shallowRef<ReadonlyMap<string, VerificationPhase>>(new Map());
    const following = new Map<string, Followed>();

    const say = (key: string, phase: VerificationPhase): void => {
        if (phases.value.get(key) !== phase) {
            phases.value = new Map(phases.value).set(key, phase);
        }
    };
    const drop = (key: string): void => {
        following.get(key)?.asks.abort();
        following.delete(key);
        phases.value = new Map([...phases.value].filter(([held]) => held !== key));
    };

    // Asks until the account is served, its time is up, the window goes out of view or a newer return takes over. Only what
    // a return asked is said on the row, and only its first question is shown under way, so a waiting row does not flicker
    // and one whose page was just opened is not told off for being unfinished.
    const follow = async ({ account, until, asks }: Followed, back: boolean): Promise<void> => {
        const key = keyOf(account);
        const signal = asks.next();
        const pause = createBackoff(ASK_AGAIN);
        let refreshedLink = false;
        if (back) {
            say(key, `asking`);
        }
        // allow(product-polling): the owner verifies on the provider's site, which tells nobody here; it stops out of view, slows to once a minute, and a return asks at once
        const outcome = await pollFor(
            async () => {
                if (!seams.wanted(account)) {
                    return true;
                }
                if (!seams.shown()) {
                    asks.abort();
                    return undefined;
                }
                // no answer is said on the row, and the next question asks again.
                const answer = await seams.ask(account).catch((): VerificationAnswer => `unanswered`);
                if (signal.aborted) {
                    return undefined;
                }
                if (answer === `clear`) {
                    await seams.cleared(account);
                    if (!seams.wanted(account)) {
                        return true;
                    }
                }
                if (back) {
                    // Refresh the row once per return so Open again gets the renewed verification link instead of repeating an expired one.
                    if (answer === `wanted` && !refreshedLink) {
                        refreshedLink = true;
                        await seams.renewed?.(account)?.catch(() => undefined);
                        if (signal.aborted) {
                            return undefined;
                        }
                    }
                    // Cleared where the row could not be read again: asked about once more, rather than claiming either way.
                    say(key, answer === `clear` ? `unanswered` : answer);
                }
                return undefined;
            },
            {
                intervalMs: ASK_AGAIN.capMs,
                until,
                signal,
                delayFirst: !back,
                retryOnError: true,
                wait: (ms, stop) => seams.wait(Math.min(ms, pause.next()), stop),
            },
        );
        if (outcome.kind === `expired`) {
            drop(key);
        }
    };

    return {
        opened: (account) => {
            const key = keyOf(account);
            following.get(key)?.asks.abort();
            const entry = { account, until: Date.now() + FOLLOWED_MS, asks: new Latest() };
            following.set(key, entry);
            say(key, `opened`);
            void follow(entry, false);
        },
        phaseOf: (account) => phases.value.get(keyOf(account)),
        returned: () => {
            if (!seams.shown()) {
                return;
            }
            for (const [key, entry] of following) {
                if (!seams.wanted(entry.account)) {
                    continue;
                }
                if (Date.now() >= entry.until) {
                    drop(key);
                } else if (phases.value.get(key) !== `asking`) {
                    // Not one already being asked about: focus and visibility both announce the same return.
                    void follow(entry, true);
                }
            }
        },
        forgetFinished: (provider) => {
            for (const [key, { account }] of following) {
                if (account.provider === provider && !seams.wanted(account)) {
                    drop(key);
                }
            }
        },
        dispose: () => {
            for (const { asks } of following.values()) {
                asks.abort();
            }
            following.clear();
        },
    };
};
