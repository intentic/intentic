<script setup lang="ts">
import { ROW_BLOCK_PAD, Row, useRowDensity } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import StateDot from "../../../../parts/capabilities/StateDot.vue";

// A connection not added yet, drawn as the open row it will become: the same head and its form under one rule, at the
// top of the list where Add put it. Not a <DisclosureRow>: it has nothing to fold, and a stray press on its head must
// not close it and throw away what was typed. The head previews the name being typed into the form below, so what is
// being made is visible before it exists, and says when it is being made: the daemon lists it half way through, and
// this row stands for it until it works.

const t = useT();

const { name, connecting = false } = defineProps<{
    /** The name the connection will be saved under, as the form below repairs it; empty until there is one. */
    name: string;
    /** Its save is running. */
    connecting?: boolean;
}>();

const tier = useRowDensity(() => undefined);
</script>

<template>
    <div data-capability-draft>
        <Row>
            <!-- A dot with no state yet, where a saved row shows whether it works. -->
            <template #lead>
                <StateDot :busy="connecting" :label="connecting ? t(`capabilities.connectSteps.connecting`) : t(`capabilities.capabilityDraftRow.notAddedYet`)" />
            </template>
            <template #title>
                <span v-if="name" class="font-mono">{{ name }}</span>
                <span v-else class="text-muted">{{ t(`capabilities.capabilityDraftRow.newConnection`) }}</span>
            </template>
            <template #meta>{{ connecting ? t(`capabilities.connectSteps.connecting`) : t(`capabilities.capabilityDraftRow.notAddedYet`) }}</template>
        </Row>
        <div class="border-t border-line-subtle" :class="ROW_BLOCK_PAD[tier]">
            <slot />
        </div>
    </div>
</template>
