<!-- One place a chat can run, in the placement menu (ChatPlacementMenu): its name over the line that says how it stands. One
     that cannot take the chat is dimmed and keeps its line, which is then the reason, with the press that ends it beside it
     where there is one. -->
<script setup lang="ts">
import type { MachineStanding } from "@intentic/sandbox-contract/schemas/offload";
import { Icon, type IconName, type Tone, toneDot } from "@intentic/ui";

const { held = false } = defineProps<{
    icon: IconName;
    name: string;
    line: string;
    /** How full its machine is, as the point its line opens with; absent where nobody measured it or it is held. */
    standing?: MachineStanding | undefined;
    picked: boolean;
    /** The chat cannot start here: `line` says why. */
    held?: boolean;
}>();
const emit = defineEmits<{ pick: [] }>();

const TONE = { calm: `success`, busy: `warning`, full: `danger` } as const satisfies Readonly<Record<MachineStanding, Tone>>;
</script>

<template>
    <div class="flex items-center gap-2" :data-place-held="held || undefined">
        <button
            type="button"
            class="flex min-w-0 flex-1 items-start gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm max-md:py-3 md:text-xs"
            :class="{ 'ui-row-select': !held, 'ui-row-select-on': picked }"
            :disabled="held"
            @click="emit(`pick`)"
        >
            <Icon :name="icon" data-select-glyph class="shrink-0 text-xs text-subtle" :class="{ 'opacity-60': held }" />
            <span class="flex min-w-0 flex-1 flex-col">
                <span class="flex min-w-0 items-center gap-1.5">
                    <span data-select-title class="truncate text-sm md:text-xs" :class="held ? `text-subtle` : `text-content`">{{ name }}</span>
                    <slot name="mark" />
                </span>
                <span class="flex min-w-0 items-center gap-1.5 text-2xs text-subtle">
                    <span v-if="standing !== undefined" :class="toneDot(TONE[standing], `size-1.5 shrink-0 rounded-full`)" aria-hidden="true" />
                    <span class="min-w-0">{{ line }}</span>
                </span>
            </span>
        </button>
        <slot name="action" />
    </div>
</template>
