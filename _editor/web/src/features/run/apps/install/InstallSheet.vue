<!-- INSTALLING FROM A FILE, as pressing it on one's own computer goes (2026-12-31): what the app is and which site it came from,
     the ways to have it with the best one picked, and Install. Then how far it is, where its installer waits for the reader, and
     the end: the app to open, and its installer to delete. Where nothing here takes the file, why, and an agent. -->
<script setup lang="ts">
import type { AppsState } from "@intentic/sandbox-contract/schemas/native-apps";
import { SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { isPcFile } from "@intentic/sandbox-contract/schemas/sends";
import { FIX_JOB } from "@intentic/sandbox-contract/state/fixes/job-on-ladder";
import { errorMessage } from "@intentic/base/errors";
import { type AgentRunChoice, Await, Button, ChoiceRows, Icon, Meter, Modal, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import ProgressBar from "primevue/progressbar";
import { computed, onBeforeUnmount, ref } from "vue";
import { useRouter } from "vue-router";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { rpcKey } from "../../../../lib/queryKeys";
import { here, page } from "../../../../lib/routes/links";
import { startAgent } from "../../../../models/fleet/agentActions";
import type { RunPress } from "../../../../models/fleet/presses/runPress";
import { closeInstall, type InstallAsk } from "../../../../models/install/installAsk";
import { isScript } from "../../../../models/install/installers";
import { RUN_VIEW_ID } from "../../../../workbench/views/registry";
import StartAgentButton from "../../../../parts/fleet/StartAgentButton.vue";
import AppMark from "../AppMark.vue";
import { jobWords } from "../appWords";
import { jobShare } from "../nativeApps";
import { type AppPresses, pressKey } from "../useNativeApps";
import { canDeleteInstaller, useInstallerDelete } from "./installerFile";
import { endOf, forgetInstall, installingAt, startInstall } from "./installing";
import { installWays, wayKey } from "./installWays";
import { fileLine, fromLine, makerLine, onlyWords, wayWords, whyNot } from "./installWords";

const { ask, state, presses } = defineProps<{ ask: InstallAsk; state: AppsState | undefined; presses: AppPresses }>();

const t = useT();
const router = useRouter();

const open = computed({ get: () => true, set: (on) => void (on || closeInstall()) });

const { query, loaded } = useSandboxQuery({
    queryKey: rpcKey(`nativeApps.file`, { path: ask.path }),
    queryFn: () => sandboxRpc.nativeApps.file({ path: ask.path }),
    // What it needs here changes with the sandbox, and the file with the next download of it.
    staleTime: 0,
});
const file = computed(() => query.data.value);

/* ---- The ways, until one is taken -------------------------------------------------------------------------------- */

// The reader's own system, whatever they had commands shown for.
const onWindows = /windows/iu.test(navigator.userAgent);
const ways = computed(() => (state === undefined || file.value === undefined ? [] : installWays(state, file.value, onWindows)));
const picked = ref<string>();
const way = computed(() => ways.value.find((one) => wayKey(one) === picked.value) ?? ways.value[0]);
const pick = computed({ get: () => (way.value === undefined ? undefined : wayKey(way.value)), set: (key) => (picked.value = key) });
const rows = computed(() => (file.value === undefined ? [] : ways.value.map((one) => ({ value: wayKey(one), ...wayWords(one, file.value!) }))));
const only = computed(() => (file.value !== undefined && way.value !== undefined && ways.value.length === 1 ? onlyWords(way.value, file.value) : undefined));
// The file is not among them, and why.
const lacksFile = computed(() => file.value !== undefined && !ways.value.some(({ kind }) => kind === `here` || kind === `computer`));

const take = (): void => {
    if (way.value?.kind === `have`) {
        presses.open(way.value.app);
        closeInstall();
    } else if (way.value !== undefined) {
        void startInstall(ask, app.value, way.value);
    }
};

/* ---- One under way, and its end ---------------------------------------------------------------------------------- */

const one = computed(() => installingAt(ask.path));
const job = computed(() => one.value?.job);
const end = computed(() => one.value && endOf(one.value));
const isWaiting = computed(() => job.value?.phase === `waiting`);
const isComputer = computed(() => job.value !== undefined && job.value.place !== SANDBOX_PLACE);
const place = computed(() => state?.places.find((info) => info.place === job.value?.place));
const share = computed(() => (job.value === undefined ? undefined : jobShare(job.value)));
const words = computed(() => (job.value === undefined ? t(`run.apps.phaseQueued`) : jobWords(job.value)));
const failure = computed(() => one.value?.refused ?? job.value?.error ?? t(`run.apps.phaseFailed`));
// Its wizard, or a computer's screen with it: nothing to show before the installer has a window.
const canShow = computed(() => isWaiting.value && (isComputer.value || job.value?.window !== undefined));

const app = computed(() => one.value?.app ?? file.value?.name ?? ask.name);
const title = computed(() => {
    if (end.value === `done`) {
        return t(`run.install.done`, { name: app.value });
    }
    return end.value === `failed` ? t(`run.apps.couldntInstall`, { name: app.value }) : t(`run.install.title`, { name: app.value });
});

const stop = (): void => {
    if (job.value !== undefined) {
        presses.cancel(job.value);
    }
};
const show = (): void => {
    if (job.value !== undefined) {
        presses.answer(job.value);
        closeInstall();
    }
};
const openIt = (): void => {
    const landed = one.value?.landed;
    if (landed === undefined) {
        void router.push(here(page.extension(RUN_VIEW_ID)));
    } else {
        presses.open(landed);
    }
    closeInstall();
};

const deleteInstaller = useInstallerDelete();
const deleting = ref<"asked" | "gone">();
const problem = ref<string>();
const removeFile = async (): Promise<void> => {
    deleting.value = `asked`;
    problem.value = undefined;
    try {
        await deleteInstaller(ask.path);
        deleting.value = `gone`;
    } catch (error) {
        deleting.value = undefined;
        problem.value = errorMessage(error);
    }
};

const fixJob = computed(() => (job.value?.fixable === true ? state?.sources.find(({ source }) => source === job.value?.source)?.fixJob : undefined) ?? FIX_JOB);
const fix = (run: AgentRunChoice | undefined, asked: RunPress): void => {
    if (job.value !== undefined && place.value !== undefined) {
        presses.fixJob(job.value, place.value, run, asked);
    } else {
        byAgent(run);
    }
    closeInstall();
};
const byAgent = (run: AgentRunChoice | undefined): void => {
    void startAgent(t(`run.install.agentPrompt`, { path: ask.path, name: app.value }), undefined, run);
    closeInstall();
};
const read = (): void => {
    closeInstall();
    void router.push(here(page.workspace(ask.path)));
};
const canRead = computed(() => isScript(ask.name) && !isPcFile(ask.path));

// Read here, so nobody needs telling again.
onBeforeUnmount(() => {
    if (end.value !== undefined) {
        forgetInstall(ask.path);
    }
});
</script>

<template>
    <Modal v-model:open="open" size="sm" :header="title">
        <div class="flex flex-col gap-5" data-install>
            <Await :of="loaded">
                <div v-if="file" class="flex min-w-0 items-center gap-4">
                    <AppMark :mark="file.mark" :name="file.name" :size="48" :idle="lacksFile && ways.length === 0" />
                    <div class="flex min-w-0 flex-col gap-0.5">
                        <span v-if="fromLine(file)" class="truncate text-sm text-content" data-from>{{ fromLine(file) }}</span>
                        <span class="truncate text-xs text-muted" v-tooltip.overflow="fileLine(file)">{{ fileLine(file) }}</span>
                        <span v-if="makerLine(file)" class="truncate text-xs text-muted" v-tooltip.overflow="makerLine(file)">{{ makerLine(file) }}</span>
                    </div>
                </div>
            </Await>

            <p v-if="end === `failed`" :class="ui.region({ tone: `danger` }, `flex items-baseline gap-3`)" role="alert">
                <Icon name="exclamation-circle" class="shrink-0 text-danger" />
                <span class="min-w-0 break-words">{{ failure }}</span>
            </p>
            <template v-else-if="end === `done`">
                <p v-if="deleting === `gone`" class="flex items-baseline gap-2 text-xs text-muted" role="status"><Icon name="check" class="text-success" />{{ t(`run.install.deleted`) }}</p>
                <p v-if="problem" class="text-xs text-danger" role="alert">{{ problem }}</p>
            </template>
            <p v-else-if="isWaiting" class="text-sm text-content" role="status">
                {{ isComputer ? t(`run.install.openOn`, { place: place?.label ?? `` }) : (job?.detail ?? t(`run.apps.phaseWaiting`)) }}
            </p>
            <div v-else-if="one" class="flex flex-col gap-1.5" role="status">
                <span class="text-xs tabular-nums text-muted">{{ words }}</span>
                <Meter v-if="share !== undefined" :value="share" :label="words" />
                <ProgressBar v-else mode="indeterminate" :show-value="false" class="h-1" :aria-label="words" />
            </div>
            <template v-else-if="file && state">
                <p v-if="lacksFile" class="text-sm text-muted">{{ whyNot(file) }}</p>
                <div v-if="only" class="flex flex-col gap-0.5" data-only-way>
                    <span class="text-sm text-content">{{ only.title }}</span>
                    <span v-if="only.note" class="text-xs text-muted">{{ only.note }}</span>
                </div>
                <ChoiceRows v-else-if="rows.length > 1" v-model="pick" :options="rows" :label="t(`run.install.how`)" across="never" />
            </template>
        </div>

        <template #footer>
            <template v-if="end === `failed`">
                <Button tier="boring" :label="t(`ui.action.tryAgain`)" @click="forgetInstall(ask.path)" />
                <StartAgentButton :key="fixJob" :job="fixJob" tier="accent" size="" :label="t(`run.apps.askAgentFix`)" @run="fix" />
            </template>
            <template v-else-if="end === `done`">
                <Button
                    v-if="canDeleteInstaller(ask.path) && deleting !== `gone`"
                    tier="quiet"
                    :label="t(`run.install.deleteInstaller`)"
                    :loading="deleting === `asked`"
                    @click="removeFile"
                />
                <Button tier="accent" :label="one?.landed === undefined ? t(`run.install.showApps`) : t(`ui.action.open`)" @click="openIt" />
            </template>
            <template v-else-if="one">
                <Button v-if="job" tier="quiet" :label="t(`ui.action.stop`)" :loading="presses.pending(pressKey.cancel(job))" @click="stop" />
                <Button v-if="canShow" tier="accent" :label="t(`run.install.showInstaller`)" @click="show" />
                <Button v-else tier="boring" :label="t(`run.install.hide`)" @click="closeInstall" />
            </template>
            <template v-else>
                <Button v-if="canRead" tier="quiet" :label="t(`run.install.read`)" @click="read" />
                <Button v-else tier="quiet" :label="t(`ui.action.cancel`)" @click="closeInstall" />
                <StartAgentButton v-if="file && state && ways.length === 0" tier="accent" size="" :label="t(`run.install.askAgent`)" @run="byAgent" />
                <Button v-else tier="accent" :disabled="way === undefined" :label="way?.kind === `have` ? t(`ui.action.open`) : t(`run.apps.install`)" @click="take" />
            </template>
        </template>
    </Modal>
</template>
