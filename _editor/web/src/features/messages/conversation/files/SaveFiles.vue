<script setup lang="ts">
import { Button, Notice, ResponsiveOverlay, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";
import { useTakeFiles } from "../../../../models/messages/messageWrites";

// A RECEIVED MESSAGE'S FILES INTO A FOLDER OF THE WORKSPACE, all of them, never over a file already there: asked for from
// the message's own presses, and answered beside them. By default a folder named for where they came from, editable. How
// it ended is said here, where it was asked; a take still out when this closes goes on, and says so when opened again.

const props = defineProps<{
    message: string;
    contactName: string;
    /** The press it was opened from. */
    anchor: HTMLElement | undefined;
}>();
const open = defineModel<boolean>("open", { required: true });

const t = useT();
const { busy, outcome, destination, take } = useTakeFiles(() => props.message);

const folder = ref(destination.value ?? `received/${props.contactName.replace(/[^\w.-]+/gu, `-`)}`);
const submit = (): void => {
    const dest = folder.value.trim();
    if (dest !== ``) {
        void take(dest);
    }
};
</script>

<template>
    <ResponsiveOverlay v-model="open" :anchor="anchor" :header="t(`sandbox.messages.take.take`)" panel-class="w-80" side="bottom" cross="end" padded titled>
        <form class="flex flex-col gap-3" data-take @submit.prevent="submit">
            <input v-model="folder" :disabled="busy" type="text" autocomplete="off" :aria-label="t(`sandbox.messages.take.folder`)" :class="ui.input({ size: `sm` }, `font-mono`)" />
            <Notice v-if="outcome" :of="outcome" />
            <div class="flex items-center justify-end gap-2">
                <Button tier="quiet" size="small" :label="outcome?.tone === `success` ? t(`ui.action.close`) : t(`ui.action.cancel`)" @click="open = false" />
                <Button v-if="outcome?.tone !== `success`" tier="accent" type="submit" size="small" :label="t(`ui.action.save`)" :loading="busy" :disabled="busy || folder.trim() === ``" />
            </div>
        </form>
    </ResponsiveOverlay>
</template>
