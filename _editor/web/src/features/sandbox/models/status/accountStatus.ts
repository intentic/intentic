import { newestRefusal } from "@intentic/sandbox-contract/models/plan-pools";
import { providerHas } from "@intentic/sandbox-contract/models/providers/provider-traits";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { AccountState } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { formatClock, formatDayMonthTime } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { HintLane } from "../../../../components/hint/hintLanes";
import { formatReset, refusalsOf } from "../../../../models/providers/usage/usageStatus";
import { spentLine } from "../accountRows";
import type { VerificationPhase } from "../verifications";

/* WHY AN ACCOUNT IS NOT SERVING, READ AT A GLANCE. The row says it in one line that fits a phone; what to do about it, and
   the provider's own sentence, stand in the card that opens on that line (AccountWhyCard.vue). Until 2026-12-27 the row
   printed all of it: Google's ask for an account's owner ran to 240 letters, cut mid-sentence beside the buttons on a
   desktop and filling the screen on a phone. */

/** The card behind a status line: what brings the account back, drawn, then the provider's words where it gave some. */
export interface AccountWhy {
    readonly title: string;
    readonly lanes: readonly HintLane[];
    readonly said?: string | undefined;
    /** When the refusal behind it was handed down, where one is on file. */
    readonly since?: string | undefined;
}

export interface AccountStatus {
    readonly line: string;
    /** The provider is being asked about this account now. */
    readonly busy?: boolean | undefined;
    /** Good news: the account came back while its reader was here. */
    readonly good?: boolean | undefined;
    readonly why?: AccountWhy | undefined;
}

export interface StatusFacts {
    readonly provider: AgentProvider;
    /** The provider as the panel names it. */
    readonly name: string;
    readonly state: AccountState;
    readonly account: { readonly id: string; readonly label: string };
    /** Signed out with nothing on file to say why. */
    readonly signedOut: boolean;
    /** Where its verification stands, once its page was opened from here (verifications.ts). */
    readonly verification?: VerificationPhase | undefined;
    /** The presses this row draws for its reader, so a card never names a button that is not there. */
    readonly presses: { readonly verify: boolean; readonly reconnect: boolean };
}

// The letters a status line holds on a 390px phone, past the row's dot and paddings.
const LINE_LETTERS = 40;

/** Whether words nobody here wrote are short enough to be the line themselves. */
export const fitsLine = (words: string): boolean => words.length <= LINE_LETTERS;

type Blocked = Extract<AccountState, { kind: `blocked` }>;

const servesAgain = () => ({ icon: `check`, text: t(`sandbox.accountStatus.servesAgain`), tone: `good` }) as const;

// Each its own sentence, so a list of accounts being verified side by side says how far every one of them is.
const verifyLine = (phase: VerificationPhase | undefined): string => {
    switch (phase) {
        case undefined:
            return t(`sandbox.accountStatus.verify.line`);
        case `opened`:
            return t(`sandbox.accountStatus.verify.opened`);
        case `asking`:
            return t(`sandbox.accountStatus.verify.asking`);
        case `wanted`:
            return t(`sandbox.accountStatus.verify.notYet`);
        case `unanswered`:
            return t(`sandbox.accountStatus.verify.unanswered`);
    }
};

const verifyStatus = ({ account, presses, verification }: StatusFacts): AccountStatus => ({
    line: verifyLine(verification),
    busy: verification === `asking`,
    why: {
        title: t(`sandbox.accountStatus.verify.title`),
        lanes: [
            {
                name: presses.verify ? t(`sandbox.accountStatus.verify.you`) : t(`sandbox.accountStatus.verify.owner`),
                steps: [
                    ...(presses.verify ? [{ icon: `external-link`, text: t(`sandbox.aiAccountSection.verify`) } as const] : []),
                    { icon: `user`, text: t(`sandbox.accountStatus.signInAs`, { label: account.label }) },
                    { icon: `mobile`, text: t(`sandbox.accountStatus.verify.phone`) },
                ],
            },
            {
                name: t(`sandbox.accountStatus.verify.then`),
                steps: [
                    { icon: `arrow-left`, text: t(`sandbox.accountStatus.verify.comeBack`) },
                    ...(presses.reconnect ? [{ icon: `sign-in`, text: t(`ui.action.reconnect`) } as const] : []),
                    servesAgain(),
                ],
            },
        ],
    },
});

// The moment as the card says it: the clock for today, the day and the clock before that.
const sinceWords = (at: number, now: number): string => (new Date(at).toDateString() === new Date(now).toDateString() ? formatClock(at) : formatDayMonthTime(at));

const offStatus = ({ provider, account }: StatusFacts, { reason }: Blocked, now: number): AccountStatus => {
    // The refusals on file as the verdict door holds them: the daemon's judged capacity, else the refusals feed.
    const at = newestRefusal(refusalsOf(provider).filter((refusal) => refusal.kind === `entitlement` && refusal.account === account.id))?.at;
    return {
        line: t(`sandbox.accountStatus.off.line`),
        why: {
            title: t(`sandbox.accountStatus.off.title`),
            lanes: [
                {
                    name: t(`sandbox.accountStatus.off.fixes`),
                    apart: true,
                    steps: [
                        { icon: `users`, text: t(`sandbox.accountStatus.off.admin`), tone: `good` },
                        { icon: `credit-card`, text: t(`sandbox.accountStatus.off.plan`), tone: `good` },
                    ],
                },
            ],
            said: reason,
            since: at === undefined ? undefined : t(`sandbox.accountStatus.since`, { when: sinceWords(at, now) }),
        },
    };
};

const restingStatus = ({ name }: StatusFacts, { reason, until }: Blocked): AccountStatus => {
    const when = until === undefined ? undefined : formatReset(until);
    return {
        line: when === undefined ? t(`sandbox.accountStatus.resting.line`) : t(`sandbox.accountStatus.resting.lineUntil`, { when }),
        why: {
            title: t(`sandbox.accountStatus.resting.title`),
            lanes: [{ steps: [{ icon: `clock`, text: when ?? t(`sandbox.accountStatus.resting.lifts`, { provider: name }) }, servesAgain()] }],
            said: reason,
        },
    };
};

// A Google account with no project: Google's own onboarding has to be finished before a new sign-in is any use.
const setupStatus = ({ account }: StatusFacts, { reason }: Blocked): AccountStatus => ({
    line: t(`sandbox.accountStatus.setup.line`),
    why: {
        title: t(`sandbox.accountStatus.setup.title`),
        lanes: [
            {
                steps: [
                    { icon: `sign-out`, text: t(`ui.action.disconnect`) },
                    { icon: `external-link`, text: `antigravity.google.com`, mono: true },
                    { icon: `user`, text: t(`sandbox.accountStatus.signInAs`, { label: account.label }) },
                    { icon: `check`, text: t(`sandbox.accountStatus.connectAgain`), tone: `good` },
                ],
            },
        ],
        said: reason,
    },
});

const signInStatus = ({ account, signedOut, presses }: StatusFacts, { reason }: Blocked): AccountStatus => {
    if (signedOut) {
        return { line: t(`sandbox.aiAccountSection.signedOut`) };
    }
    if (fitsLine(reason)) {
        return { line: reason };
    }
    return {
        line: t(`sandbox.accountStatus.signIn.line`),
        why: {
            title: t(`sandbox.accountStatus.signIn.title`),
            lanes: [
                {
                    steps: [
                        ...(presses.reconnect
                            ? [{ icon: `sign-in`, text: t(`ui.action.reconnect`) } as const]
                            : ([
                                  { icon: `sign-out`, text: t(`ui.action.disconnect`) },
                                  { icon: `sign-in`, text: t(`sandbox.accountStatus.connectAgain`) },
                              ] as const)),
                        { icon: `user`, text: t(`sandbox.accountStatus.signInAs`, { label: account.label }) },
                        servesAgain(),
                    ],
                },
            ],
            said: reason,
        },
    };
};

/** An account's status line and the card behind it, or nothing for one that is serving. */
export const accountStatus = (facts: StatusFacts, now: number = Date.now()): AccountStatus | undefined => {
    const { provider, state } = facts;
    if (state.kind !== `blocked`) {
        const line = spentLine(state);
        return line !== undefined ? { line } : facts.verification === undefined ? undefined : { line: t(`sandbox.accountStatus.verify.done`), good: true };
    }
    switch (state.fix) {
        case `verify`:
            return verifyStatus(facts);
        case `admin`:
            return offStatus(facts, state, now);
        case `wait`:
            return restingStatus(facts, state);
        case `reconnect`:
            return providerHas(provider, `needsProject`) && !facts.signedOut ? setupStatus(facts, state) : signInStatus(facts, state);
        case `plan`:
            return { line: state.reason };
    }
};
