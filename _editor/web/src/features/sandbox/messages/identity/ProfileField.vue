<!-- One fact of this sandbox's profile as a pair: its name quiet on the left, its value on the right, pressed to change it in a panel hanging off it (a sheet on a phone) with the change's own Save. -->
<script setup lang="ts">
import { Button, LeaveAsk, Notice, type NoticeModel, ResponsiveOverlay } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { primaryHeld } from "@intentic/ui/keys";
import { nextTick, ref, watch } from "vue";

const {
    label,
    header,
    field,
    saving = false,
    canSave = true,
    changed = false,
    problem = undefined,
    notice = undefined,
} = defineProps<{
    label: string;
    /** The panel's heading, which says what is being changed. */
    header: string;
    /** Names the pair (`data-profile-field`), for a test or an agent to find it by. */
    field: string;
    saving?: boolean;
    canSave?: boolean;
    /** What stands in the panel is not what is saved, so leaving it asks. */
    changed?: boolean;
    /** Why it cannot be saved as written, while it cannot. */
    problem?: string | undefined;
    /** Why the daemon refused the last save. */
    notice?: NoticeModel | undefined;
}>();
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{ save: [] }>();

const t = useT();
const anchor = ref<HTMLElement>();
const form = ref<HTMLFormElement>();
// The panel is drawn on open, outside this component's box, so `autofocus` never fires there: the field takes the caret here.
watch(open, async (now) => {
    if (now) {
        await nextTick();
        form.value?.querySelector<HTMLElement>(`textarea, input:not([type="checkbox"])`)?.focus();
    }
});
const save = (): void => {
    if (canSave && !saving) {
        emit(`save`);
    }
};
// Enter keeps from a one-line field (the form's submit); ⌘+Enter on a Mac, Ctrl+Enter elsewhere, from a textarea too, where
// Enter breaks the line.
const onKey = (event: KeyboardEvent): void => {
    if (event.key === `Enter` && primaryHeld(event)) {
        event.preventDefault();
        save();
    }
};
</script>

<template>
    <div class="flex min-w-0 items-baseline gap-3" :data-profile-field="field">
        <dt class="w-24 shrink-0 py-1 text-xs text-subtle">{{ label }}</dt>
        <!-- Pulled out by its own padding, so the words line up with the label's column edge and the wash runs past them. -->
        <dd class="-ml-2 min-w-0 flex-1">
            <button
                ref="anchor"
                type="button"
                :aria-label="header"
                :aria-expanded="open"
                class="flex w-full min-w-0 cursor-pointer flex-col items-start rounded-md px-2 py-1 text-left text-sm text-content transition-colors hover:bg-content/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary-500"
                data-profile-value
                @click="open = true"
            >
                <slot />
            </button>
            <ResponsiveOverlay v-model="open" :anchor="anchor" :header="header" side="bottom" cross="start" panel-class="w-pop-sm" padded titled>
                <form ref="form" class="flex flex-col gap-3" data-profile-editor @submit.prevent="save" @keydown="onKey">
                    <slot name="editor" />
                    <LeaveAsk :when="changed && !saving" />
                    <p v-if="problem" class="break-words text-xs text-danger" data-profile-problem>{{ problem }}</p>
                    <Notice v-if="notice" :of="notice" />
                    <div class="flex items-center justify-end gap-2">
                        <Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" @click="open = false" />
                        <Button type="submit" tier="accent" size="small" :label="t(`ui.action.save`)" :loading="saving" :disabled="!canSave || saving" data-profile-save />
                    </div>
                </form>
            </ResponsiveOverlay>
        </dd>
    </div>
</template>
