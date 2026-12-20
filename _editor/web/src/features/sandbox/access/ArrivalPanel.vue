<script setup lang="ts">
import type { ArrivalHost, ArrivalPlan, ArrivalReport, AssistantSource } from "@intentic/sandbox-contract/state/arrival";
import { Button, Code, NoticeStack, Row, RowNote, StatusBadge, ui, vAction } from "@intentic/ui";
import type { NoticeModel } from "@intentic/ui/async";
import Checkbox from "primevue/checkbox";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, onMounted, ref, watch } from "vue";
import { sandboxRaw } from "../../../client/sandbox/sandboxRaw";
import { sandboxRawUploadAnswer } from "../../../client/sandbox/sandboxRawUpload";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useOperation } from "../../../workbench/operations/operations";
import type { OperationReport } from "../../../workbench/operations/operationRun";
import { helpTopics, SOURCE_GUIDES } from "../overview/assistantGuide";
import { useT } from "@intentic/ui/i18n";
import ProgressMeter from "../../../components/progress/ProgressMeter.vue";

// Body of <ImportCard>: one picker, one checklist, one report for all four arrival sources. The daemon detects
// the source from the file itself, so the picker never asks; every source becomes a plan first, and only Apply writes.
// Credentials are a separate consent, the same lock-in-a-box as <ExportBundleDialog>'s.

// Held for the one write the daemon cannot make itself (adoptPresentation below), and for the id to make it against.
const t = useT();

const sandbox = useSandbox();
const hosts = ref<ArrivalHost[]>([]);
const picked = ref<AssistantSource | undefined>(undefined);

// THE PLAN AND THE REPORT ARE THE ARRIVAL'S, NOT THIS PANEL'S. Reading a bundle uploads it whole and can take minutes,
// and bringing it in longer; the daemon holds the plan by token but offers no way to read it back, so the checklist
// lives in the operations ledger and stays until it is applied or discarded. The report stays until it is put away,
// since what failed and what still needs doing is not said anywhere else. Leaving mid-read or mid-apply and coming
// back finds either still going, with its button held.
interface Arrived {
    readonly report: ArrivalReport;
    /** What became of the bundle's name and logo, in a line; undefined when it carried neither. */
    readonly adopted: string | undefined;
}
// Its progress is how much of a picked file has gone up, 0 to 1; a device's scan sends nothing and counts nothing.
const planOp = useOperation<ArrivalPlan, NoticeModel, number>(`access/arrival/plan`);
const applyOp = useOperation<Arrived>(`access/arrival/apply`);
// Discarding is its own run, so a refused discard leaves the plan it was asked to drop on screen.
const discardOp = useOperation(`access/arrival/discard`);
const plan = planOp.value;
const planning = computed(() => planOp.busy.value || discardOp.busy.value);
const applying = applyOp.busy;
const report = computed(() => applyOp.value.value?.report);
const adopted = computed(() => applyOp.value.value?.adopted);
const planError = computed(() => planOp.failure.value ?? discardOp.failure.value);
const applyError = applyOp.failure;
// How long the read and the bringing-in have run: both can take minutes, and a held button alone said nothing of it.
// The read's bar is the upload's own count where a file is going up, else the clock's estimate.
const planWait = computed(() => {
    const meter = planOp.meter.value;
    const sent = planOp.progress.value;
    return meter === undefined || sent === undefined ? meter : { ...meter, measured: sent };
});
const applyWait = applyOp.meter;

// Which rows to bring and whether secrets ride along are the reader's answers, so they stay here; a plan found again on
// coming back starts from the adapter's own recommendation, as it did when it was first read.
const ticked = ref<Record<string, boolean>>({});
const withSecrets = ref(false);
watch(
    () => plan.value?.token,
    () => {
        const parsed = plan.value;
        // Starts ticked at the adapter's own recommendation; a row advising against itself says so.
        ticked.value =
            parsed === undefined ? {} : Object.fromEntries(parsed.items.filter((item) => item.applicable).map((item) => [item.id, item.recommended]));
        withSecrets.value = false;
    },
    { immediate: true },
);

// Probed on mount and on demand, never polled: enrolling happens elsewhere, but waking a sleeping laptop happens right
// here, so an offline row carries its own recheck instead of a page reload.
const probing = ref(false);
const probe = async (): Promise<void> => {
    if (probing.value) {
        return;
    }
    probing.value = true;
    try {
        hosts.value = (await sandboxRaw(`GET /arrivals/hosts`).catch(() => ({ hosts: [] }))).hosts;
    } finally {
        probing.value = false;
    }
};
const recheck = (): Promise<void> => probe();
onMounted(probe);

const ready = computed(() => hosts.value.filter((host) => host.found !== undefined));
const guide = computed(() => (picked.value === undefined ? undefined : SOURCE_GUIDES[picked.value]));
const help = computed(() => (guide.value === undefined ? [] : helpTopics(guide.value)));

// The badge over the checklist: what the daemon decided it was reading, in the reader's own word for it.
// Built when read, so the label follows a language switch.
const sourceLabel = (source: ArrivalPlan["source"]): string =>
    ({
        definition: `sandbox.toml`,
        bundle: t(`sandbox.arrivalPanel.environmentBundle`),
        hermes: `hermes`,
        openclaw: `openclaw`,
    })[source];

// A new plan starts a new arrival, so the last one's report is put away with it. Kept until applied or discarded.
const readPlan = async (failed: string, read: (run: OperationReport<number>) => Promise<ArrivalPlan>): Promise<void> => {
    applyOp.dismiss();
    discardOp.dismiss();
    await planOp.run({
        what: t(`sandbox.arrivalPanel.readingWhatWouldLand`),
        failed,
        keep: true,
        task: read,
    });
};

// The zero-packing path: the daemon walks the machine's own folder over the socket it already holds.
const readFromHost = (host: ArrivalHost): Promise<void> =>
    readPlan(t(`sandbox.arrivalPanel.couldntReadSetupFromDevice`), () => sandboxRaw(`POST /arrivals/scan`, { input: { host: host.id } }));

const chooseFile = ref<HTMLInputElement>();
const readFile = async (event: Event): Promise<void> => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ``;
    if (file === undefined || planning.value) {
        return;
    }
    // Sent as one body straight from the file, so a huge bundle never passes through this tab's memory, over the upload
    // client's own transport, which counts what has gone up. Never counted back down: a retry after a refused session
    // sends it again from the start.
    await readPlan(t(`sandbox.arrivalPanel.couldntReadFile`), (run) =>
        sandboxRawUploadAnswer(`POST /arrivals/plan`, file, {
            signal: run.signal,
            onProgress: (loaded) => run.progress((before) => Math.max(before ?? 0, file.size === 0 ? 1 : loaded / file.size)),
        }),
    );
};

const tickedCount = computed(() => Object.values(ticked.value).filter(Boolean).length);

// Unpacking somebody's whole sandbox into this one runs for as long as the bundle is big; the ledger marks the row it
// was started from until it is done.
const apply = async (): Promise<void> => {
    const held = plan.value;
    if (held === undefined || applying.value) {
        return;
    }
    const items = held.items.filter((item) => ticked.value[item.id] === true).map((item) => item.id);
    const includeSecrets = withSecrets.value;
    const outcome = await applyOp.run({
        what: t(`sandbox.arrivalPanel.bringingSandboxIn`),
        failed: t(`sandbox.arrivalPanel.couldntBringIn`),
        keep: true,
        task: async () => {
            const arrived = await sandboxRaw(`POST /arrivals/apply`, { input: { token: held.token, items, includeSecrets } });
            // The plan is spent: its token was the daemon's, and the arrival it described has happened.
            planOp.dismiss();
            return { report: arrived, adopted: await adoptPresentation(arrived.presentation) };
        },
    });
    if (outcome?.state === `done`) {
        picked.value = undefined;
    }
};

// The one part of an arrival the daemon cannot finish. A sandbox's name and switcher logo are platform rows, so the
// bundle carries them and this — the side holding the owner's session — writes them. Without it a migrated sandbox
// keeps the auto-name it was minted with and draws the monogram of that name, which is how a move announced itself
// as "W" instead of the workspace it actually was.
//
// Never fails the arrival: every byte is already on disk by the time this runs, and a rename that did not take is
// worth a line of prose, not an error over a successful import. Answers that line.
const adoptPresentation = async (presentation: ArrivalReport["presentation"]): Promise<string | undefined> => {
    const id = sandbox.active.value?.id;
    if (presentation === undefined || id === undefined) {
        return undefined;
    }
    try {
        await sandbox.update(id, {
            ...(presentation.name === undefined ? {} : { name: presentation.name }),
            ...(presentation.image === undefined ? {} : { image: presentation.image }),
        });
        return presentation.name === undefined
            ? t(`sandbox.arrivalPanel.tookLogoFromBundle`)
            : presentation.image === undefined
              ? t(`sandbox.arrivalPanel.nowCalledFromBundle`, { name: presentation.name })
              : t(`sandbox.arrivalPanel.nowCalledWithLogoFromBundle`, { name: presentation.name });
    } catch {
        return t(`sandbox.arrivalPanel.keptOwnNameAndLogo`);
    }
};

// Quick and quiet: its end is the checklist going away, right where the reader pressed.
const cancel = async (): Promise<void> => {
    const outcome = await discardOp.run({
        what: t(`sandbox.arrivalPanel.discardingPlan`),
        failed: t(`sandbox.arrivalPanel.couldntDiscardPlan`),
        quiet: true,
        task: async () => {
            await sandboxRaw(`DELETE /arrivals`);
            planOp.dismiss();
            applyOp.dismiss();
        },
    });
    if (outcome?.state === `done`) {
        picked.value = undefined;
    }
};
</script>

<template>
    <!-- Rows of <ImportCard>'s group, not a group of their own: a group laid in a block of another group's card drew its
         hairlines inset by the block's padding and stacked that padding over the rows' own (2026-12-16). Each list is the
         card's rows; what is not a row (the picker, a list's label, the buttons) is a <RowNote> between them. -->
    <template v-if="plan === undefined">
        <!-- Connected devices go first, since a connected machine needs no archive or file dialog. -->
        <Row
            v-for="host in hosts"
            :key="host.id"
            :icon="host.found === undefined ? `desktop` : `check`"
            :tone="host.found === undefined ? `default` : `success`"
        >
            <template #title
                ><span class="text-xs">{{
                    host.found === undefined
                        ? host.id
                        : t(`sandbox.arrivalPanel.foundSetupOn`, { kind: host.found === `hermes` ? `Hermes` : `OpenClaw`, host: host.id })
                }}</span></template
            >
            <template v-if="host.found === undefined" #description>{{ host.detail }}</template>
            <template #control>
                <Button
                    tier="boring"
                    v-if="host.found !== undefined"
                    :label="t(`sandbox.arrivalPanel.bringItIn`)"
                    size="small"
                    :loading="planning"
                    @click="readFromHost(host)"
                />
                <button
                    v-else
                    type="button"
                    :class="ui.iconButton()"
                    :aria-label="t(`sandbox.arrivalPanel.checkDeviceAgain`)"
                    v-tooltip.top="t(`ui.action.checkAgain`)"
                    v-action="recheck"
                >
                    <Icon name="refresh" :spin="probing" class="text-sm" />
                </button>
            </template>
        </Row>

        <RowNote variant="block">
            <div class="flex flex-col gap-4">
                <!-- One picker, no format question: the daemon tells the formats apart. -->
                <div class="flex flex-wrap items-center gap-2">
                    <Button
                        :tier="ready.length > 0 ? `boring` : `accent`"
                        :label="ready.length > 0 ? t(`sandbox.arrivalPanel.chooseFile`) : t(`sandbox.arrivalPanel.chooseFile2`)"
                        size="small"
                        :loading="planning"
                        @click="chooseFile?.click()"
                    >
                        <template #icon><Icon name="upload" /></template>
                    </Button>
                    <input
                        ref="chooseFile"
                        type="file"
                        accept=".toml,.gz,.tgz,text/plain,application/toml,application/gzip"
                        class="hidden"
                        @change="readFile"
                    />
                    <template v-if="picked === undefined">
                        <p class="text-2xs text-subtle">{{ t(`sandbox.arrivalPanel.pack`) }}</p>
                        <Button :label="t(`sandbox.arrivalPanel.hermes`)" size="small" tier="quiet" @click="picked = `hermes`" />
                        <Button :label="t(`sandbox.arrivalPanel.openclaw`)" size="small" tier="quiet" @click="picked = `openclaw`" />
                    </template>
                </div>
                <ProgressMeter v-if="planWait" :progress="planWait" :what="t(`sandbox.arrivalPanel.readingNote`)" :details="planOp.lines.value" />

                <!-- One command only: the reader already named which assistant is theirs. -->
                <div v-if="guide" class="flex flex-col gap-3">
                    <div class="flex items-center justify-between gap-2">
                        <p class="text-xs text-content">{{ t(`sandbox.arrivalPanel.runOn`, { label: guide.label }) }}</p>
                        <button
                            type="button"
                            :class="ui.iconButton()"
                            :aria-label="t(`sandbox.arrivalPanel.chooseDifferentAssistant`)"
                            @click="picked = undefined"
                        >
                            <Icon name="times" class="text-sm" />
                        </button>
                    </div>
                    <Code :code="guide.command" lang="bash" :wrap="true" :copyable="true" />

                    <!-- Folded shut by default, so a reader whose command just works never reads past it. -->
                    <div class="flex flex-col gap-1">
                        <details v-for="topic in help" :key="topic.title" class="text-2xs">
                            <summary class="cursor-pointer text-subtle">{{ topic.title }}</summary>
                            <div class="mt-1 flex flex-col gap-1 pb-1">
                                <p class="text-subtle">{{ topic.body }}</p>
                                <Code v-if="topic.command" :code="topic.command" lang="bash" :wrap="true" :copyable="true" />
                            </div>
                        </details>
                        <details v-if="guide.fallbackCommand" class="text-2xs">
                            <summary class="cursor-pointer text-subtle">{{ t(`sandbox.arrivalPanel.commandIsntAvailable`) }}</summary>
                            <div class="mt-1 flex flex-col gap-1 pb-1">
                                <p class="text-subtle">{{ guide.fallbackNote }}</p>
                                <Code :code="guide.fallbackCommand" lang="bash" :wrap="true" :copyable="true" />
                            </div>
                        </details>
                    </div>
                </div>
            </div>
        </RowNote>
    </template>

    <!-- Same checklist regardless of source; nothing below writes until Apply. -->
    <template v-else>
        <RowNote>
            <span class="flex items-center gap-2">
                <!-- The source by its name, kept as written: a sandbox's name, a file, a product spelt in lower case. -->
                <StatusBadge variant="neutral" :label="plan.name ?? sourceLabel(plan.source)" :verbatim="plan.name !== undefined || plan.source !== `bundle`" />
                {{ t(`sandbox.arrivalPanel.whatWouldLand`) }}
            </span>
        </RowNote>
        <Row
            v-for="item in plan.items"
            :key="item.id"
            :as="item.applicable ? `label` : `div`"
            :class="item.applicable ? `cursor-pointer` : `opacity-60`"
        >
            <template #title
                ><span class="text-xs">{{ item.label }}</span></template
            >
            <template #description>{{ item.applicable ? item.detail : item.reason }}</template>
            <template #meta>
                <StatusBadge v-if="!item.applicable" variant="neutral" :label="t(`sandbox.arrivalPanel.alreadyHere`)" size="xs" />
                <StatusBadge v-else-if="item.secrets.length > 0" variant="warning" :label="t(`shared.secret`)" size="xs" />
                <StatusBadge v-else-if="!item.recommended" variant="info" :label="t(`sandbox.arrivalPanel.checkFirst`)" size="xs" />
            </template>
            <template #control>
                <Checkbox v-if="item.applicable" v-model="ticked[item.id]" binary />
            </template>
        </Row>

        <!-- Asked only when the plan actually carries secret values, not just names. -->
        <Row
            v-if="plan.carriesSecrets"
            as="label"
            :icon="withSecrets ? `unlock` : `lock`"
            :tone="withSecrets ? `warning` : `default`"
            :title="t(`sandbox.arrivalPanel.takeSecretValuesToo`)"
            class="cursor-pointer"
        >
            <template #control>
                <ToggleSwitch v-model="withSecrets" />
            </template>
        </Row>

        <template v-if="plan.needsAction.length > 0">
            <RowNote icon="exclamation" tone="warning">{{ t(`sandbox.arrivalPanel.wontHappenByItself`) }}</RowNote>
            <Row v-for="action in plan.needsAction" :key="action.subject" :title="action.subject" :description="action.detail" />
        </template>

        <RowNote variant="block">
            <div class="flex flex-col gap-4">
                <details v-if="plan.refused.length > 0" class="text-2xs text-subtle">
                    <summary class="cursor-pointer">
                        {{ t(`sandbox.arrivalPanel.staysBehind`, { count: plan.refused.length }, plan.refused.length) }}
                    </summary>
                    <ul class="mt-1 flex list-disc flex-col gap-0.5 pl-4">
                        <li v-for="line in plan.refused" :key="line">{{ line }}</li>
                    </ul>
                </details>

                <div class="flex flex-wrap items-center gap-2">
                    <Button
                        tier="accent"
                        :label="t(`sandbox.arrivalPanel.bringIn`, { count: tickedCount }, tickedCount)"
                        size="small"
                        :loading="applying"
                        :disabled="tickedCount === 0"
                        @click="apply"
                    />
                    <Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" @click="cancel" />
                </div>
                <ProgressMeter v-if="applyWait" :progress="applyWait" :what="t(`sandbox.arrivalPanel.applyingNote`)" :details="applyOp.lines.value" />
            </div>
        </RowNote>
    </template>

    <!-- One shared report for all four sources. -->
    <template v-if="report">
        <RowNote variant="block">
            <div class="flex flex-col gap-2">
                <div class="flex items-center gap-2">
                    <StatusBadge variant="success" :label="t(`sandbox.arrivalPanel.arrived`)" size="xs" />
                    <p class="text-2xs text-subtle">
                        {{ t(`sandbox.arrivalPanel.itemsApplied`, { count: report.applied.length }, report.applied.length) }}
                    </p>
                    <!-- Kept until put away: what did not land and what is left to do is said nowhere else. -->
                    <button type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `ml-auto`)" @click="applyOp.dismiss()">
                        {{ t(`ui.action.dismiss`) }}
                    </button>
                </div>
                <!-- Taking the source's name and logo renames what the owner is looking at, so it is said, never silent. -->
                <p v-if="adopted" class="text-2xs text-subtle">{{ adopted }}</p>
                <p v-if="report.refused.length > 0" class="text-2xs text-warning">
                    {{ t(`sandbox.arrivalPanel.refused`, { count: report.refused.length }) }}
                </p>
            </div>
        </RowNote>
        <template v-if="report.failed.length > 0">
            <RowNote icon="times" tone="danger">{{ t(`sandbox.arrivalPanel.didntLand`) }}</RowNote>
            <Row v-for="failure in report.failed" :key="failure.id" :title="failure.label" :description="failure.error" />
        </template>
        <template v-if="report.needsAction.length > 0">
            <RowNote icon="exclamation" tone="warning">{{ t(`sandbox.arrivalPanel.finishArrival`) }}</RowNote>
            <Row v-for="action in report.needsAction" :key="action.subject" :title="action.subject" :description="action.detail" />
        </template>
    </template>

    <RowNote v-if="planError !== undefined || applyError !== undefined" variant="block"><NoticeStack :of="[planError, applyError]" /></RowNote>
</template>
