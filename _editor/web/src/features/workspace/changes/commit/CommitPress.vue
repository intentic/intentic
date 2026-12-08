<script setup lang="ts">
import { Button, Icon, type Tip } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { PressFace } from "../../../../models/changes/useChanges";

// The Changes panel's Commit press (ReviewPanel.vue). Commit reports progress while stages, hooks, and reads run. A code
// review belongs to the session whose work it is, before it lands (its card's menu, freshSession.ts), not to the shared
// tree's mix of everyone's changes.
//
// Queued (queuedCommit.ts), it waits on the lit chip's message and the same press takes it back: "Queued" at rest,
// "Cancel" under the pointer or the keyboard's focus, as a Following press reads Unfollow on hover.

defineProps<{
    face: PressFace;
    queued: boolean;
    running: boolean;
    disabled: boolean;
    tip: Tip | undefined;
}>();
const emit = defineEmits<{ press: [] }>();
</script>

<template>
    <Button
        size="small"
        tone="success"
        thumb
        tier="accent"
        class="group min-w-24 shrink-0 whitespace-nowrap"
        :disabled="disabled"
        :loading="running"
        :aria-label="queued ? t(`workspace.reviewPanel.cancelQueuedLabel`) : undefined"
        @click="emit(`press`)"
        v-tooltip.right="tip"
    >
        <template v-if="queued">
            <span class="inline-flex items-center gap-[inherit] group-hover:hidden group-focus-visible:hidden">
                <Icon name="clock" />{{ t(`workspace.reviewPanel.queued`) }}
                <span v-if="face.count > 0" class="tabular-nums opacity-70">{{ face.count }}</span>
            </span>
            <span class="hidden items-center gap-[inherit] group-hover:inline-flex group-focus-visible:inline-flex">
                <Icon name="times" />{{ t(`workspace.reviewPanel.cancelQueued`) }}
            </span>
        </template>
        <template v-else>
            <Icon name="check" />{{ face.label }}
            <!-- What a plain Commit records, said on the press itself rather than in a readout beside it. -->
            <span v-if="face.count > 0" class="tabular-nums opacity-70">{{ face.count }}</span>
        </template>
    </Button>
</template>
