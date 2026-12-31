import type { S2sGrantsUpdate } from "@intentic/sandbox-contract/schemas/s2s";
import type { NoticeModel } from "@intentic/ui/async";
import { computed } from "vue";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { operationKey, operationsGoing } from "../../workbench/operations/operations";

// WHAT IS UNDER WAY ON A CONTACT, filed under one key for each, so its writes (contactWrites.ts) never overlap. Beside the
// writes rather than in them: the contacts' read (useMessages.ts) asks it who is being removed, and the writes ask for that
// read again.

const SCOPE = `contacts/contact/`;

// A request can turn into an accepted contact under an open pane. All its writes hold the same key, including
// the grant patch the reader should see until the contact query catches up.
export const contactWork = operationKey<void, NoticeModel, S2sGrantsUpdate>()((id: string) => `${SCOPE}${id}`);

/**
 * The contacts being removed from the sandbox on screen: no contact of anybody's from the press on, in every window, and
 * one again should the removal fail. Read off the work, not taken out of the cached list, since the daemon's pushes read
 * that list again while the removal is still out.
 */
export const leavingContacts = computed(
    (): ReadonlySet<string> =>
        new Set(
            operationsGoing(activeSandboxId.value)
                .filter((run) => run.tag === `remove` && run.key.startsWith(SCOPE))
                .map((run) => run.key.slice(SCOPE.length)),
        ),
);
