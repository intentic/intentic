<!-- Apps closed for a while, now or soon: what, until when, why and what to do instead, with the way to open them early or ask for it. -->
<script setup lang="ts">
import type { PhoneClosure, PhoneException, PhoneTimeAnswer, PhoneTimeAsk } from "@intentic/sandbox-contract/schemas/phone-rules";
import { Button, Row, ROW_BLOCK_PAD, RowGroup, ui, useRowDensity } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { closureWhen } from "../../models/phone-rules/closureWords";
import type { AppName, PhoneApp } from "../../models/phone-rules/phoneApps";
import { appsWords, minutesWords } from "../../models/phone-rules/phoneRuleWords";
import type { NewClosure } from "../../models/phone-rules/usePhoneRules";
import CloseAppsForm from "./CloseAppsForm.vue";
import TimeButton from "./TimeButton.vue";

const t = useT();
const { closures, manages, managed, manager, now, told, nameOf, lifted, leftWords, waiting, close, open, time } = defineProps<{
    closures: readonly PhoneClosure[];
    manages: boolean;
    managed: boolean;
    manager: string | undefined;
    now: number;
    told: readonly PhoneApp[];
    nameOf: AppName;
    /** Time given on one of them, and a request waiting for it, by its id. */
    lifted: ReadonlyMap<string, PhoneException>;
    leftWords: (given: PhoneException) => string;
    waiting: ReadonlyMap<string, PhoneTimeAsk>;
    close: (closure: NewClosure) => Promise<boolean>;
    open: (id: string) => Promise<boolean>;
    time: (id: string, minutes: number, why: string) => Promise<PhoneTimeAnswer | undefined>;
}>();
const writing = defineModel<boolean>("writing", { required: true });

const tier = useRowDensity(() => undefined);

const byWords = (closure: PhoneClosure): string =>
    closure.by === `agent`
        ? t(`phoneRules.closures.byAgent`)
        : manager === undefined
          ? t(`phoneRules.closures.byManager`)
          : t(`phoneRules.closures.by`, { manager });
</script>

<template>
    <RowGroup v-if="writing || closures.length > 0" :label="t(`phoneRules.closures.title`)">
        <div v-if="writing">
            <Row icon="lock" :title="t(`phoneRules.closures.new`)" />
            <div class="border-t border-line-subtle" :class="ROW_BLOCK_PAD[tier]">
                <CloseAppsForm :told="told" :send="close" @done="writing = false" />
            </div>
        </div>
        <Row v-for="closure in closures" :key="closure.id" :icon="closure.from <= now ? `lock` : `clock`" :title="appsWords(closure.apps, nameOf)">
            <template #description>
                <span class="block">{{ closureWhen(closure, now) }} · {{ byWords(closure) }}</span>
                <span v-if="closure.why !== undefined" class="block text-content">{{ closure.why }}</span>
                <a
                    v-if="closure.instead !== undefined && `url` in closure.instead"
                    :href="closure.instead.url"
                    target="_blank"
                    rel="noopener noreferrer"
                    :class="ui.textButton({ inline: true }, `block`)"
                    >{{ closure.instead.label }}</a
                >
                <span v-else-if="closure.instead !== undefined" class="block">{{ closure.instead.label }}</span>
                <span v-if="lifted.get(closure.id) !== undefined" class="block text-success">{{ leftWords(lifted.get(closure.id)!) }}</span>
                <span v-else-if="!manages && waiting.get(closure.id) !== undefined" class="block text-warning">{{
                    t(`phoneRules.time.waiting`, { time: minutesWords(waiting.get(closure.id)!.minutes) })
                }}</span>
            </template>
            <template #control>
                <Button v-if="manages" size="small" tier="quiet" :label="t(`phoneRules.closures.open`)" @click="open(closure.id)" />
                <TimeButton
                    v-else-if="lifted.get(closure.id) === undefined && waiting.get(closure.id) === undefined"
                    :way="managed ? `ask` : `take`"
                    :send="(minutes, why) => time(closure.id, minutes, why)"
                />
            </template>
        </Row>
    </RowGroup>
</template>
