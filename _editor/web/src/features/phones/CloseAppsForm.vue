<!-- Closing apps for a while: which, when it begins, for how long, and what the phone says of it to whoever carries it. -->
<script setup lang="ts">
import type { PhoneApps } from "@intentic/sandbox-contract/schemas/phone-rules";
import { Button, LeaveAsk, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { minuteChoices } from "../../models/phone-rules/minuteChoices";
import type { PhoneApp } from "../../models/phone-rules/phoneApps";
import { minutesWords } from "../../models/phone-rules/phoneRuleWords";
import type { NewClosure } from "../../models/phone-rules/usePhoneRules";
import AppsField from "../../parts/phone-rules/AppsField.vue";

const t = useT();
const { told, send } = defineProps<{ told: readonly PhoneApp[]; send: (closure: NewClosure) => Promise<boolean> }>();
const emit = defineEmits<{ done: [] }>();

// A little ahead, so whoever is in one of them can finish what they are at.
const AHEAD: readonly number[] = [0, 5, 15, 30];

const choice = ref<`only` | `except`>(`only`);
const apps = ref<readonly string[]>([]);
const after = ref(5);
const minutes = ref(60);
const why = ref(``);
const sending = ref(false);

// Said once Close is pressed over it, not while the reader is still on their way there.
const pressed = ref(false);
const unnamed = computed(() => choice.value === `only` && apps.value.length === 0);

const submit = async (): Promise<void> => {
    pressed.value = true;
    if (unnamed.value || sending.value) {
        return;
    }
    const picked: PhoneApps = choice.value === `only` ? { only: [...apps.value] } : { except: [...apps.value] };
    const said = why.value.trim();
    sending.value = true;
    try {
        if (await send({ apps: picked, after: after.value, minutes: minutes.value, ...(said === `` ? {} : { why: said }) })) {
            // allow(view-lifetime): the write is the page's (usePhoneRules.ts) and is over by now; the emit only shuts this form, which a closed page took with it.
            emit(`done`);
        }
    } finally {
        sending.value = false;
    }
};

const LINE = `flex flex-wrap items-center gap-x-4 gap-y-1.5`;
const LABEL = `w-24 shrink-0 text-xs text-muted`;
</script>

<template>
    <form class="flex flex-col gap-4" @submit.prevent="submit">
        <LeaveAsk :when="!sending && (why.trim() !== `` || apps.length > 0)" @leave="emit(`done`)" />
        <div class="flex flex-wrap gap-x-4 gap-y-1.5">
            <span :class="LABEL" class="pt-1.5">{{ t(`phoneRules.editor.apps`) }}</span>
            <AppsField v-model:choice="choice" v-model:apps="apps" :told="told" />
        </div>
        <div :class="LINE">
            <span :class="LABEL">{{ t(`phoneRules.closures.begins`) }}</span>
            <div class="flex flex-wrap gap-1.5" role="group" :aria-label="t(`phoneRules.closures.begins`)">
                <button v-for="wait in AHEAD" :key="wait" type="button" :class="ui.chip({ on: after === wait })" :aria-pressed="after === wait" @click="after = wait">
                    {{ wait === 0 ? t(`phoneRules.closures.now`) : t(`phoneRules.closures.in`, { time: minutesWords(wait) }) }}
                </button>
            </div>
        </div>
        <div :class="LINE">
            <span :class="LABEL">{{ t(`phoneRules.closures.lasts`) }}</span>
            <div class="flex flex-wrap gap-1.5" role="group" :aria-label="t(`phoneRules.closures.lasts`)">
                <button
                    v-for="length in minuteChoices()"
                    :key="length"
                    type="button"
                    :class="ui.chip({ on: minutes === length })"
                    :aria-pressed="minutes === length"
                    @click="minutes = length"
                >
                    {{ minutesWords(length) }}
                </button>
            </div>
        </div>
        <label :class="LINE">
            <span :class="LABEL">{{ t(`phoneRules.closures.why`) }}</span>
            <input
                v-model="why"
                type="text"
                maxlength="300"
                autocomplete="off"
                :placeholder="t(`phoneRules.editor.optional`)"
                :class="ui.input({ size: `sm` }, `min-w-0 flex-1 basis-48`)"
            />
        </label>
        <p v-if="pressed && unnamed" role="alert" class="text-xs text-danger">{{ t(`phoneRules.editor.needsApps`) }}</p>
        <div class="flex items-center justify-end gap-2">
            <Button type="button" size="small" tier="quiet" :label="t(`ui.action.cancel`)" @click="emit(`done`)" />
            <Button type="submit" size="small" tier="accent" :disabled="sending" :label="t(`phoneRules.closures.close`)" />
        </div>
    </form>
</template>
