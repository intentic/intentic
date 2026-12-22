<!-- What waits for whoever manages the phone: each request for more time, given as asked or for other minutes, or refused. -->
<script setup lang="ts">
import type { PhoneRule, PhoneTimeAsk } from "@intentic/sandbox-contract/schemas/phone-rules";
import { Button, Picker, Row, RowGroup } from "@intentic/ui";
import { timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import type { AppName } from "../../models/phone-rules/phoneApps";
import { minuteChoices } from "../../models/phone-rules/minuteChoices";
import { minutesWords, ruleOf, ruleTitle } from "../../models/phone-rules/phoneRuleWords";

const t = useT();
const { asks, rules, nameOf, now, answer } = defineProps<{
    asks: readonly PhoneTimeAsk[];
    rules: readonly PhoneRule[];
    nameOf: AppName;
    now: number;
    answer: (ask: string, answer: `give` | `refuse`, minutes?: number) => Promise<boolean>;
}>();

// The minutes picked for a request in place of the ones it asked for.
const picked = ref<Readonly<Record<string, string>>>({});

const byWords = (by: string): string => (by === `phone` ? t(`phoneRules.asks.byPhone`) : by === `agent` ? t(`phoneRules.asks.byAgent`) : by);

const rows = computed(() =>
    asks.map((ask) => {
        const rule = ruleOf(rules, ask.rule);
        return {
            ask,
            title:
                rule === undefined
                    ? t(`phoneRules.asks.more`, { time: minutesWords(ask.minutes) })
                    : t(`phoneRules.asks.moreOn`, { time: minutesWords(ask.minutes), rule: ruleTitle(rule, nameOf) }),
            from: `${byWords(ask.by)} · ${timeAgo(ask.at, { now })}`,
            minutes: picked.value[ask.id] ?? String(ask.minutes),
            choices: minuteChoices(ask.minutes).map((minutes) => ({ value: String(minutes), label: minutesWords(minutes) })),
        };
    }),
);
</script>

<template>
    <RowGroup :label="t(`phoneRules.asks.title`)" tone="warning">
        <Row v-for="row in rows" :key="row.ask.id" icon="clock" wide-control>
            <template #title>{{ row.title }}</template>
            <template #description>
                <span v-if="row.ask.why !== undefined" class="block text-content">{{ row.ask.why }}</span>
                <span class="block">{{ row.from }}</span>
            </template>
            <template #control>
                <Picker
                    variant="ghost"
                    :model-value="row.minutes"
                    :options="row.choices"
                    :aria-label="t(`phoneRules.asks.minutes`)"
                    @update:model-value="(minutes) => (picked = { ...picked, [row.ask.id]: minutes ?? row.minutes })"
                />
                <Button size="small" tier="quiet" :label="t(`phoneRules.asks.refuse`)" @click="answer(row.ask.id, `refuse`)" />
                <Button size="small" tier="accent" :label="t(`phoneRules.asks.give`)" @click="answer(row.ask.id, `give`, Number(row.minutes))" />
            </template>
        </Row>
    </RowGroup>
</template>
