<!-- A save that ran into somebody else's: what they changed, and whether this change still goes in after it. -->
<script setup lang="ts">
import { ConfirmDialog } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { configChanges } from "../../models/phone-rules/configChanges";
import type { AppName } from "../../models/phone-rules/phoneApps";
import type { StaleSave } from "../../models/phone-rules/usePhoneRules";

const t = useT();
const { stale, nameOf } = defineProps<{ stale: StaleSave | undefined; nameOf: AppName }>();
const emit = defineEmits<{ settle: [keepMine: boolean] }>();

const changes = computed(() => (stale === undefined ? [] : configChanges(stale.before, stale.now, nameOf)));
</script>

<template>
    <ConfirmDialog
        :open="stale !== undefined"
        :destructive="false"
        :header="t(`phoneRules.stale.title`)"
        :description="t(`phoneRules.stale.meaning`)"
        :confirm-label="t(`phoneRules.stale.save`)"
        @confirm="emit(`settle`, true)"
        @cancel="emit(`settle`, false)"
    >
        <ul v-if="changes.length > 0" class="flex list-disc flex-col gap-1 pl-4 text-sm text-content" data-stale-changes>
            <li v-for="change in changes" :key="change">{{ change }}</li>
        </ul>
    </ConfirmDialog>
</template>
