import { type FixStanceLook, fixStanceLook, fixStanceWords } from "@intentic/extension-ui";
import { t } from "../i18n.js";
import { type MainFailureStory, type MainFailureView, type RestingPill, restingPillOf } from "./mainFailures";

// WHO HAS A FAILING MAIN LINE, as the one pill in its block's title row (MainFailureBanner.vue): the agent's live stance
// while it works (the run rows' own look), what it does next by itself between its turns (restingPillOf), "Needs you"
// once it is handed back, and whether the pill is the way into the agent. Undefined before anybody is on it.

export interface FixerPill extends FixStanceLook {
    readonly label: string;
    readonly link: boolean;
}

// Between its turns the agent still owns the failure, so the pill says what it does next rather than its card's ending
// ("Agent failed", "Nothing changed"), which would read as the reader's to act on.
const RESTING = {
    retrying: (view, when) => ({ ...fixStanceLook(`waiting`), label: t(`mainFailure.retriesAt`, { when: when(view.failure.retryAt ?? Date.now()) }) }),
    pushed: () => ({ ...fixStanceLook(`landed`), label: t(`mainFailure.fixPushed`) }),
    standingBy: () => ({ ...fixStanceLook(`waiting`), label: t(`mainFailure.standingBy`) }),
} as const satisfies Readonly<Record<RestingPill, (view: MainFailureView, when: (at: number) => string) => FixStanceLook & { label: string }>>;

// `linked`: the fixer has a conversation to open. `when` spells a wall-clock time as the block does elsewhere.
export const fixerPillOf = (view: MainFailureView, story: MainFailureStory, linked: boolean, when: (at: number) => string): FixerPill | undefined => {
    if (view.state === `failed-again`) {
        return { ...fixStanceLook(`ended`), label: t(`mainFailure.newFailures`), link: linked };
    }
    const resting = restingPillOf(view, story);
    if (resting !== undefined) {
        return { ...RESTING[resting](view, when), link: linked };
    }
    if (view.state === `fixing`) {
        return { ...fixStanceLook(view.stance?.kind ?? `working`), label: view.stance === undefined ? t(`mainFailure.fixAgent`) : fixStanceWords(view.stance).label, link: linked };
    }
    if (view.state === `waits` || view.state === `reported`) {
        const label = view.state === `waits` ? t(`mainFailure.needsYou`) : t(`mainFailure.repairsOff`);
        return { ...fixStanceLook(`ended`), label, link: view.state === `waits` && linked };
    }
    return undefined;
};
