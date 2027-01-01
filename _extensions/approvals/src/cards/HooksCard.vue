<!-- A set of hooks and project MCP servers a turn found, held until the owner says yes to that exact set: what each one runs and when, then what a no means. One kept off can still be let run. -->
<script setup lang="ts">
import type { HookRequest } from "@intentic/sandbox-contract/schemas/approvals";
import { Button, Icon } from "@intentic/extension-ui";
import { computed } from "vue";
import HookSetBody from "../HookSetBody.vue";
import { hookSetNote } from "../hookSet.js";
import { t } from "../i18n.js";
import CardLayout from "./CardLayout.vue";

const { request } = defineProps<{ request: HookRequest; canShip: boolean; busy: boolean }>();
const emit = defineEmits<{ dismiss: []; approve: [] }>();

const off = computed(() => request.dismissed === true);
</script>

<template>
    <CardLayout>
        <HookSetBody :request="request" />
        <template v-if="!off" #when>{{ hookSetNote(request) }}</template>
        <template v-if="canShip" #actions>
            <Button v-if="!off" :label="t(`approvalsView.keepOff`)" size="small" thumb tier="quiet" :disabled="busy" @click="emit(`dismiss`)" />
            <Button :label="t(`approvalsView.letThemRun`)" size="small" thumb :tier="off ? `boring` : `accent`" :disabled="busy" @click="emit(`approve`)">
                <template #icon><Icon name="check" /></template>
            </Button>
        </template>
    </CardLayout>
</template>
