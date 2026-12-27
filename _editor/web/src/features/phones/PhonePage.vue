<!-- One paired phone: whether it holds its rules, what waits for an answer, the rules, what it reports, how far an agent may go, who answers for it, and what it reported. One page for whoever manages it and whoever carries it. -->
<script setup lang="ts">
import type { PhoneException, PhoneRule, PhoneRulesState } from "@intentic/sandbox-contract/schemas/phone-rules";
import { Button, Icon, Notice, Page, PageHeader, ui } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { formatClock } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { phoneSystem } from "../../models/capabilities/connections";
import { closuresNow, heldTitles } from "../../models/phone-rules/closureWords";
import { appNames, toldApps } from "../../models/phone-rules/phoneApps";
import { withoutRule, withRule } from "../../models/phone-rules/ruleDraft";
import { minutesWords } from "../../models/phone-rules/phoneRuleWords";
import { usePhoneFacts } from "../../models/phone-rules/usePhoneFacts";
import { usePhoneSignals, usePhoneWrites } from "../../models/phone-rules/usePhoneRules";
import { capabilityRoute, phoneScreenRoute } from "../../models/sandbox/devices/deviceLinks";
import { usePhoneScreen } from "../../models/sandbox/devices/remote/usePhoneScreen";
import PhoneRuleList from "../../parts/phone-rules/PhoneRuleList.vue";
import ExposedReason from "./ExposedReason.vue";
import PhoneAgent from "./PhoneAgent.vue";
import PhoneAsks from "./PhoneAsks.vue";
import PhoneClosures from "./PhoneClosures.vue";
import PhoneManagement from "./PhoneManagement.vue";
import PhoneReports from "./PhoneReports.vue";
import PhoneStatus from "./PhoneStatus.vue";
import PhoneTimeline from "./PhoneTimeline.vue";
import StaleSaveDialog from "./StaleSaveDialog.vue";
import TimeButton from "./TimeButton.vue";

const t = useT();
const { phone } = defineProps<{ phone: PhoneRulesState }>();

const facts = usePhoneFacts(
    () => phone.phone,
    () => phone.manages,
);
const reported = usePhoneSignals(() => phone.phone);
const told = computed(() => toldApps(facts.value, reported.signals.value));
const nameOf = computed(() => appNames(told.value));
// Its screen to see and use from here; a watch has none to show.
const screen = usePhoneScreen(() => phone.phone);
const showsScreen = computed(() => phone.manages && screen.offered.value && facts.value?.form !== `watch`);

const writes = usePhoneWrites(() => phone);
const config = computed(() => writes.config.value ?? phone.config);
const allRules = computed<readonly PhoneRule[]>(() => [...config.value.rules, ...phone.organisation]);

// A phone whose app cannot hold rules, with none written for it yet: there is nothing here to set until it can.
const cannot = computed(() => phone.supported === false && !config.value.managed && allRules.value.length === 0);

const now = useNow(true, 30_000);
const standing = computed<ReadonlyMap<string, PhoneException>>(
    () => new Map(phone.exceptions.filter((given) => given.until > now.value).map((given) => [given.rule, given])),
);
const closures = computed(() => closuresNow(phone.closures, now.value));
const titleOf = computed(() => heldTitles(allRules.value, phone.closures, nameOf.value));
const closing = ref(false);
const waiting = computed(() => new Map(phone.asks.map((ask) => [ask.rule, ask])));
const leftWords = (given: PhoneException): string =>
    t(`phoneRules.time.lifted`, { until: formatClock(given.until), left: minutesWords(Math.ceil((given.until - now.value) / 60_000)) });

const writeRule = (rule: PhoneRule): void => void writes.save((current) => ({ ...current, rules: withRule(current.rules, rule) }));
const removeRule = (id: string): void => void writes.save((current) => ({ ...current, rules: withoutRule(current.rules, id) }));
</script>

<template>
    <Page width="wide">
        <PageHeader
            :title="phone.manages ? phone.phone : t(`phoneRules.page.yours`)"
            :description="facts === undefined ? undefined : phoneSystem(facts)"
        >
            <template v-if="phone.manages" #actions>
                <Button
                    v-if="showsScreen"
                    :as="RouterLink"
                    :to="phoneScreenRoute(phone.phone)"
                    size="small"
                    tier="boring"
                    :label="t(`sandbox.deviceRemote.screen`)"
                    data-phone-screen
                >
                    <template #icon><Icon name="screen" /></template>
                </Button>
                <Button
                    v-if="phone.manages && !cannot && !closing"
                    size="small"
                    tier="boring"
                    :label="t(`phoneRules.closures.start`)"
                    @click="closing = true"
                />
                <!-- What agents and people may use of it, and its pairing, are its card's; the Devices board opens this page. -->
                <RouterLink
                    v-tooltip.bottom="t(`phoneRules.page.connection`)"
                    :to="capabilityRoute(`android`, { edit: phone.phone })"
                    :class="ui.iconButton({ size: `md` })"
                    :aria-label="t(`phoneRules.page.connection`)"
                    data-phone-connection
                >
                    <Icon name="sliders-h" class="text-sm" />
                </RouterLink>
            </template>
        </PageHeader>

        <!-- Two columns by the room the page has, which a docked chat takes from it, not by the window. -->
        <div class="@container">
            <div class="grid grid-cols-1 items-start gap-x-8 gap-y-6 @4xl:grid-cols-[minmax(0,1fr)_22rem] @4xl:grid-rows-[auto_1fr]">
                <div class="flex min-w-0 flex-col gap-6">
                    <PhoneStatus :phone="phone" :store="facts?.build === `play`" :now="now" />
                    <Notice v-if="phone.manages && phone.exposed && phone.config.user !== undefined" tone="warning"
                        ><ExposedReason :person="phone.config.user"
                    /></Notice>
                    <Notice v-if="writes.failure.value !== undefined" :of="writes.failure.value" />

                    <PhoneAsks
                        v-if="phone.manages && phone.asks.length > 0"
                        :asks="phone.asks"
                        :title-of="titleOf"
                        :now="now"
                        :answer="writes.answer"
                    />

                    <PhoneClosures
                        v-model:writing="closing"
                        :closures="closures"
                        :manages="phone.manages"
                        :managed="config.managed"
                        :manager="phone.manager"
                        :now="now"
                        :told="told"
                        :name-of="nameOf"
                        :lifted="standing"
                        :left-words="leftWords"
                        :waiting="waiting"
                        :close="writes.close"
                        :open="writes.open"
                        :time="writes.time"
                    />

                    <PhoneRuleList
                        v-if="!cannot"
                        :rules="config.rules"
                        :label="t(`phoneRules.list.title`)"
                        :told="told"
                        :editable="phone.manages"
                        @write="writeRule"
                        @remove="removeRule"
                    >
                        <template #note="{ rule }">
                            <span v-if="standing.get(rule.id) !== undefined" class="block text-success">{{ leftWords(standing.get(rule.id)!) }}</span>
                            <span v-else-if="!phone.manages && waiting.get(rule.id) !== undefined" class="block text-warning">{{
                                t(`phoneRules.time.waiting`, { time: minutesWords(waiting.get(rule.id)!.minutes) })
                            }}</span>
                        </template>
                        <template #action="{ rule }">
                            <Button
                                v-if="phone.manages && standing.get(rule.id) !== undefined"
                                size="small"
                                tier="quiet"
                                :label="t(`phoneRules.time.takeBack`)"
                                @click="writes.endTime(standing.get(rule.id)!.id)"
                            />
                            <TimeButton
                                v-else-if="
                                    rule.enabled && rule.act === `stop` && standing.get(rule.id) === undefined && waiting.get(rule.id) === undefined
                                "
                                :way="phone.manages ? `give` : config.managed ? `ask` : `take`"
                                :send="(minutes, why) => writes.time(rule.id, minutes, why)"
                            />
                        </template>
                    </PhoneRuleList>

                    <PhoneRuleList
                        v-if="phone.organisation.length > 0"
                        :rules="phone.organisation"
                        :label="t(`phoneRules.list.organisation`)"
                        :told="told"
                    />
                </div>

                <div v-if="!cannot" class="flex min-w-0 flex-col gap-6 @4xl:row-span-2">
                    <PhoneReports
                        :report="config.report"
                        :manages="phone.manages"
                        :told="told"
                        @write="(report) => writes.save((current) => ({ ...current, report }))"
                    />
                    <PhoneAgent
                        :bounds="config.agent"
                        :given="phone.givenToday"
                        :manages="phone.manages"
                        @write="(agent) => writes.save((current) => ({ ...current, agent }))"
                    />
                    <PhoneManagement
                        :phone="phone.phone"
                        :config="config"
                        :held="phone.held"
                        :manager="phone.manager"
                        :manages="phone.manages"
                        :read-code="writes.recovery"
                        @user="(user) => writes.save(({ user: _was, ...current }) => (user === undefined ? current : { ...current, user }))"
                        @managed="(managed) => writes.save((current) => ({ ...current, managed }))"
                    />
                </div>

                <PhoneTimeline v-if="!cannot" :reported="reported" :title-of="titleOf" :name-of="nameOf" />
            </div>
        </div>

        <StaleSaveDialog :stale="writes.stale.value" :name-of="nameOf" @settle="writes.settleStale" />
    </Page>
</template>
