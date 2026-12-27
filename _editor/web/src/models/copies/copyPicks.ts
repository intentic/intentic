import { shallowReactive } from "vue";
import { perSandbox } from "../../client/sandbox/scope/perSandbox";
import type { CopyTree, Picks } from "./copyPlan";

// WHAT IS TICKED ON THE COPY PAGE, kept for the visit and per sandbox, so a look at another page (the apps already here, a
// connection) gives the list back as it was left. Never stored: next week's list is another one.

export interface CopyChoice {
    /** The sandbox these ticks were made on the list of. */
    from: string | undefined;
    picks: Picks;
    /** The person changed something themselves, so a list read again keeps their ticks and adds none. */
    touched: boolean;
    /** Folders opened so far, and what was in them. */
    tree: CopyTree;
    /** The plan `tree` was read under: a folder is asked for by its token. */
    token: string | undefined;
    /** Sign-ins and keys go too. */
    credentials: boolean;
}

const fresh = (): CopyChoice => ({ from: undefined, picks: new Set(), touched: false, tree: new Map(), token: undefined, credentials: true });

const choices = perSandbox((): CopyChoice => shallowReactive(fresh()));

export const copyChoiceOf = (sandboxId: string): CopyChoice => choices.of(sandboxId);

/** Forgets the ticks: a copy took them, or another sandbox was chosen. */
export const clearChoice = (choice: CopyChoice): void => void Object.assign(choice, fresh());
