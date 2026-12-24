import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef, inject, type InjectionKey } from "vue";
import { cancelHarness, type HarnessAttempt, harnessAttempts, signOutHarness, startHarness } from "../../../../models/conversations/accounts/computerSignIn";
import type { ComputerHarness } from "../../../../models/providers/computer/computerHarnesses";

/* WHERE ONE CODING AGENT'S SET UP OR SIGN IN STANDS, IN WORDS (computerSignIn.ts runs it). One attempt per harness,
   whichever surface pressed: the picker's lane (ComputerLaneStatus.vue) and the card above the composer
   (ComputerHarnessProgress.vue) say the same thing about it, in the same few words.

   A press runs two steps: the program is fetched onto this computer (Install, minutes on a slow line), then its own
   sign-in runs in the browser here (Sign in). The sidecar answers the press only once both have started, so the step is
   read off what the press was for and how far it has got: still unanswered on a program not here yet is installing,
   still unanswered on one that is here is starting its sign-in, answered is waiting on the browser. */

/** What the presses do: start an agent's set up and sign in, stop waiting on it, or sign it out of its account. */
export interface HarnessPresses {
    readonly start: (id: AgentProvider) => Promise<void>;
    readonly cancel: (id: AgentProvider) => void;
    readonly signOut: (id: AgentProvider) => Promise<void>;
}

/** The presses, as computerSignIn.ts runs them unless a suite hands its own. */
export const HARNESS_PRESSES: InjectionKey<HarnessPresses> = Symbol(`intentic.harness-presses`);
export const useHarnessPresses = (): HarnessPresses => inject(HARNESS_PRESSES, { start: startHarness, cancel: cancelHarness, signOut: signOutHarness });

/** The two steps a press runs, in order. A program already on this computer starts at the second. */
export type HarnessStep = `install` | `signIn`;

export interface HarnessAttemptView {
    readonly attempt: ComputedRef<HarnessAttempt | undefined>;
    /** Asked and not answered yet, or waiting on the browser on this computer. */
    readonly busy: ComputedRef<boolean>;
    /** The step it is on while busy. */
    readonly step: ComputedRef<HarnessStep | undefined>;
    /** What is happening meanwhile, in a few words: installing, starting its sign-in, or waiting on the browser. */
    readonly working: ComputedRef<string>;
    /** When it was pressed, while busy. */
    readonly since: ComputedRef<number | undefined>;
    /** The sign-in page's address, where the harness printed one. */
    readonly pageUrl: ComputedRef<string | undefined>;
    /** Why it ended without the agent running, in one short line, once it has. */
    readonly failure: ComputedRef<string | undefined>;
    /** The press that unlocks it, whole ("Set up Codex on this computer"), and short, where its lane already names it. */
    readonly pressLabel: ComputedRef<string>;
    readonly shortLabel: ComputedRef<string>;
}

// A reason as the sidecar or the harness wrote it can run to a paragraph or a stack: its first line says it.
export const firstLine = (reason: string): string => reason.split(`\n`).find((line) => line.trim() !== ``)?.trim() ?? reason;

export const useHarnessAttempt = (harness: () => ComputerHarness | undefined): HarnessAttemptView => {
    const named = computed(() => ({ harness: harness()?.label ?? `` }));
    const settingUp = computed(() => harness()?.standing === `setUp`);
    const attempt = computed(() => {
        const id = harness()?.id;
        return id === undefined ? undefined : harnessAttempts.value[id];
    });
    const busy = computed(() => attempt.value?.phase === `starting` || attempt.value?.phase === `waiting`);
    const step = computed((): HarnessStep | undefined => {
        if (!busy.value) {
            return undefined;
        }
        return attempt.value?.phase === `starting` && settingUp.value ? `install` : `signIn`;
    });
    return {
        attempt,
        busy,
        step,
        working: computed(() => {
            if (attempt.value?.phase === `waiting`) {
                return t(`chat.computer.harness.inBrowser`);
            }
            return step.value === `install` ? t(`chat.computer.harness.installing`) : t(`chat.computer.harness.starting`);
        }),
        since: computed(() => (attempt.value?.phase === `starting` || attempt.value?.phase === `waiting` ? attempt.value.since : undefined)),
        pageUrl: computed(() => (attempt.value?.phase === `waiting` && attempt.value.url !== `` ? attempt.value.url : undefined)),
        failure: computed(() => {
            const ended = attempt.value;
            if (ended?.phase !== `failed`) {
                return undefined;
            }
            const said = { ...named.value, reason: firstLine(ended.error) };
            return settingUp.value ? t(`chat.computer.harness.failedSetUp`, said) : t(`chat.computer.harness.failedSignIn`, said);
        }),
        pressLabel: computed(() => (settingUp.value ? t(`chat.computer.harness.setUp`, named.value) : t(`chat.computer.harness.signIn`, named.value))),
        shortLabel: computed(() => (settingUp.value ? t(`chat.computer.picker.setUp`) : t(`chat.computer.picker.signIn`))),
    };
};
