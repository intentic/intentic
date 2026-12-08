<!-- A PROCESS'S PAGE, the same in both faces (processReport.ts): on Home in the chat's place, in a local window as a route
     of its shell. What it is and where it stands, how far, what it asks of the reader, why it stopped, and every press it
     takes, answered here rather than on another screen. The run is never this page's: leaving it changes nothing, which
     the page says. A face that has more to show (Devices' card on This computer) puts it in the slot.
     READ AT A GLANCE (2026-11-22), as Home's new sandbox reads (features/home/newSandbox/HomeNewSandbox.vue): the run's
     face and name with its percent beside them, and under them one line of where it is (the step of how many, what it is
     doing, the time left) while it runs, or what it waits for, or that it stopped, in that state's tone.
     AN ENDING THAT FEELS LIKE ONE (2026-12-08, the owner: "To się zakończyło." was all a new sandbox's page said once it was
     made, "a very poor success screen"). A run that finished well is an arrival: what it made, large, with a check landing
     on it, said as a fact ("shop is ready"), where it runs and the one step left, and the press that takes it. The app puts
     a finished run off its list by itself a moment later (processes.rs `DONE_LINGER`), so the page keeps the last word it
     had about its run rather than falling to nothing under the reader. A page whose run it never saw end says so plainly,
     with the way back. -->
<script setup lang="ts">
import { Button, Meter, Page, SandboxLogo, SectionHeader, toneDot, tonePlate, toneTint, useCopied } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, shallowRef, watch } from "vue";
import { type ProcessAction, processAsks, processLive, type ProcessNeed, type ProcessReport } from "../../app/environments/processes/processReport";
import { processTileOf } from "../../models/processes/processTiles";
import { processActionLabel, processDoneLine, processDoneTitle, quietAction } from "../../models/processes/processWords";

// `id`: the run the address names, so the last word kept about one run is never drawn on another's page.
const { report: heard, id } = defineProps<{ report: ProcessReport | undefined; id?: string | undefined }>();
// A press, with the report it was made on: once the app has put a finished run away, the page's own copy is the only one.
const emit = defineEmits<{ act: [act: ProcessAction, need?: string, on?: ProcessReport] }>();
const t = useT();

// THE LAST WORD ABOUT THE RUN: the app's list drops a run that finished well a moment after (processes.rs `DONE_LINGER`),
// and its page went to "This has ended." under the reader who was watching it land. A finished run is kept as it was last
// heard; one that left the list while it still ran or had stopped is not, since how it ended is unknown.
const lastHeard = shallowRef<ProcessReport | undefined>(heard);
watch(
    () => heard,
    (now) => {
        if (now !== undefined) {
            lastHeard.value = now;
        }
    },
);
const report = computed((): ProcessReport | undefined => {
    if (heard !== undefined) {
        return heard;
    }
    const last = lastHeard.value;
    return last?.state === `done` && (id === undefined || last.id === id) ? last : undefined;
});
const done = computed(() => report.value?.state === `done`);

const tile = computed(() => (report.value === undefined ? undefined : processTileOf(report.value)));
const share = computed(() => (report.value?.percent === undefined || !processLive(report.value) ? undefined : report.value.percent / 100));
const percent = computed(() => (share.value === undefined || report.value?.state !== `running` ? undefined : Math.round(share.value * 100)));
// Running, the line is where it is: its place, what it is doing and what is left, in the owner's words as they came.
// Otherwise it is the state's own line (processWords.ts): what it waits for, that it stopped, that it is done.
const running = computed(() => report.value?.state === `running`);
const progressLine = computed(() =>
    [report.value?.position, report.value?.line, report.value?.remaining].filter((part): part is string => part !== undefined && part !== ``).join(` · `),
);
const statusLine = computed(() => (running.value && progressLine.value !== `` ? progressLine.value : tile.value?.note));
const statusTone = computed(() => {
    switch (report.value?.state) {
        case `waiting`:
            return processAsks(report.value) ? `font-medium text-warning` : `text-muted`;
        case `failed`:
            return `font-medium text-danger`;
        case `done`:
            return `text-success`;
        case `running`:
            return `text-content`;
        default:
            return `text-muted`;
    }
});
const actions = computed(() => report.value?.actions ?? []);
const needs = computed(() => report.value?.needs ?? []);

// A need's Copy is answered here, never by the run: its detail (the note for whoever manages the antivirus, the app's
// agent_install.rs) onto the clipboard, and the press says it landed.
const { copied, copy } = useCopied();
const copiedNeed = ref<string | undefined>(undefined);
const pressNeed = (act: ProcessAction, need: ProcessNeed, from: EventTarget | null): void => {
    if (act !== `copy`) {
        emit(`act`, act, need.id, report.value);
        return;
    }
    if (need.detail === undefined) {
        return;
    }
    copiedNeed.value = need.id;
    void copy(need.detail, from instanceof Element ? from : null);
};
const needActionLabel = (act: ProcessAction, need: ProcessNeed): string =>
    act === `copy` && copied.value && copiedNeed.value === need.id ? t(`processes.action.copied`) : processActionLabel(act, report.value);

// FINISHED WELL: its own press first (Open shop), and the put-away beside it said as the choice it is ("Not now") while
// there is something to open; a run that offers nothing still has a way off its page.
const doneActions = computed((): readonly ProcessAction[] => (actions.value.length > 0 ? actions.value : [`dismiss`]));
const opens = computed(() => actions.value.includes(`open`));
const doneLabel = (act: ProcessAction): string =>
    act === `dismiss` ? (opens.value ? t(`processes.page.later`) : t(`ui.action.close`)) : processActionLabel(act, report.value);
const press = (act: ProcessAction): void => emit(`act`, act, undefined, report.value);
</script>

<template>
    <section class="flex min-h-0 min-w-0 flex-1 flex-col" :aria-label="tile?.title" data-process-page>
        <div class="min-h-0 flex-1 overflow-y-auto">
            <Page>
                <div class="mx-auto flex w-full max-w-xl flex-col gap-6 py-8">
                    <!-- Gone, and never seen to end well: said plainly, with the way back. -->
                    <div v-if="report === undefined || tile === undefined" class="flex flex-col items-center gap-4 py-16 text-center" data-process-gone>
                        <span class="flex size-14 items-center justify-center rounded-2xl bg-content/5 text-2xl text-muted">
                            <Icon name="history" aria-hidden="true" />
                        </span>
                        <div class="flex flex-col items-center gap-1.5">
                            <h1 class="text-lg font-semibold text-content">{{ t(`processes.page.goneTitle`) }}</h1>
                            <p class="max-w-sm text-sm text-muted">{{ t(`processes.page.goneLine`) }}</p>
                        </div>
                        <Button tier="quiet" :label="t(`ui.action.close`)" @click="emit(`act`, `dismiss`)" />
                    </div>

                    <!-- FINISHED WELL, an arrival: what it made, large, the check landing on it a beat later, the fact in a
                         sentence, and the one press that takes the reader there. -->
                    <div v-else-if="done" class="ui-enter flex flex-col items-center gap-7 py-14 text-center" role="status" data-process-done>
                        <span class="relative">
                            <span class="flex size-24 items-center justify-center rounded-3xl bg-content/5 text-4xl text-muted">
                                <SandboxLogo v-if="`logo` in tile.glyph" :image="null" :name="tile.glyph.logo" :size="64" />
                                <Icon v-else :name="tile.glyph.icon" aria-hidden="true" />
                            </span>
                            <!-- One ripple off the check as it lands; none under reduced motion, where the check simply stands. -->
                            <span
                                :class="
                                    toneDot(
                                        `success`,
                                        `pointer-events-none absolute -bottom-2 -right-2 hidden size-9 rounded-full motion-safe:block motion-safe:animate-[ui-beacon-ping_1100ms_cubic-bezier(0,0,0.2,1)_380ms_1_both]`,
                                    )
                                "
                                aria-hidden="true"
                            ></span>
                            <span
                                :class="tonePlate(`success`, `absolute -bottom-2 -right-2 flex size-9 items-center justify-center rounded-full text-base ring-4 ring-canvas`)"
                                data-process-done-mark
                            >
                                <Icon name="check" class="motion-safe:animate-[ui-check-in_360ms_cubic-bezier(0.2,0.9,0.3,1.25)_220ms_both]" aria-hidden="true" />
                            </span>
                        </span>
                        <div class="flex flex-col items-center gap-2">
                            <h1 class="text-2xl font-semibold text-content" data-process-done-title>{{ processDoneTitle(report) }}</h1>
                            <p class="max-w-md text-balance text-sm text-muted">{{ processDoneLine(report) }}</p>
                        </div>
                        <div class="flex flex-wrap items-center justify-center gap-2" data-process-actions>
                            <Button
                                v-for="(act, at) in doneActions"
                                :key="act"
                                :label="doneLabel(act)"
                                :tier="quietAction(act) ? `quiet` : at === 0 ? `accent` : `boring`"
                                :icon-pos="act === `open` ? `right` : undefined"
                                @click="press(act)"
                            >
                                <!-- The slot's own class carries PrimeVue's side for it: without it the arrow stood before the words. -->
                                <template v-if="act === `open`" #icon="{ class: side }"><Icon name="arrow-right" :class="side" aria-hidden="true" /></template>
                            </Button>
                        </div>
                    </div>

                    <template v-else>
                        <header class="flex items-start gap-4" :data-state="report.state">
                            <span class="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-content/5 text-2xl text-muted">
                                <SandboxLogo v-if="`logo` in tile.glyph" :image="null" :name="tile.glyph.logo" :size="40" />
                                <Icon v-else :name="tile.glyph.icon" aria-hidden="true" />
                            </span>
                            <div class="flex min-w-0 flex-1 flex-col gap-1">
                                <div class="flex items-baseline gap-3">
                                    <h1 class="min-w-0 flex-1 truncate text-xl font-semibold text-content">{{ tile.title }}</h1>
                                    <span v-if="percent !== undefined" class="shrink-0 font-mono text-lg tabular-nums text-muted" data-process-percent>{{ percent }}%</span>
                                </div>
                                <p class="flex items-center gap-2 text-sm" :class="statusTone" data-process-note>
                                    <Icon v-if="processLive(report) && !processAsks(report)" name="spinner" spin class="shrink-0 text-xs text-link" aria-hidden="true" />
                                    <Icon v-else-if="processAsks(report) || report.state === `failed`" name="exclamation-circle" class="shrink-0" aria-hidden="true" />
                                    {{ statusLine }}
                                </p>
                            </div>
                        </header>

                        <Meter v-if="share !== undefined" :value="share" size="md" :label="tile.title" :valuetext="statusLine" class="w-full" />

                        <div v-if="report.failure" :class="toneTint(`danger`, `soft`, `flex flex-col gap-1 rounded-lg px-4 py-3`)" data-process-failure>
                            <span class="text-xs font-medium text-danger">{{ t(`processes.page.failedBecause`) }}</span>
                            <p class="whitespace-pre-line text-sm text-content">{{ report.failure }}</p>
                        </div>

                        <div v-if="needs.length > 0" class="flex flex-col gap-2" data-process-needs>
                            <SectionHeader :label="t(`processes.page.needs`)" :heading="2" />
                            <ul class="flex flex-col gap-2">
                                <li v-for="need in needs" :key="need.id" class="flex flex-col gap-2 rounded-lg bg-card p-3 shadow-sm">
                                    <div class="flex min-w-0 flex-col gap-0.5">
                                        <span class="text-sm font-medium text-content">{{ need.label }}</span>
                                        <span v-if="need.detail" class="whitespace-pre-line text-xs text-muted" data-process-need-detail>{{ need.detail }}</span>
                                    </div>
                                    <div v-if="need.actions?.length" class="flex flex-wrap gap-2">
                                        <Button
                                            v-for="(act, at) in need.actions"
                                            :key="act"
                                            size="small"
                                            :label="needActionLabel(act, need)"
                                            :tier="quietAction(act) ? `quiet` : at === 0 ? `accent` : `boring`"
                                            @click="pressNeed(act, need, $event.currentTarget)"
                                        />
                                    </div>
                                </li>
                            </ul>
                        </div>

                        <slot :report="report" />

                        <div v-if="actions.length > 0" class="flex flex-wrap items-center gap-2" data-process-actions>
                            <Button
                                v-for="(act, at) in actions"
                                :key="act"
                                :label="processActionLabel(act, report)"
                                :tier="quietAction(act) ? `quiet` : at === 0 ? `accent` : `boring`"
                                @click="press(act)"
                            />
                        </div>

                        <p v-if="report.state === `running`" class="border-t border-line pt-4 text-xs text-muted">{{ t(`processes.page.meanwhile`) }}</p>
                    </template>
                </div>
            </Page>
        </div>
    </section>
</template>
