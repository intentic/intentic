<!-- Which notifications a phone reports: the words looked for, and the apps looked in. -->
<script setup lang="ts">
import type { PhoneReport } from "@intentic/sandbox-contract/schemas/phone-rules";
import { Button, LeaveAsk, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { namedApps, type PhoneApp } from "../../models/phone-rules/phoneApps";
import AppsField from "../../parts/phone-rules/AppsField.vue";

type Notices = NonNullable<PhoneReport[`notices`]>;

const t = useT();
const { notices, told } = defineProps<{ notices: Notices | undefined; told: readonly PhoneApp[] }>();
const emit = defineEmits<{ save: [notices: Notices | undefined]; cancel: [] }>();

const kept = (notices?.phrases ?? []).join(`\n`);
const text = ref(kept);
const choice = ref<`only` | `except`>(notices !== undefined && `only` in notices.apps ? `only` : `except`);
const apps = ref<readonly string[]>(notices === undefined ? [] : namedApps(notices.apps));

const phrases = computed(() => [
    ...new Set(
        text.value
            .split(`\n`)
            .map((line) => line.trim())
            .filter((line) => line.length > 1),
    ),
]);
// "These apps" with none picked would watch nothing.
const ready = computed(() => phrases.value.length > 0 && (choice.value === `except` || apps.value.length > 0));

const submit = (): void => {
    if (ready.value) {
        emit(`save`, { phrases: phrases.value, apps: choice.value === `only` ? { only: [...apps.value] } : { except: [...apps.value] } });
    }
};
</script>

<template>
    <form class="flex flex-col gap-4" @submit.prevent="submit">
        <LeaveAsk :when="text !== kept" @leave="emit(`cancel`)" />
        <label class="flex flex-col gap-1.5">
            <span class="text-xs text-muted">{{ t(`phoneRules.report.phrases`) }}</span>
            <textarea v-model="text" rows="4" :class="ui.input()" />
        </label>
        <div class="flex flex-col gap-1.5">
            <span class="text-xs text-muted">{{ t(`phoneRules.editor.apps`) }}</span>
            <AppsField v-model:choice="choice" v-model:apps="apps" :told="told" class="basis-auto" />
        </div>
        <div class="flex flex-wrap items-center gap-2">
            <button
                v-if="notices !== undefined"
                type="button"
                :class="ui.textButton({ size: `xs`, tone: `danger`, flush: true })"
                @click="emit(`save`, undefined)"
            >
                {{ t(`phoneRules.report.stop`) }}
            </button>
            <span class="ml-auto flex items-center gap-2">
                <Button type="button" size="small" tier="quiet" :label="t(`ui.action.cancel`)" @click="emit(`cancel`)" />
                <Button type="submit" size="small" tier="accent" :label="t(`ui.action.save`)" :disabled="!ready" />
            </span>
        </div>
    </form>
</template>
