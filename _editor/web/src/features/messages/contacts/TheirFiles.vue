<script setup lang="ts">
import type { S2sFilesGrant, S2sMirrorState, S2sMirrorStatus } from "@intentic/sandbox-contract/schemas/s2s";
import { Icon, StatusBadge, type StatusVariant } from "@intentic/ui";
import { formatBytes, formatCount, freshness } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";

// THE FILES A CONTACT SHARES WITH THIS SANDBOX, in its info: the folders its `files` grant names and whether this sandbox
// may change them there, then the read-only copy kept of them here (S2sMirrorStatus): its state, where it is, how much it
// holds and when it last matched, why not when it does not, and how many files changed inside it were put back.

const props = defineProps<{
    files?: S2sFilesGrant | undefined;
    mirror?: S2sMirrorStatus | undefined;
}>();

const t = useT();

interface StateFace {
    readonly variant: StatusVariant;
    readonly label: () => string;
    /** What the state means for the copy, where that is more than its name. */
    readonly what?: () => string;
}
const STATES = {
    syncing: { variant: `info`, label: () => t(`sandbox.messages.mirror.state.syncing`) },
    synced: { variant: `success`, label: () => t(`sandbox.messages.mirror.state.synced`) },
    unreachable: {
        variant: `warning`,
        label: () => t(`sandbox.messages.mirror.state.unreachable`),
        what: () => t(`sandbox.messages.mirror.what.unreachable`),
    },
    refused: { variant: `danger`, label: () => t(`sandbox.messages.mirror.state.refused`), what: () => t(`sandbox.messages.mirror.what.refused`) },
    "too-large": {
        variant: `warning`,
        label: () => t(`sandbox.messages.mirror.state.tooLarge`),
        what: () => t(`sandbox.messages.mirror.what.tooLarge`),
    },
    "held-back": {
        variant: `neutral`,
        label: () => t(`sandbox.messages.mirror.state.heldBack`),
        what: () => t(`sandbox.messages.mirror.what.heldBack`),
    },
    failed: { variant: `danger`, label: () => t(`sandbox.messages.mirror.state.failed`), what: () => t(`sandbox.messages.mirror.what.failed`) },
} as const satisfies Record<S2sMirrorState, StateFace>;
const state = computed<StateFace | undefined>(() => (props.mirror === undefined ? undefined : STATES[props.mirror.state]));

// "214 files · 18.4 MB · synced 6 min ago", for a copy that is there.
const facts = computed(() => {
    const mirror = props.mirror;
    if (mirror?.dir === undefined) {
        return undefined;
    }
    const held = t(`sandbox.messages.mirror.size`, { files: formatCount(mirror.files), size: formatBytes(mirror.bytes) }, mirror.files);
    return mirror.syncedAt === undefined ? held : `${held} · ${t(`sandbox.messages.mirror.synced`, { when: freshness(mirror.syncedAt) })}`;
});
const reverted = computed(() => props.mirror?.reverted ?? 0);
</script>

<template>
    <div class="flex flex-col gap-1.5" data-their-files>
        <span class="text-2xs text-subtle">{{ t(`sandbox.messages.mirror.title`) }}</span>
        <div v-if="files" class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span v-for="folder in files.folders" :key="folder" class="inline-flex min-w-0 items-center gap-1 text-xs text-content">
                <Icon name="folder" class="size-3 shrink-0 text-muted" />
                <span class="break-all">{{ folder }}</span>
            </span>
            <StatusBadge
                variant="neutral"
                :icon="files.write ? `pencil` : `lock`"
                :label="files.write ? t(`sandbox.messages.mirror.mayChange`) : t(`sandbox.messages.mirror.readOnly`)"
                size="xs"
                data-their-files-write
            />
        </div>
        <div v-if="mirror && state" class="flex flex-col gap-0.5 text-xs" :data-mirror="mirror.state">
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                <StatusBadge
                    :variant="state.variant"
                    :icon="mirror.state === `syncing` ? `spinner` : undefined"
                    :spin="mirror.state === `syncing`"
                    :label="state.label()"
                    size="xs"
                />
                <span v-if="mirror.dir" class="break-all font-mono text-content">{{ mirror.dir }}</span>
            </div>
            <span v-if="facts" class="text-muted">{{ facts }}</span>
            <span v-if="state.what" class="text-muted">{{ state.what() }}</span>
            <span v-if="mirror.error" class="text-muted" data-mirror-error>{{ mirror.error }}</span>
            <span v-if="reverted > 0" class="flex items-start gap-1.5 text-warning" data-mirror-reverted>
                <Icon name="undo" class="size-3 shrink-0" />
                <span>{{ t(`sandbox.messages.mirror.reverted`, { count: formatCount(reverted) }, reverted) }}</span>
            </span>
        </div>
    </div>
</template>
