<!-- One place on an app's page, under "Where it can run": the sandbox or a computer, with its online dot; how the app
     would run there (a ghost picker where there are several ways, the source's pick first) and what a run of that way
     showed (ticks, crosses, question marks); and its one action: Install, Installed with Open, Quit and Remove, an install's
     progress with Cancel, or why the place takes no press now. What needs the reader is a tinted strip inside the row: an
     installer asking a question, an install that failed, an app whose last open failed, a block one press can lift. -->
<script setup lang="ts">
import type { AppFit, AppListing } from "@intentic/sandbox-contract/schemas/native-apps";
import { FIX_JOB } from "@intentic/sandbox-contract/state/fixes/job-on-ladder";
import { Button, ConfirmDialog, Icon, Meter, Picker, type PickerOption, Row, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import ProgressBar from "primevue/progressbar";
import { computed, inject, ref } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../lib/routes/links";
import { showById } from "../../../models/fleet/useAgents-actions";
import { useNeeds } from "../../../models/needs/useNeeds";
import StartAgentButton from "../../../parts/fleet/StartAgentButton.vue";
import AppQuit from "./AppQuit.vue";
import { blockWords, FACT_MARKS, jobWords, liftLabel, osName } from "./appWords";
import { jobLive, jobShare, type PlaceRow } from "./nativeApps";
import { APP_PRESSES, APPS_STATE, pressKey } from "./useNativeApps";

const t = useT();

const { row, listing, recommended, windows } = defineProps<{
    row: PlaceRow;
    listing: AppListing;
    /** Where Windows builds are added to this place, when it could run them and nothing here offers any. */
    windows: string | undefined;
    /** This place's Install, or its Open once installed, is the page's one accent. */
    recommended: boolean;
}>();
// Which way of running it the row shows: the source's pick until the reader picks another.
const pick = defineModel<string | undefined>("pick");

const presses = inject(APP_PRESSES)!;
const state = inject(APPS_STATE, undefined);
// The job an agent on this source's failure runs as: the source's own where it starts the agent itself.
const fixJobOf = (source: string | undefined): string => state?.value?.sources.find((entry) => entry.source === source)?.fixJob ?? FIX_JOB;

const fitId = (fit: AppFit): string => `${fit.source}:${fit.build}`;
const fit = computed(() => row.fits.find((candidate) => fitId(candidate) === pick.value) ?? row.fits[0]);
const options = computed<PickerOption[]>(() => row.fits.map((candidate) => ({ value: fitId(candidate), label: candidate.how })));

const block = computed(() => row.place.block);
const job = computed(() => row.job);
const going = computed(() => job.value !== undefined && jobLive(job.value) && job.value.phase !== `waiting`);
const waiting = computed(() => job.value?.phase === `waiting`);
const failed = computed(() => job.value?.phase === `failed`);
const installed = computed(() => row.installed);
const lifted = computed(() => (fit.value === undefined ? undefined : presses.lifted(fit.value)));
// The way picked cannot run here until something is lifted, said in the row's strip; without a lift it is the row's line.
const blocked = computed(() => fit.value?.verdict === `blocked`);
const quiet = computed(() => block.value !== undefined || row.fits.length === 0 || (blocked.value && fit.value?.lift === undefined));
const installableHere = computed(
    () => block.value === undefined && installed.value === undefined && !going.value && !waiting.value && fit.value !== undefined && !blocked.value,
);

// Filled while it takes presses, a warning while connected but refusing, a hollow ring while asleep (RunLane's dot).
const dot = computed(() => ui.dot(row.place.online ? { tone: block.value === undefined ? `success` : `warning` } : { hollow: true }));

// A way that runs with a limit worth knowing says it first, beside what a run showed.
const limits = computed(() => (fit.value?.verdict === `issues` ? fit.value.note : undefined));

// The line under the place: how it would run, or why it cannot here at all.
const line = computed(() => {
    if (fit.value === undefined) {
        return listing.builds.includes(row.place.os) ? t(`run.apps.notOffered`) : t(`run.apps.noBuild`, { os: osName(row.place.os) });
    }
    if (blocked.value && fit.value.lift === undefined) {
        return fit.value.note ?? t(`run.apps.cantRunHere`);
    }
    // A package from Debian's own list: the app's version, that it comes from Debian, and that nobody tried it here.
    if (fit.value.archive !== undefined) {
        const version = fit.value.archive.version;
        return version === undefined ? t(`run.apps.debianUntriedPlain`) : t(`run.apps.debianUntried`, { version });
    }
    return fit.value.how;
});

// What the installer asks, where its source says: the step it waits on ("Choose Install in Steam's window"), or, on a
// computer, where on its screen; the sandbox's `window` is a window id, not words.
const asks = computed(() => job.value?.detail ?? (row.place.place === `sandbox` ? undefined : job.value?.window) ?? t(`run.apps.installerAsks`));

// An install's progress: bytes while it downloads, then a bar with no end while it installs.
const share = computed(() => (job.value === undefined ? undefined : jobShare(job.value)));

// After a lift: the chat holding the owner's card it waits on, else the page where that step shows (the rebuild on Environment, a GPU or
// KVM lent from Devices, Docker on Connections).
const { byId } = useNeeds();
const liftNeed = computed(() => (lifted.value?.need === undefined ? undefined : byId(lifted.value.need)));
const liftTarget = computed((): string | undefined => {
    const lift = fit.value?.lift;
    if (lifted.value === undefined || lift === undefined) {
        return undefined;
    }
    if (lift.kind === `environment`) {
        return here(page.sandboxSettings(`environment`));
    }
    return lift.what === `docker` ? here(page.capabilities()) : here(page.devices());
});

const removing = ref(false);
const remove = (): void => {
    removing.value = false;
    if (installed.value !== undefined) {
        presses.remove(installed.value);
    }
};
// Its mark keeps to its words, whatever wraps under them.
const STRIP = `mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-2`;
</script>

<template>
    <Row :data-app-place="row.place.place">
        <template #lead><span :class="dot" aria-hidden="true" /></template>
        <template #title>
            <span :class="block === undefined ? `text-content` : `text-muted`">{{ row.place.label }}</span>
        </template>
        <template #description>
            <Picker
                v-if="options.length > 1 && block === undefined && installed === undefined && !going && !waiting"
                v-model="pick"
                :options="options"
                variant="ghost"
                class="-ml-1.5"
                :placeholder="fit?.how"
                :aria-label="t(`run.apps.howLabel`, { place: row.place.label })"
                :header="t(`run.apps.howLabel`, { place: row.place.label })"
            />
            <span v-else :class="quiet ? `text-subtle` : ``">{{ line }}</span>
        </template>

        <template #control>
            <template v-if="block !== undefined">
                <span v-if="installed !== undefined" class="text-xs text-muted">{{ t(`run.apps.installed`) }}</span>
                <span class="text-xs text-subtle">{{ blockWords(block) }}</span>
            </template>
            <template v-else-if="installed !== undefined">
                <span class="text-xs text-muted">{{ t(`run.apps.installed`) }}</span>
                <Button
                    :tier="recommended ? `accent` : `boring`"
                    size="small"
                    :label="t(`ui.action.open`)"
                    :loading="presses.pending(pressKey.open(installed))"
                    :disabled="going"
                    @click="presses.open(installed)"
                />
                <AppQuit v-if="installed.running && installed.stoppable === true && !going" :key="installed.key" :app="installed" />
                <Button
                    v-if="installed.removable"
                    tier="quiet"
                    tone="danger"
                    size="small"
                    :label="t(`ui.action.remove`)"
                    :disabled="going"
                    @click="removing = true"
                />
            </template>
            <Button
                v-else-if="going && job !== undefined"
                tier="quiet"
                size="small"
                :label="t(`ui.action.cancel`)"
                :loading="presses.pending(pressKey.cancel(job))"
                @click="presses.cancel(job)"
            />
            <Button
                v-else-if="installableHere && fit !== undefined"
                :tier="recommended && !failed ? `accent` : `boring`"
                size="small"
                :label="t(`run.apps.install`)"
                :loading="presses.pending(pressKey.install(fit))"
                @click="presses.install(fit, listing.name)"
            />
            <RouterLink v-else-if="fit === undefined && windows !== undefined && listing.builds.includes(`windows`)" :to="windows" :class="ui.textButton()">{{ t(`run.apps.addWindows`) }}</RouterLink>
        </template>

        <template v-if="limits !== undefined || (fit?.facts.length ?? 0) > 0 || going || waiting || failed || installed?.problem !== undefined || (blocked && fit?.lift !== undefined && block === undefined)" #below>
            <ul v-if="fit !== undefined && (fit.facts.length > 0 || limits !== undefined) && !going" class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                <li v-if="limits !== undefined" class="flex items-baseline gap-1.5"><Icon name="circle-half" class="text-warning" />{{ limits }}</li>
                <li v-for="fact in fit.facts" :key="fact.label" class="flex items-baseline gap-1.5">
                    <Icon :name="FACT_MARKS[fact.state].icon" :class="FACT_MARKS[fact.state].ink" />{{ fact.label }}
                </li>
            </ul>

            <div v-if="going && job !== undefined" class="flex flex-col gap-1.5 pt-1" role="status">
                <span class="text-xs tabular-nums text-muted">{{ jobWords(job) }}</span>
                <Meter v-if="share !== undefined" :value="share" :label="jobWords(job)" />
                <ProgressBar v-else mode="indeterminate" :show-value="false" class="h-1" :aria-label="jobWords(job)" />
            </div>

            <!-- The installer asks something: in its window on the sandbox's desktop, or on the computer's own screen. -->
            <div v-else-if="waiting && job !== undefined" :class="ui.region({ tone: `warning` }, STRIP)">
                <span class="flex min-w-0 grow basis-64 items-baseline gap-x-3">
                    <Icon name="question-circle" class="shrink-0 text-warning" />
                    <span class="min-w-0">{{ asks }}</span>
                </span>
                <span class="ml-auto flex flex-wrap items-baseline gap-1.5">
                    <StartAgentButton tier="quiet" :label="t(`run.apps.letAgentAnswer`)" @run="(run) => presses.answerByAgent(job!, row.place, run)" />
                    <Button tier="accent" size="small" :label="t(`run.apps.answerIt`)" @click="presses.answer(job)" />
                </span>
            </div>

            <div v-else-if="failed && job !== undefined" :class="ui.region({ tone: `danger` }, STRIP)">
                <span class="flex min-w-0 grow basis-64 items-baseline gap-x-3">
                    <Icon name="exclamation-circle" class="shrink-0 text-danger" />
                    <span class="min-w-0 break-words">{{ jobWords(job) }}</span>
                </span>
                <StartAgentButton
                    :key="fixJobOf(job.fixable ? job.source : undefined)"
                    :job="fixJobOf(job.fixable ? job.source : undefined)"
                    tier="accent"
                    class="ml-auto"
                    :label="t(`run.apps.askAgentFix`)"
                    :loading="presses.pending(pressKey.fix(`${job.source}/${job.id}`))"
                    @run="(run, asked) => presses.fixJob(job!, row.place, run, asked)"
                />
            </div>

            <div v-else-if="installed?.problem !== undefined" :class="ui.region({ tone: `danger` }, STRIP)">
                <span class="flex min-w-0 grow basis-64 items-baseline gap-x-3">
                    <Icon name="exclamation-circle" class="shrink-0 text-danger" />
                    <span class="min-w-0 break-words">{{ installed.problem }}</span>
                </span>
                <StartAgentButton
                    :key="fixJobOf(installed.source)"
                    :job="fixJobOf(installed.source)"
                    tier="accent"
                    class="ml-auto"
                    :label="t(`run.apps.askAgentFix`)"
                    :loading="presses.pending(pressKey.fix(installed.key))"
                    @run="(_, asked) => presses.fixApp(installed!, asked)"
                />
            </div>

            <!-- One press lifts what blocks this way here; once pressed, what it waits on, and where that is answered. -->
            <div v-else-if="blocked && fit?.lift !== undefined && block === undefined" :class="ui.region({ tone: `warning` }, STRIP)">
                <span class="flex min-w-0 grow basis-64 items-baseline gap-x-3">
                    <Icon name="circle-half" class="shrink-0 text-warning" />
                    <span class="min-w-0">
                        <template v-if="lifted === undefined">
                            {{ fit.note ?? t(`run.apps.cantRunHere`) }}
                            <span v-if="fit.lift.kind === `environment`" class="text-muted">{{ t(`run.apps.liftAdds`, { adds: fit.lift.adds }) }}</span>
                        </template>
                        <template v-else>{{ t(`run.apps.liftWaits`) }}</template>
                    </span>
                </span>
                <Button
                    v-if="lifted === undefined"
                    tier="accent"
                    size="small"
                    class="ml-auto"
                    :label="liftLabel(fit.lift, fit)"
                    :loading="presses.pending(pressKey.lift(fit))"
                    @click="presses.lift(fit)"
                />
                <button v-else-if="liftNeed !== undefined" type="button" :class="ui.textButton({}, `ml-auto`)" @click="showById(liftNeed.conversationId)">{{ t(`run.apps.liftReview`) }}</button>
                <RouterLink v-else-if="liftTarget !== undefined" :to="liftTarget" :class="ui.textButton({}, `ml-auto`)">{{ t(`run.apps.liftReview`) }}</RouterLink>
            </div>
        </template>
    </Row>

    <ConfirmDialog
        :open="removing"
        :header="t(`run.apps.removeAsk`, { name: listing.name, place: row.place.label })"
        :confirm-label="t(`ui.action.remove`)"
        confirm-icon="trash"
        destructive
        @confirm="remove"
        @cancel="removing = false"
    />
</template>
