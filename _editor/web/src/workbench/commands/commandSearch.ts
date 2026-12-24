import { nameScore } from "@intentic/ui/name-search";
import { GO_TO, SANDBOX, SETTINGS } from "./categories";
import { type CommandRegistration, commandLabel } from "./useCommands";

/** What ranking reads of a command: its id, its name and its family. */
type Ranked = Pick<CommandRegistration, `command` | `title` | `category`>;

const DESTINATIONS: ReadonlySet<string> = new Set([GO_TO, SANDBOX, SETTINGS]);

// Where you can go, versus what you can do. Only used with nothing typed, and for two reasons: a palette opened to be
// read is a menu of places first, and the row a bare Enter lands on is then a navigation rather than an action.
const isDestination = (entry: Ranked): number => (DESTINATIONS.has(entry.category ?? ``) ? 0 : 1);

/**
 * The query's answer: matching commands, best first, ties broken by name so the order is stable and families sit
 * together. An empty query is every command — destinations first, then alphabetically, which groups "Sandbox: …"
 * into one run.
 */
export const rankCommands = <T extends Ranked>(entries: readonly T[], query: string): readonly T[] => {
    const browsing = query.trim() === ``;
    return entries
        .flatMap((entry) => {
            const score = nameScore(commandLabel(entry), entry.command, query);
            return score === undefined ? [] : [{ entry, score, label: commandLabel(entry) }];
        })
        .toSorted((left, right) =>
            browsing
                ? isDestination(left.entry) - isDestination(right.entry) || left.label.localeCompare(right.label)
                : right.score - left.score || left.label.localeCompare(right.label),
        )
        .map((ranked) => ranked.entry);
};
