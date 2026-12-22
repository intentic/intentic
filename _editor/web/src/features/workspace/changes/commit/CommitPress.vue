<script setup lang="ts">
import { Button, Icon, type IconName, type Tip, ui } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { PressFace } from "../../../../models/changes/useChanges";
import type { PressState } from "./commitBar";

// The Changes panel's Commit press (ReviewPanel.vue): one place that says where the commit is, from the click to its end.
// Commit, then Queued while it waits for a message or for work still landing (queuedCommit.ts), then Committing, then
// Committed for a moment. Only the first takes a press, so a second click does nothing; the others are the same button
// held, in the same spot and at the same width, since a press that moved or went blank under the pointer was pressed
// again.
//
// Taking a queue back is a press of its own, the cross beside it, where Fetch stands at rest: never the button the queue
// was made with. A code review belongs to the session whose work it is, before it lands (its card's menu,
// freshSession.ts), not to the shared tree's mix of everyone's changes.

const { face, state, disabled, tip } = defineProps<{
    face: PressFace;
    state: PressState;
    /** Nothing to press for: the reason is the hover's. */
    disabled: boolean;
    tip: Tip | undefined;
}>();
const emit = defineEmits<{ press: []; cancel: [] }>();

// Held is not greyed out: a press that cannot be made yet and one that is under way wore the same faint ink. These two
// keep a reading ink, and the one that worked its colour.
const HELD = `[--ui-button-off-content:var(--color-muted)]`;
const WORKED = `[--ui-button-off-content:var(--color-success)] [--ui-button-off-fill:var(--color-success-tint)]`;

interface Look {
    readonly icon: IconName;
    readonly label: string;
    readonly spin?: true;
    readonly ink?: string;
}
const look = computed<Look>(() => {
    switch (state) {
        case `queued`:
            return { icon: `clock`, label: t(`workspace.reviewPanel.queued`), ink: HELD };
        case `running`:
            return { icon: `spinner`, label: t(`workspace.useChanges.committing`), spin: true, ink: HELD };
        case `done`:
            return { icon: `check`, label: t(`workspace.reviewPanel.committed`), ink: WORKED };
        default:
            return { icon: `check`, label: face.label };
    }
});
// What a plain Commit records, said on the press itself rather than in a readout beside it, from the click to the commit.
const count = computed(() => (state !== `done` && face.count > 0 ? face.count : undefined));
</script>

<template>
    <button
        v-if="state === `queued`"
        type="button"
        :class="[ui.iconButton(), 'max-md:h-8 max-md:w-8']"
        :aria-label="t(`workspace.reviewPanel.cancelQueuedLabel`)"
        v-tooltip.top="t(`ui.action.cancel`)"
        @click="emit(`cancel`)"
    >
        <Icon name="times" class="text-2xs" />
    </button>
    <Button
        size="small"
        tone="success"
        thumb
        tier="accent"
        class="min-w-28 shrink-0 whitespace-nowrap"
        :class="look.ink"
        :disabled="disabled || state !== `idle`"
        :aria-busy="state === `running` || undefined"
        @click="emit(`press`)"
        v-tooltip.right="tip"
    >
        <Icon :name="look.icon" :spin="look.spin" />{{ look.label }}
        <span v-if="count !== undefined" class="tabular-nums opacity-70">{{ count }}</span>
    </Button>
    <span class="sr-only" role="status">{{ state === `idle` ? `` : look.label }}</span>
</template>
