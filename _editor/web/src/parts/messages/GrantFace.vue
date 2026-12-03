<script setup lang="ts">
import type { S2sGrantKind } from "@intentic/sandbox-contract/schemas/s2s";
import { Icon, StatusBadge, toneWash } from "@intentic/ui";
import { computed } from "vue";
import { grantLabel } from "../../models/messages/grantWords";

// ONE GRANT, AS ITS CONTROL READS IT: its glyph, its label, what it costs when that is more than a message (a toned tag:
// spends this sandbox's allowance, sees private data, full access) and one line saying what it reaches. Everything a
// reader needs to choose is on the page, never behind a hover. The glyph's plate lights while the grant is on, in its
// weight's tone, so a column of them reads as "what this one may do here" before a word of it is read. The control
// (a switch, a checkbox) is the caller's. The same face in the Contacts part (GrantsEditor) and the directory listing
// (ListingRows), so a grant learnt in one is recognised in the other.

const props = defineProps<{
    kind: S2sGrantKind;
    on: boolean;
    /** Held off (it cannot be given here): the face dims. */
    held?: boolean;
}>();

const grant = computed(() => grantLabel(props.kind));
const plate = computed(() => (props.on ? toneWash(grant.value.weight?.tone ?? `primary`) : `bg-line-subtle text-subtle`));
</script>

<template>
    <span class="flex min-w-0 items-center gap-2.5" :class="held ? `opacity-60` : ``" :data-grant-face="kind">
        <span class="flex size-7 shrink-0 items-center justify-center rounded-md transition-colors" :class="plate">
            <Icon :name="grant.icon" class="size-3.5" />
        </span>
        <span class="flex min-w-0 flex-col">
            <span class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span class="text-sm text-content">{{ grant.label }}</span>
                <StatusBadge v-if="grant.weight" :variant="grant.weight.tone" :label="grant.weight.label" size="xs" data-grant-weight />
            </span>
            <span class="text-xs text-muted">{{ grant.line }}</span>
        </span>
    </span>
</template>
