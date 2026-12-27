import { t } from "@intentic/ui/i18n";
import { useAudience } from "../../app/useAudience";
import { here, page } from "../../lib/routes/links";
import { modelsPath } from "../../lib/routes/modelsPath";
import type { MarkStep } from "./tourMarks";
import type { StepId } from "./steps";
import type { TourAction } from "./tourState";

// Every word the getting-started tour says, in one table: what each step is called on the checklist, and what each
// place that points at it says when its hint opens. A hint names where the reader is and the one thing to do there;
// a place whose own control is the press offers no action, and one that only leads somewhere offers the way there. Every
// way there is made in the reader's own frame and sandbox when the words are read (lib/routes/links.ts `here`), so a
// hint read on Home leads to the page on Home.

// What a reader of plain words is told instead, where the usual words are a developer's (app/useAudience.ts).
const PLAIN: ReadonlySet<string> = new Set([
    `steps.work.title`,
    `steps.work.line`,
    `steps.land.title`,
    `steps.land.line`,
    `hints.openWorkspace`,
    `hints.workRail.title`,
    `hints.workRail.line`,
    `hints.workHere.title`,
    `hints.workHere.line`,
    `hints.agentComposer.line`,
    `hints.landCard.title`,
    `hints.landCard.line`,
    `panel.finishedLine`,
    `panel.finishedWhere`,
]);
/** The tour's words at `key` (under `gettingStarted`), as this reader reads them. */
export const tourWords = (key: string): string =>
    useAudience().maker.value && PLAIN.has(key) ? t(`gettingStarted.plain.${key}`) : t(`gettingStarted.${key}`);

export interface StepWords {
    readonly title: string;
    readonly line: string;
    // Where the checklist's row sends the reader to do it.
    readonly to: string;
}

export const stepWords = (step: StepId): StepWords => {
    switch (step) {
        case `work`:
            return { title: tourWords(`steps.work.title`), line: tourWords(`steps.work.line`), to: here(page.workspace()) };
        case `agent`:
            return { title: t(`gettingStarted.steps.agent.title`), line: t(`gettingStarted.steps.agent.line`), to: here(page.agents()) };
        case `models`:
            return { title: t(`gettingStarted.steps.models.title`), line: t(`gettingStarted.steps.models.line`), to: modelsPath() };
        case `land`:
            return { title: tourWords(`steps.land.title`), line: tourWords(`steps.land.line`), to: here(page.agents()) };
    }
};

// What passing over the one step a reader may is called (steps.ts `SKIPPABLE`): work can start from nothing.
export const skipWords = (): string => t(`gettingStarted.skip.work`);

export interface HintWords {
    readonly title: string;
    readonly line: string;
    readonly action?: { readonly label: string; readonly to?: string; readonly run?: TourAction };
}

// The places a mark is drawn, and what each says. A place missing for a step says the step's own words.
export type MarkPlace = `rail` | `workspace` | `composer` | `models` | `card`;

export const hintWords = (step: MarkStep, place: MarkPlace): HintWords => {
    const open = (label: string, to: string): HintWords[`action`] => ({ label, to });
    switch (`${step}:${place}`) {
        case `work:rail`:
            return { ...words(`workRail`), action: open(tourWords(`hints.openWorkspace`), here(page.workspace())) };
        case `work:workspace`:
            return { ...words(`workHere`), action: { label: t(`gettingStarted.skip.work`), run: `skipWork` } };
        case `agent:composer`:
            return words(`agentComposer`);
        case `agent:rail`:
            return { ...words(`agentRail`), action: open(t(`gettingStarted.hints.openBoard`), here(page.agents())) };
        case `board:rail`:
            return { ...words(`boardRail`), action: open(t(`gettingStarted.hints.openBoard`), here(page.agents())) };
        case `models:rail`:
            return { ...words(`modelsRail`), action: open(t(`gettingStarted.hints.openModels`), modelsPath()) };
        case `models:models`:
            return words(`modelsHere`);
        case `land:card`:
            return words(`landCard`);
        case `land:rail`:
            return { ...words(`landRail`), action: open(t(`gettingStarted.hints.openBoard`), here(page.agents())) };
        default:
            return step === `board` ? words(`boardRail`) : { title: stepWords(step).title, line: stepWords(step).line };
    }
};

const words = (key: string): HintWords => ({ title: tourWords(`hints.${key}.title`), line: tourWords(`hints.${key}.line`) });
