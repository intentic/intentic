import { matchOf } from "@intentic/sandbox-contract/schemas/agent-search";

/** Whether a text on the board answers the filter, by the one rule every tier of it reads (agent-search.ts). */
export const holdsTerm = (text: string, term: string, matchCase: boolean): boolean => matchOf(text, term, matchCase) !== undefined;
