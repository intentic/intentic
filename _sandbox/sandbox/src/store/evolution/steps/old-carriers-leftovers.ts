import { defineStep, deletes } from "../state-steps.js";

// What links and route pairings kept, retired on 2026-12-22 with the last daemon that spoke them (links.md): the links this
// sandbox minted for others with the tasks they filed, the pairings people allowed here, the tasks filed as those people,
// and, in the auth root, the secrets of the pairings this sandbox held elsewhere. Each turned into a contact by itself
// since 2026-11-27, keeping its tasks. It runs after person-contact-tasks-into-contact-tasks, which moves the contacts'
// tasks out of the third file.
export const oldCarriersLeftoversStep = defineStep({
    id: "old-carriers-leftovers",
    describe: "deletes the links, route pairings and their tasks that sandboxes from before contacts used",
    plan: deletes(
        [
            { root: "history", path: "identity/links.json" },
            { root: "history", path: "account-pairings.json" },
            { root: "history", path: "links/person-tasks.json" },
            { root: "auth", path: "route-secrets.json" },
        ],
        () => "deletes the links and route pairings kept for sandboxes from before contacts",
    ),
});
