import { indexOfTerm, searchTermOf } from "@intentic/sandbox-contract/schemas/agent-search";

/** Whether a text on the board answers the filter, by the one rule every tier of it reads: `term` comes folded to the case rule. */
export const holdsTerm = (text: string, term: string, matchCase: boolean): boolean => {
    const line = searchTermOf(text);
    return indexOfTerm(matchCase ? line : line.toLowerCase(), term) !== -1;
};
