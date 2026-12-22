<!-- More time on one rule: given by whoever manages the phone, asked for by whoever carries it, or taken by them while nobody manages it. -->
<script setup lang="ts">
import type { PhoneTimeAnswer } from "@intentic/sandbox-contract/schemas/phone-rules";
import { Button, ResponsiveOverlay, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef } from "vue";
import { minuteChoices } from "../../models/phone-rules/minuteChoices";
import { minutesWords } from "../../models/phone-rules/phoneRuleWords";

const t = useT();
const { way, send } = defineProps<{
    way: `give` | `ask` | `take`;
    /** What came of it, or nothing when it was refused. */
    send: (minutes: number, why: string) => Promise<PhoneTimeAnswer | undefined>;
}>();

const anchor = useTemplateRef<HTMLElement>(`anchor`);
const open = ref(false);
const minutes = ref(30);
const why = ref(``);

const label = computed(() => ({ give: t(`phoneRules.time.give`), ask: t(`phoneRules.time.ask`), take: t(`phoneRules.time.take`) })[way]);
const press = computed(() => {
    const time = { time: minutesWords(minutes.value) };
    return { give: t(`phoneRules.time.giveThis`, time), ask: t(`phoneRules.time.askThis`, time), take: t(`phoneRules.time.takeThis`, time) }[way];
});

const submit = async (): Promise<void> => {
    if ((await send(minutes.value, why.value.trim())) !== undefined) {
        open.value = false;
        why.value = ``;
    }
};
</script>

<template>
    <span ref="anchor" class="inline-flex">
        <Button size="small" tier="quiet" :label="label" :aria-expanded="open" @click="open = !open" />
        <ResponsiveOverlay v-model="open" :anchor="anchor ?? undefined" :header="label" side="bottom" cross="end" panel-class="w-72" padded>
            <form class="flex flex-col gap-4" @submit.prevent="submit">
                <div class="flex flex-wrap gap-1.5" role="group" :aria-label="label">
                    <button
                        v-for="choice in minuteChoices()"
                        :key="choice"
                        type="button"
                        :class="ui.chip({ on: minutes === choice })"
                        :aria-pressed="minutes === choice"
                        @click="minutes = choice"
                    >
                        {{ minutesWords(choice) }}
                    </button>
                </div>
                <input
                    v-if="way === `ask`"
                    v-model="why"
                    type="text"
                    maxlength="300"
                    :class="ui.input()"
                    :placeholder="t(`phoneRules.time.why`)"
                    :aria-label="t(`phoneRules.time.why`)"
                />
                <Button type="submit" tier="accent" :label="press" class="self-end" @click.prevent="submit" />
            </form>
        </ResponsiveOverlay>
    </span>
</template>
