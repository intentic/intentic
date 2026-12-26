<script setup lang="ts">
import { Button, Icon, LeaveAsk, Modal, Notice, type NoticeModel, toneInk, ui } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, shallowRef, useId, watch } from "vue";
import { PASSPHRASE_MIN, passphraseStrength } from "../../../../models/sandbox/devices/backups/deviceBackups";

// "SAVE RECOVERY KIT…" (2026-12-15): every backup key the computer holds, sealed under a passphrase typed twice, saved by
// the browser as one file (`sandboxBackups.kit`). Without it a drive backup cannot be opened once that computer's disk is
// gone, so the one sentence here is where to keep it: off that computer, and apart from its passphrase.

const t = useT();

const { name, save } = defineProps<{
    /** The computer's name. */
    name: string;
    /** Seals and saves the kit; answers the file name. */
    save: (passphrase: string) => Promise<string>;
}>();
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{ saved: [fileName: string] }>();

const passphrase = ref(``);
const again = ref(``);
const busy = ref(false);
const failure = shallowRef<NoticeModel | undefined>(undefined);
const firstId = useId();
const againId = useId();

// A dialog opened again starts empty: a passphrase never waits in a field.
watch(open, (now) => {
    if (!now) {
        passphrase.value = ``;
        again.value = ``;
        failure.value = undefined;
    }
});

const strength = computed(() => passphraseStrength(passphrase.value));
const STRENGTH_TONE = { short: `danger`, weak: `warning`, fair: `info`, strong: `success` } as const;
const strengthWords = computed(
    () =>
        ({
            short: () => t(`sandbox.deviceBackups.kit.strength.short`, { min: PASSPHRASE_MIN }),
            weak: () => t(`sandbox.deviceBackups.kit.strength.weak`),
            fair: () => t(`sandbox.deviceBackups.kit.strength.fair`),
            strong: () => t(`sandbox.deviceBackups.kit.strength.strong`),
        })[strength.value](),
);
const mismatch = computed(() => again.value !== `` && again.value !== passphrase.value);
const ready = computed(() => strength.value !== `short` && again.value === passphrase.value && !busy.value);

const submit = async (): Promise<void> => {
    if (!ready.value || busy.value) {
        return;
    }
    busy.value = true;
    failure.value = undefined;
    try {
        const fileName = await save(passphrase.value);
        open.value = false;
        emit(`saved`, fileName);
    } catch (error) {
        failure.value = noticeFrom(error, t(`sandbox.deviceBackups.kit.failed`, { name }));
    } finally {
        busy.value = false;
    }
};
</script>

<template>
    <Modal v-model:open="open" size="sm" :header="t(`sandbox.deviceBackups.kit.title`)" :description="t(`sandbox.deviceBackups.kit.lead`, { name })">
        <form class="flex flex-col gap-4" @submit.prevent="submit">
            <LeaveAsk :when="passphrase !== `` && !busy" @leave="passphrase = again = ``" />
            <div class="flex flex-col gap-1.5">
                <label :for="firstId" class="text-xs text-muted">{{ t(`sandbox.deviceBackups.kit.passphrase`) }}</label>
                <input :id="firstId" v-model="passphrase" type="password" autocomplete="new-password" maxlength="1024" :class="ui.input(`w-full`)" />
                <p v-if="passphrase !== ``" :class="toneInk(STRENGTH_TONE[strength], `text-xs`)" role="status">{{ strengthWords }}</p>
            </div>
            <div class="flex flex-col gap-1.5">
                <label :for="againId" class="text-xs text-muted">{{ t(`sandbox.deviceBackups.kit.again`) }}</label>
                <input :id="againId" v-model="again" type="password" autocomplete="new-password" maxlength="1024" :class="ui.input(`w-full`)" />
                <p v-if="mismatch" :class="toneInk(`danger`, `text-xs`)" role="alert">{{ t(`sandbox.deviceBackups.kit.mismatch`) }}</p>
            </div>
            <p class="flex items-start gap-1.5 text-xs text-content">
                <Icon name="key" :class="toneInk(`warning`, `shrink-0 text-2xs`)" aria-hidden="true" />
                <span>{{ t(`sandbox.deviceBackups.kit.keepApart`, { name }) }}</span>
            </p>
            <Notice v-if="failure" :of="failure" />
            <!-- Enter in either field saves, as the button does. -->
            <button type="submit" class="hidden" :disabled="!ready" />
        </form>
        <template #footer>
            <Button :label="t(`ui.action.cancel`)" tier="quiet" :disabled="busy" @click="open = false" />
            <Button tier="accent" :label="t(`sandbox.deviceBackups.kit.save`)" :disabled="!ready" :loading="busy" @click="submit">
                <template #icon><Icon name="download" /></template>
            </Button>
        </template>
    </Modal>
</template>
