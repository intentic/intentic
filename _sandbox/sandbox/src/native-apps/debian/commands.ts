import type { AppCommand } from "@intentic/sandbox-contract/schemas/native-apps";
import { AppCommandSchema, MOST_APP_COMMANDS } from "@intentic/sandbox-contract/schemas/native-apps";
import { entryActions } from "@intentic/desktop-automation/desktop-entries";
import type { ReadApp } from "./installed.js";
import type { CatalogApp } from "./linux-catalog.js";

/* AN APP'S OWN COMMANDS (2026-12-28), which Intentic Browser has on its bar while the app is in front: "New private window",
   "Write new message". They are the actions of its desktop entry, which any launcher lists under its icon, so an app nobody
   here wrote a recipe for has its own. Debian's Firefox and Chromium list none and take them all the same, on their command
   line: those are in the recipe, which stands in place of the entry's. */

/** One of them, with what it starts. */
export interface HeldCommand extends AppCommand {
    readonly argv: readonly string[];
}

// `OpenAddressBook`, as an entry may name one, in the letters the contract has for it.
const idOf = (action: string): string =>
    action
        .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((word) => word !== "")
        .join("-");

/** What an installed app has, the recipe's first: one that says itself in no words the contract has is left out. Pure. */
export const commandsOf = ({ entry, file, text }: ReadApp, listing: CatalogApp | undefined): HeldCommand[] => {
    const own = listing?.sandbox?.commands?.map(({ args, ...command }) => ({ ...command, argv: [...entry.argv, ...args] }));
    const all = own ?? entryActions(text, file).map(({ id, name, argv }) => ({ id: idOf(id), label: name, argv }));
    const taken = new Set<string>();
    return all
        .filter((command) => AppCommandSchema.safeParse(command).success && !taken.has(command.id) && taken.add(command.id))
        .slice(0, MOST_APP_COMMANDS);
};
