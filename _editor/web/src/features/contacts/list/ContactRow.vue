<script setup lang="ts">
import { Avatar, Row } from "@intentic/ui";
import { countBadgePlate, countBadgeText } from "@intentic/ui/count-badge";
import { formatAge } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import type { RowLine } from "./rowLine";

// ONE CONTACT IN THE LIST, a sandbox or whoever an extension brought: a face and a name, the last thing said, when it last
// moved and what waits on the reader there.

const { face = {} } = defineProps<{
    name: string;
    /** What the avatar is drawn from beside the name (sandboxFace.ts). */
    face?: { readonly src?: string | undefined; readonly icon?: string | undefined };
    line: RowLine;
    /** When it last moved, epoch ms; 0 for never. */
    at: number;
    /** What waits on the reader there. */
    count: number;
    /** Something about it needs a look, though nothing is counted. */
    attention: boolean;
    selected: boolean;
}>();

const t = useT();
const TONES = { danger: `text-danger`, warning: `text-warning`, link: `text-link`, "": `` } as const;
</script>

<template>
    <Row interactive lead="face" density="dense" :selected="selected" class="rounded-md">
        <template #lead="{ mark }">
            <Avatar :size="mark" :name="name" v-bind="face" />
        </template>
        <!-- When it last moved stands on the name's line and what waits on the last words' own, so both lines run the row's
             whole width: a name and a sentence, cut only where the row ends. -->
        <template #title>
            <span class="flex min-w-0 items-baseline gap-2">
                <span class="min-w-0 flex-1 truncate" :class="count > 0 ? `font-semibold` : ``">{{ name }}</span>
                <span v-if="at > 0" class="shrink-0 text-2xs font-normal text-subtle tabular-nums">{{ formatAge(at) }}</span>
            </span>
        </template>
        <template #description>
            <span class="flex min-w-0 items-center gap-2">
                <span class="flex min-w-0 flex-1 items-baseline gap-2">
                    <span class="min-w-0 flex-1 truncate" :class="TONES[line.tone]">
                        <span v-if="line.lead" class="mr-1 font-medium text-link" data-draft>{{ line.lead }}</span>{{ line.text }}
                    </span>
                    <Icon v-if="attention && count === 0" name="exclamation-circle" class="shrink-0 text-xs text-warning" :aria-label="t(`sandbox.contacts.list.lookAtIt`)" />
                </span>
                <span
                    v-if="count > 0"
                    class="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-3xs font-semibold tabular-nums"
                    :class="countBadgePlate()"
                    :aria-label="t(`sandbox.contacts.list.waitingCount`, { count }, count)"
                    >{{ countBadgeText(count) }}</span
                >
            </span>
        </template>
    </Row>
</template>
