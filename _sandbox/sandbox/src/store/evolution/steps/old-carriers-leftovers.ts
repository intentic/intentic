import { join } from "node:path";
import { defineStep } from "../state-steps.js";

// What links and route pairings kept, retired on 2026-12-22 with the last daemon that spoke them (links.md): the links this
// sandbox minted for others with the tasks they filed, the pairings people allowed here, the tasks filed as those people,
// and, in the auth root, the secrets of the pairings this sandbox held elsewhere. Each turned into a contact by itself
// since 2026-11-27, keeping its tasks; what is left answers to nothing any more, so the step deletes it. It runs after
// person-contact-tasks-into-contact-tasks, which moves the contacts' tasks out of the third file. Spelled here rather than
// through state-paths.ts, which lists only what the daemon still keeps.
const HISTORY = [
    ["identity", "links.json"],
    ["account-pairings.json"],
    ["links", "person-tasks.json"],
] as const;
const AUTH = "route-secrets.json";

export const oldCarriersLeftoversStep = defineStep({
    id: "old-carriers-leftovers",
    describe: "deletes the links, route pairings and their tasks that sandboxes from before contacts used",
    plan: async ({ roots, kind }) => {
        const files = [...HISTORY.map((path) => join(roots.history, ...path)), join(roots.auth, AUTH)];
        const left: string[] = [];
        for (const file of files) {
            if ((await kind(file)) === "file") {
                left.push(file);
            }
        }
        return left.length === 0
            ? undefined
            : {
                  changes: ["deletes the links and route pairings kept for sandboxes from before contacts"],
                  writes: new Map(left.map((file) => [file, undefined])),
              };
    },
});
