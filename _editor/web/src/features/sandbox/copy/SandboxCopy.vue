<script setup lang="ts">
import type { CopyItem, CopyJobItem } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { EmptyState, Notice, RowGroup, RowNote, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { sleepOfSandbox } from "../../../client/sandbox/wake/sandboxAnswer";
import { here, page, toInside } from "../../../lib/routes/links";
import { copyAsk, copySources } from "../../../models/copies/copyFrom";
import { clearChoice, copyChoiceOf } from "../../../models/copies/copyPicks";
import { askedPicks, keptPicks, nothingToCopy, pressItem, recommendedPicks, tallyOf } from "../../../models/copies/copyPlan";
import { UPDATE_ACTION_ANCHOR } from "../../../models/sandbox/updateAnchor";
import { useAppPresses, useNativeApps } from "../../run/apps/useNativeApps";
import ImportCard from "../access/ImportCard.vue";
import CopyBar from "./CopyBar.vue";
import CopyJobView from "./CopyJobView.vue";
import CopyList from "./CopyList.vue";
import CopyOffers from "./CopyOffers.vue";
import CopyOutline from "./CopyOutline.vue";
import CopyRow from "./CopyRow.vue";
import CopySource from "./CopySource.vue";
import { useCopies } from "./useCopies";

// COPYING FROM ANOTHER OF THE READER'S SANDBOXES INTO THIS ONE, whole or a thing at a time, now or any time later. One
// page, always about the sandbox it is opened in. Everything worth having is ticked already, so making a new sandbox like
// another is two presses: the sandbox, and Copy; a door that knows both (`?from=&pick=`, models/copies/copyFrom.ts)
// leaves one. While a copy goes on the page is that copy, and once it is over what is left to do comes before what still
// differs.
//
// A file from somewhere else (another platform's bundle, another assistant's setup) is the page's foot: the same wish from
// a place this one cannot ask.

const t = useT();
const route = useRoute();
const router = useRouter();
const { sandboxes, activeSandboxId } = useSandbox();

const sources = computed(() => copySources(sandboxes.value ?? [], activeSandboxId.value));
const ask = computed(() => copyAsk(route.query));
const choice = computed(() => copyChoiceOf(activeSandboxId.value ?? ``));

// The address's sandbox, else the one the ticks were made on, else the only one there is.
const source = computed(() => {
    const only = sources.value.length === 1 ? sources.value[0] : undefined;
    const named = ask.value.from ?? choice.value.from;
    return sources.value.find((row) => row.id === named) ?? only;
});
const copies = useCopies(source);
const { plan, job, going, reading } = copies;

const step = computed(() => (reading.value?.state === `running` ? (reading.value.progress ?? `reading`) : undefined));
const readFailure = computed(() => (reading.value?.state === `failed` ? reading.value.failure : undefined));

const look = (wake = false): void => {
    const from = source.value;
    if (from !== undefined && !going.value) {
        copies.look(from, wake || sleepOfSandbox(from) !== undefined);
    }
};
// READ BY ITSELF once the page knows which sandbox: a press to see a list nobody can see yet asks nothing. Only one that
// sleeps waits for a press, unless the address named it, which was the press.
watch(
    () => [source.value?.id, copies.loaded.value.state === `ready`, going.value] as const,
    ([id, ready, busy]) => {
        const from = source.value;
        if (
            id === undefined ||
            from === undefined ||
            !ready ||
            busy ||
            !copies.available.value ||
            !copies.stale() ||
            reading.value?.state === `running`
        ) {
            return;
        }
        if (sleepOfSandbox(from) === undefined || ask.value.from === from.id) {
            look();
        }
    },
    { immediate: true },
);

const choose = (id: string | undefined): void => {
    clearChoice(choice.value);
    void router.replace({ query: { ...route.query, from: id, pick: undefined } });
};

/* ---- The ticks ---------------------------------------------------------------------------------------------------- */

const asked = computed((): readonly CopyItem[] => askedPicks(ask.value.pick, plan.value?.items ?? []));
// A thing the address names that the other sandbox does not have, once everything there is listed.
const missing = computed(() => plan.value !== undefined && ask.value.pick.length > 0 && asked.value.length === 0);

// What is ticked when a list arrives: what the address asked for, else everything recommended. Not after a copy that is
// still on the page: what is left of the list then was left out on purpose. A list read again keeps the person's ticks.
watch(
    () => [plan.value?.token, plan.value === undefined ? undefined : source.value?.id, ask.value.pick.join(`,`)] as const,
    ([, from, pick], before) => {
        const held = plan.value;
        if (held === undefined) {
            return;
        }
        const mine = choice.value;
        const other = mine.from !== from;
        if (other) {
            clearChoice(mine);
            mine.from = from;
        }
        if (!held.credentials) {
            mine.credentials = false;
        }
        if (mine.touched && !other && (before === undefined || before[2] === pick)) {
            mine.picks = keptPicks(mine.picks, held.items, mine.tree);
            return;
        }
        const wanted = asked.value.filter((item) => item.state === `new` || item.state === `changed`);
        mine.picks =
            ask.value.pick.length > 0 ? new Set(wanted.map((item) => item.id)) : job.value === undefined ? recommendedPicks(held.items) : new Set();
    },
    { immediate: true },
);

const tally = computed(() => tallyOf(plan.value?.items ?? [], choice.value.picks, choice.value.tree, choice.value.credentials));
const leave = (item: CopyItem): void => {
    choice.value.picks = pressItem(item, choice.value.picks, choice.value.tree, plan.value?.items ?? []);
    choice.value.touched = true;
};

const start = async (): Promise<void> => {
    const held = plan.value;
    if (held !== undefined && (await copies.begin(held.token, tally.value.items, choice.value.credentials))) {
        clearChoice(choice.value);
        choice.value.from = source.value?.id;
        // What the address asked for is on its way: the page is now about what came of it.
        void router.replace({ query: { ...route.query, pick: undefined } });
    }
};

/* ---- What a copy leaves to open ------------------------------------------------------------------------------------- */

const apps = useNativeApps(computed(() => job.value?.items.some((item) => item.app !== undefined) === true));
const presses = useAppPresses(router);
const appOf = (key: string | undefined) => apps.state.value?.installed.find((app) => app.key === key);
const open = (item: CopyJobItem): void => {
    const app = appOf(item.app);
    if (app !== undefined) {
        presses.open(app);
    }
};

const alike = computed(() => plan.value !== undefined && nothingToCopy(plan.value.items));
const cannot = computed(() => plan.value?.items.filter((item) => item.state === `blocked`) ?? []);
</script>

<template>
    <div class="flex flex-col gap-6">
        <!-- This sandbox is from before copying: the way to update it, and nothing that would only fail. -->
        <Notice v-if="!copies.available.value" tone="warning" data-copy-too-old>
            {{ t(`sandbox.copy.tooOldHere`) }}
            <template #actions>
                <RouterLink
                    :to="here(page.sandboxSettings(undefined, { hash: UPDATE_ACTION_ANCHOR }))"
                    :class="ui.textButton({ flush: true }, `font-medium`)"
                    >{{ t(`sandbox.copy.updateIt`) }}</RouterLink
                >
            </template>
        </Notice>

        <template v-else>
            <CopyOffers :copies="copies" />
            <Notice
                v-if="copies.failure.value"
                :of="copies.failure.value"
                :dismiss-label="t(`ui.action.dismiss`)"
                @dismiss="copies.forgetFailures()"
            />

            <CopyJobView v-if="job" :job="job" :copies="copies" :opens="(key) => appOf(key) !== undefined" @open="open" />

            <template v-if="!going">
                <RowGroup v-if="sources.length === 0" :label="t(`sandbox.copy.from`)">
                    <RowNote variant="empty"><EmptyState icon="box" :title="t(`sandbox.copy.noOther`)" /></RowNote>
                </RowGroup>
                <CopySource
                    v-else
                    data-setting="copy-from"
                    :sources="sources"
                    :source="source"
                    :step="step"
                    :read="plan !== undefined || readFailure !== undefined"
                    :held="going"
                    @choose="choose"
                    @look="look()"
                />

                <Notice v-if="readFailure" :of="readFailure.notice" data-copy-read-failed>
                    <template #actions>
                        <RouterLink
                            v-if="readFailure.tooOld && source"
                            :to="toInside(source.id, page.sandboxSettings(undefined, { hash: UPDATE_ACTION_ANCHOR }))"
                            :class="ui.textButton({ flush: true }, `font-medium`)"
                            >{{ t(`sandbox.copy.updateThere`, { name: source.name }) }}</RouterLink
                        >
                        <button v-else type="button" :class="ui.textButton({ flush: true }, `font-medium`)" @click="look(true)">
                            {{ t(`ui.action.tryAgain`) }}
                        </button>
                    </template>
                </Notice>

                <template v-if="plan">
                    <Notice v-if="missing" tone="info">{{ t(`sandbox.copy.askedMissing`, { name: plan.from.name }) }}</Notice>
                    <RowGroup v-if="alike" :label="t(`sandbox.copy.whatToCopy`)">
                        <RowNote icon="check-circle" tone="success">{{
                            cannot.length === 0
                                ? t(`sandbox.copy.alike`, { name: plan.from.name })
                                : t(`sandbox.copy.alikeButThese`, { name: plan.from.name })
                        }}</RowNote>
                        <CopyRow v-for="item in cannot" :key="item.id" :item="item" tick="off" held :credentials="choice.credentials" />
                    </RowGroup>
                    <div v-else>
                        <CopyList :key="plan.from.sandboxId" :plan="plan" :choice="choice" :asked="asked" />
                        <CopyBar
                            v-if="choice.picks.size > 0"
                            v-model:credentials="choice.credentials"
                            class="mt-3"
                            :tally="tally"
                            :free-bytes="plan.freeBytes"
                            :measuring="plan.measuring"
                            :allowed="plan.credentials"
                            :starting="copies.pressing(`start`)"
                            @start="start"
                            @leave="leave"
                        />
                    </div>
                </template>
                <CopyOutline v-else-if="step !== undefined" part />
            </template>
        </template>

        <!-- Somebody here for one app is not asked about a file. -->
        <ImportCard v-if="!going && ask.pick.length === 0" />
    </div>
</template>
