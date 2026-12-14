<script setup lang="ts">
import type { OpeningExtension } from "@intentic/sandbox-contract/schemas/opening-extension";
import { BrandMark } from "@intentic/ui";
import { computed } from "vue";
import { extensionNameOf, useExtensionLook } from "../../models/agent-status/extensionRuns";
import { roleLabel } from "../../models/jobs/jobWords";
import { useModelRoles } from "../../models/jobs/useModelRoles";

/* "An extension started this run": its mark and name, then the job in the Jobs page's words. OriginMark's sibling. */

const props = defineProps<{ extension?: OpeningExtension | undefined }>();

const look = useExtensionLook();
const { roles } = useModelRoles();

const name = computed(() => (props.extension === undefined ? undefined : extensionNameOf(props.extension)));
const drawn = computed(() => (props.extension === undefined ? undefined : look.value(props.extension.id)));
// A job no longer served (its extension removed) goes unnamed rather than by its id: the extension's name says enough.
const job = computed(() => {
    const id = props.extension?.job;
    const role = id === undefined ? undefined : roles.value?.find((entry) => entry.id === id);
    return role === undefined ? undefined : roleLabel(role);
});
</script>

<template>
    <span v-if="name !== undefined && drawn !== undefined" class="flex min-w-0 items-center gap-1.5 text-2xs text-muted">
        <!-- A glyph of the app's own set is drawn at the text's size, as OriginMark draws one; BrandMark is for a mark of its own. -->
        <BrandMark v-if="drawn.art !== undefined || drawn.logo !== undefined" plain :size="10" :name="name" :art="drawn.art" :logo="drawn.logo" :icon="drawn.icon" class="shrink-0" />
        <Icon v-else :name="drawn.icon" class="shrink-0 text-2xs" />
        <span class="shrink-0 font-medium">{{ name }}</span>
        <template v-if="job !== undefined">
            <span>·</span>
            <span class="truncate">{{ job }}</span>
        </template>
    </span>
</template>
