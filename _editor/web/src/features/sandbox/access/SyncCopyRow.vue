<script setup lang="ts">
import { Button, Row } from "@intentic/ui";
import type { SyncStatus } from "@intentic/sandbox-contract/schemas/devices";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../lib/routes/links";
import { syncRoute } from "../../../models/sandbox/devices/deviceLinks";

// Folder sync as the other way to keep a copy of /work off this sandbox, beside publishing it to a repository. Off by
// default since 2026-12-13: a synced folder is a second full copy of the workspace on the owner's disk, which is what
// people asked about. Turning it on, and everything after, is the Devices tab's; this row only says where the copy is.

// The sandbox's sync status (useSyncStatus), handed in by the panel; undefined while unread.
const { status } = defineProps<{ readonly status: SyncStatus | undefined }>();

const t = useT();

// Absent `available` is a daemon too old to say, which offers nothing (useSyncHealth reads it the same way).
const offered = computed(() => status?.available === true);
const folders = computed(() =>
    (status?.machines ?? []).flatMap((machine) =>
        machine.pairings.flatMap((pairing) => (pairing.mode === `sync` && pairing.localDir !== undefined ? [{ host: machine.hostname, dir: pairing.localDir }] : [])),
    ),
);
</script>

<template>
    <Row v-if="offered" icon="desktop" :title="folders.length > 0 ? t(`sandbox.syncCopyRow.synced`) : t(`sandbox.syncCopyRow.notSynced`)">
        <template #description>
            <span v-if="folders.length > 0" class="flex flex-col">
                <span v-for="folder in folders" :key="folder.host + folder.dir" class="truncate">
                    {{ folder.host }} · <span class="font-mono text-2xs">{{ folder.dir }}</span>
                </span>
            </span>
            <template v-else>{{ t(`sandbox.syncCopyRow.costsDisk`) }}</template>
        </template>
        <template #control>
            <RouterLink :to="folders.length > 0 ? here(page.devices()) : syncRoute()">
                <Button size="small" tier="boring" :label="folders.length > 0 ? t(`sandbox.syncCopyRow.manage`) : t(`sandbox.syncCopyRow.setUp`)" />
            </RouterLink>
        </template>
    </Row>
</template>
