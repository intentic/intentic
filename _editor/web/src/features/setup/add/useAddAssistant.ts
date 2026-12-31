import type { SandboxSummary } from "@intentic/api-contract";
import { t } from "@intentic/ui/i18n";
import { computed, type Ref, ref } from "vue";
import { autoSandboxName } from "../../../client/sandbox/sandboxName";
import { joinLater, moveAssistantTo } from "../../../models/home/assistantJoins";
import { assistantSandbox, ownSandboxes } from "../../../models/home/assistantSandbox";
import { addSandboxPurpose } from "../../../models/sandbox/addSandbox";

// A NEW SANDBOX AND THE PERSON'S ASSISTANT (models/home/assistantSandbox.ts). One made to have it live there works in all the
// others from the start; any other is connected to it unless its maker says not to. Either is only said here: the two are
// paired once the new one is up (models/home/assistantJoining.ts), which may be on another day.

export const useAddAssistant = (rows: Readonly<Ref<readonly SandboxSummary[]>>) => {
    // As the press that opened the form said it: a later one is another form's.
    const livesHere = addSandboxPurpose.value === `assistant`;
    const connect = ref(true);
    /** Where the assistant lives that a new one is connected to; none while there is none, or while it is to live in this one. */
    const home = computed(() => (livesHere ? undefined : assistantSandbox.value));
    return {
        livesHere,
        connect,
        home,
        /** The sandboxes it would work in from here. */
        others: computed(() => (livesHere ? ownSandboxes(rows.value) : [])),
        /** The name a new one is offered. */
        nameFrom: (taken: readonly string[]): string => (livesHere ? autoSandboxName(taken, t(`home.offer.personal`)) : autoSandboxName(taken)),
        /** The sandbox is made. */
        made: (row: Pick<SandboxSummary, `id` | `tier`>): void => {
            if (livesHere) {
                moveAssistantTo(row.id, rows.value);
            } else if (home.value !== undefined && connect.value && row.tier === `owner`) {
                joinLater([row.id]);
            }
        },
    };
};
