<!-- The owner's one switch over every secret's host guard: on, each secret's own "Goes to" decides; off, no secret is held
     for where it goes, the ones stored now and every one added later, and each one's own setting waits for it to come
     back on. Only whoever runs secrets flips it (the daemon's rule); everybody else reads it, as a word. -->
<script setup lang="ts">
import { type NoticeModel, NoticeStack, Row, RowGroup } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, ref } from "vue";
import { useCredentialGates, useSecretHostMode } from "../../../models/capabilities/useSecrets";

const t = useT();

const { mode, setMode } = useSecretHostMode();
// The same reading every row's "Goes to" takes: the owner, Full access, or someone given Secrets.
const { runsSecrets: canSet } = useCredentialGates();

const asking = computed(() => mode.value !== `off`);
const description = computed(() => (asking.value ? t(`sandbox.sandboxSecrets.hostMode.eachNote`) : t(`sandbox.sandboxSecrets.hostMode.offNote`)));
const error = ref<NoticeModel | undefined>(undefined);

const flip = async (on: boolean): Promise<void> => {
    error.value = undefined;
    try {
        await setMode.mutateAsync(on ? `each` : `off`);
    } catch (err) {
        error.value = noticeFrom(err, t(`sandbox.sandboxSecrets.hostMode.couldNotSave`));
    }
};
</script>

<template>
    <RowGroup v-if="mode !== undefined" :label="t(`sandbox.sandboxSecrets.hostMode.group`)">
        <Row icon="globe" :title="t(`sandbox.sandboxSecrets.hostMode.title`)" :description="description">
            <template #control>
                <span v-if="!canSet" class="text-xs text-muted">{{ asking ? t(`sandbox.sandboxSecrets.hostMode.on`) : t(`sandbox.sandboxSecrets.hostMode.off`) }}</span>
                <ToggleSwitch
                    v-else
                    :model-value="asking"
                    :disabled="setMode.isPending.value"
                    :aria-label="t(`sandbox.sandboxSecrets.hostMode.title`)"
                    @update:model-value="flip"
                />
            </template>
        </Row>
        <NoticeStack :of="[error]" />
    </RowGroup>
</template>
