<!-- ONE SIDE OF A COMPUTER, OPEN BESIDE ITS PICTURE (map/panel.ts has the anatomy, the one a sandbox's panel has too):
     its OS mark and name, where it stands and which agent it runs, the agent's verbs; what it wants from the reader as
     strips of one sentence and the press that closes each; its facts (shell, home, the id its tools are named after);
     then remote access to it. Everything this side would say while its agent is being restarted or updated is that
     run's own side effect, so it all stands down until the run ends, and the run says itself once, in the head. -->
<script setup lang="ts">
import { agentLines, BrandMark, Button, CopyButton, DeviceAgentNotes, DeviceRunLog, Icon, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import AgentRunStrip from "./health/AgentRunStrip.vue";
import { useLineWithElapsed } from "../../../components/progress/useProgress";
import { agentRunLive, agentRunWorking } from "../../../models/sandbox/devices/agentRun";
import DeviceConcern from "./health/DeviceConcern.vue";
import { cardRoute } from "../../../models/sandbox/devices/deviceLinks";
import type { DeviceAgentPanel } from "./deviceAgent";
import type { DeviceConcern as Concern } from "../../../models/sandbox/devices/deviceAttention";
import { REACH_CHECK } from "@intentic/sandbox-contract/schemas/host-reach";
import { type DeviceRow, deviceState, deviceTone } from "../../../models/sandbox/devices/deviceRows";
import { deviceDoors, lastSeenNote, osMark, osTitle, syncNote, syncStopped } from "../../../models/sandbox/devices/deviceFacts";
import { environmentAddressed, environmentIdentity, environmentTitle } from "./machineEnvironments";
import { BAND, DOT, FACT_LABEL, FACT_ROW, FACT_VALUE, PANEL, STATUS_DOT, strip, WORD } from "./map/panel";
import RemoteSideRow from "./remote/RemoteSideRow.vue";
import type { DeviceOps } from "./runners/deviceOps";

const { environment, panel, concerns, readAt, ops, titled, machineKey } = defineProps<{
    environment: DeviceRow;
    /** Undefined on an environment with no version from either door and no command door. */
    panel: DeviceAgentPanel | undefined;
    concerns: readonly Concern[];
    /** When this reading landed; the environment is judged as of then, not as of now (see deviceFacts.ts). */
    readAt: number;
    /** The page's own ops, so an answer lands under the side it was pressed on. */
    ops: DeviceOps;
    /** The computer's name, which the page's title already says. */
    titled: string;
    /** The computer's key, which remote access's routes are built on. */
    machineKey: string;
}>();

const emit = defineEmits<{ connect: [] }>();

const t = useT();
// On a phone the screen is headed by this side's name, and its screen and terminal are presses on the computer's own: what
// is left is how it stands, its agent, and what it wants. Its shell, home and id are for typing at a desk.
const { mobile } = useDevice();

const device = computed(() => environment.device);
const title = computed(() => environmentTitle(environment));
// The OS this environment runs, as its own mark: a Windows side and an Arch side of one PC used to share a monitor.
const os = computed(() => osMark(device.value));
const state = computed(() => ({ word: deviceState(device.value, readAt), variant: deviceTone(device.value, readAt) }));
const asleep = computed(() => state.value.variant === `neutral`);
const seen = computed(() => lastSeenNote(device.value));

// THE FACTS, each as the side stated it: the OS in full where it says more than the title (a build number, not a vendor),
// the shell to type in, home, and the desktop-sync half it holds; then the id its tools are named after, where that is
// not the computer's own name.
interface Fact {
    readonly key: string;
    readonly label: string;
    readonly value: string;
    readonly mono: boolean;
    readonly copy: boolean;
}
const facts = computed((): Fact[] => {
    const full = osTitle(device.value);
    const shell = device.value.facts?.shell;
    const home = device.value.facts?.home;
    // How this sandbox reaches it, only where desktop sync is one of the ways: which half of it this device holds
    // (files and ports, or ports only) is the fact. Commands alone is every agent's door, and a line saying so is noise.
    const doors =
        device.value.sync === undefined
            ? ``
            : deviceDoors(device.value)
                  .map((door) => door.name)
                  .join(`, `);
    const all: (Fact | undefined)[] = [
        full === undefined || full.replace(/^Microsoft /u, ``) === title.value ? undefined : { key: `os`, label: t(`sandbox.words.os`), value: full, mono: false, copy: false },
        shell === undefined || shell === `` ? undefined : { key: `shell`, label: t(`sandbox.words.shell`), value: shell, mono: true, copy: false },
        home === undefined || home === `` ? undefined : { key: `home`, label: t(`sandbox.words.home`), value: home, mono: true, copy: true },
        doors === `` ? undefined : { key: `access`, label: t(`sandbox.words.access`), value: doors, mono: false, copy: false },
    ];
    return all.filter((fact) => fact !== undefined);
});
const identity = computed(() => {
    const door = environmentIdentity(environment);
    return door === titled ? undefined : door;
});

// Only when it has stopped. A working enrollment used to say "syncing files and ports" on every visit; the folder
// and the mirrored ports on the picture are that same fact, in the machine's own numbers.
const stoppedSync = computed(() => (syncStopped(device.value, readAt) ? syncNote(device.value, readAt) : undefined));

const notes = computed(() => (panel === undefined ? [] : agentLines(panel)));

// The last press on this side's agent (agentRun.ts). WHILE IT RUNS it is said once, in the head: one spinner and how
// long it has gone ("Updating… · 12s"), in place of the state and the verbs. Once it has ended, a strip says how it went.
const run = computed(() => ops.agentRun(environment));
const live = computed(() => agentRunLive(run.value));
const working = useLineWithElapsed(
    () => (live.value && run.value !== undefined ? agentRunWorking(run.value.op) : undefined),
    () => (live.value ? run.value?.startedAt : undefined),
);
// The machine's own output, behind one quiet toggle in the head while it works.
const showing = ref(false);
watch(live, (now) => {
    if (!now) {
        showing.value = false;
    }
});
const output = computed(() => live.value && (run.value?.lines.length ?? 0) > 0);

const shownConcerns = computed(() => (live.value ? [] : concerns));
const shownNotes = computed(() => (live.value ? [] : notes.value));
const shownSync = computed(() => (live.value ? undefined : stoppedSync.value));
// Drawn IN PLACE of the concern that offered it when there is one, since that concern is now a question already
// answered: its count is the reading from before the press, and leaving its button live beside the run is what made a
// finished drop look unfinished.
const ended = computed(() => (live.value ? undefined : run.value));
const answers = (concern: Concern): boolean => ended.value !== undefined && concern.fix?.kind === `agent` && concern.fix.op === ended.value.op;
// A run whose concern is gone (the fresh reading no longer raises it) or that no concern offered (a standing button)
// still has to be drawn somewhere: after the concerns.
const hasReachRun = computed(() => ended.value?.op === `before-sign-in` && device.value.facts?.reach?.checks.some(({ id }) => id === REACH_CHECK.beforeSignIn));
const standalone = computed(() => ended.value !== undefined && !hasReachRun.value && !shownConcerns.value.some(answers));
const wants = computed(
    () => shownSync.value !== undefined || shownConcerns.value.length > 0 || shownNotes.value.length > 0 || ended.value !== undefined || showing.value,
);
const actions = computed(() => (working.value === undefined ? (panel?.actions ?? []) : []));
const running = computed(() => ops.agentOp(environment));
</script>

<template>
    <section :class="PANEL" :aria-label="title">
        <!-- THE HEAD: the OS's mark and name, where it stands and its agent's build, and the agent's verbs. -->
        <div class="flex min-w-0 flex-wrap gap-x-3 gap-y-2 px-4 pt-4 pb-3" :class="mobile ? `items-center` : `items-start`">
            <div class="flex min-w-0 flex-1 gap-3" :class="mobile ? `items-center` : `basis-48 items-start`">
                <BrandMark :size="40" :name="title" :icon="os.icon" :tint="os.tint" :idle="asleep" />
                <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                    <h3 v-if="!mobile" class="truncate text-base font-medium text-content">{{ title }}</h3>
                    <p class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
                        <span v-if="working" class="inline-flex items-center gap-1.5 text-content tabular-nums" role="status">
                            <Icon name="spinner" spin class="text-2xs text-info" aria-hidden="true" />{{ working }}
                        </span>
                        <span v-else :class="[STATUS_DOT, DOT[state.variant], WORD[state.variant]]"><span class="inline-block" :class="mobile ? `first-letter:uppercase` : ``">{{ state.word }}</span></span>
                        <span v-if="seen && !working" class="text-subtle">{{ seen }}</span>
                        <span v-if="panel?.version" class="text-subtle">{{ t(`sandbox.machineMap.agent`, { version: panel.version }) }}</span>
                    </p>
                </div>
            </div>
            <div v-if="actions.length > 0 || output" class="ml-auto flex shrink-0 items-center gap-1">
                <Button v-if="output" size="small" tier="quiet" :label="t(`sandbox.agentRun.output`)" :aria-expanded="showing" @click="showing = !showing">
                    <template #icon><Icon name="terminal" /></template>
                </Button>
                <Button
                    v-for="action in actions"
                    :key="action.op"
                    size="small"
                    tier="quiet"
                    :label="action.label"
                    :loading="running === action.op"
                    :disabled="ops.working.value || running !== undefined"
                    v-tooltip.top="action.hint"
                    @click="void ops.runAgent(environment, action.op)"
                />
            </div>
        </div>

        <!-- WHAT IT WANTS, each a strip of one sentence and the press that closes it. Absent on a healthy side. -->
        <div v-if="wants" class="flex min-w-0 flex-col gap-2 px-4 pb-3">
            <DeviceRunLog
                v-if="showing && run"
                :lines="run.lines"
                :running="live"
                :empty="t(`sandbox.devicePage.startingOnDevice`)"
                :note="t(`sandbox.devicePage.runsOnDeviceKeeps`)"
            />
            <p v-if="shownSync" :class="strip(`warning`, `text-xs text-content`)">{{ shownSync }}</p>
            <template v-for="concern in shownConcerns" :key="concern.key">
                <AgentRunStrip v-if="ended && answers(concern)" :run="ended" :machine="device.label" @dismiss="ops.dismissAgent(environment)" />
                <DeviceConcern
                    v-else
                    :concern="concern"
                    :route="concern.fix?.kind === `card` ? cardRoute(concern.fix) : undefined"
                    :busy="ops.working.value"
                    :running="concern.fix?.kind === `agent` && running === concern.fix.op"
                    @connect="emit(`connect`)"
                    @agent="(op) => void ops.runAgent(environment, op)"
                />
            </template>
            <DeviceAgentNotes :notes="shownNotes" />
            <AgentRunStrip v-if="ended && standalone" :run="ended" :machine="device.label" @dismiss="ops.dismissAgent(environment)" />
        </div>

        <!-- THE FACTS, one label and one value a line. -->
        <div v-if="!mobile && (facts.length > 0 || identity)" :class="BAND">
            <div v-for="fact in facts" :key="fact.key" :class="FACT_ROW">
                <span :class="FACT_LABEL">{{ fact.label }}</span>
                <span :class="FACT_VALUE">
                    <span class="min-w-0 truncate text-content" :class="fact.mono ? `font-mono text-2xs` : ``" :title="fact.value">{{ fact.value }}</span>
                    <CopyButton v-if="fact.copy" :text="fact.value" v-tooltip.top="t(`ui.deviceDetail.copyPath`)" />
                </span>
            </div>
            <div v-if="identity" :class="FACT_ROW">
                <span :class="FACT_LABEL">{{ t(`sandbox.machineMap.id`) }}</span>
                <span :class="FACT_VALUE">
                    <span class="min-w-0 truncate" :class="environmentAddressed(environment) ? `font-mono text-2xs text-content` : `text-muted`">{{ identity }}</span>
                    <CopyButton v-if="environmentAddressed(environment)" :text="identity" v-tooltip.top="t(`ui.deviceDetail.copyId`)" />
                </span>
            </div>
        </div>

        <!-- Remote access to this side: its screen and a terminal there, and the shells already running. -->
        <div v-if="!mobile && device.hostId !== undefined" :class="BAND">
            <RemoteSideRow :row="environment" :machine-key="machineKey" :machine-name="titled" :under-side="true" />
        </div>
    </section>
</template>
