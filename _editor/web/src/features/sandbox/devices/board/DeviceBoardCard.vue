<script setup lang="ts">
import { BrandMark, Icon, SandboxLogo, type Tip, type TipRow, ui } from "@intentic/ui";
import { computed } from "vue";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { useT } from "@intentic/ui/i18n";
import { osLabel } from "../../../../models/sandbox/devices/deviceFacts";
import { deviceRoute } from "../../../../models/sandbox/devices/deviceLinks";
import { type BoardEnvironment, boardBody, machineCapacity, type MachineRow, manySided } from "../../../../models/sandbox/devices/deviceRows";
import { agentInFlight } from "../../../../models/sandbox/devices/work/agentPress";
import { computerLine, hasWords, opening } from "./computerLine";
import ComputerWords from "./ComputerWords.vue";
import DeviceTile from "./DeviceTile.vue";

// ONE PHYSICAL COMPUTER AS A TILE. A glance asks three things of it: which one is it (its system's mark and its name), can
// I use it and does it want me (one dot on the mark: green, amber or grey for the board's three verdicts), and why (one
// line, computerLine.ts). Its other systems are their own marks at the end, each with its own dot, since a live Windows
// and a sleeping distro have no single word between them.
//
// It has been cut down three times, each time for saying more than a glance takes. Its figures and its line per sandbox
// went on 2026-10-26, the amber rim and the "needs attention" pill on 2026-12-09, and on 2026-12-27 its processor, memory
// and system, a chip per side in words, and all but the first warning: the phone's list had shown a name and a dot were
// enough. All of it is on the tile's hover, and on the computer's own page.
//
// The sandbox you are using is its own logo beside the name, and its tile sorts first on the board.

const t = useT();
const { active: ownSandbox } = useSandbox();

const { machine, needle, ownSlug, readAt } = defineProps<{
    machine: MachineRow;
    /** The board's filter, lower-cased; every matching sandbox is drawn while it is set. */
    needle: string;
    ownSlug: string | undefined;
    /** When this reading landed; the machine is judged as of then, not as of now. */
    readAt: number;
}>();

const line = computed(() => computerLine(machine, needle, ownSlug, readAt));
const body = computed(() => boardBody(machine, needle, ownSlug, readAt));
const away = computed(() => line.value.verdict.status === `offline`);
// The hover's dot, the tile's own; nothing for a computer that is away.
const TIP_TONE = { live: `success`, attention: `warning`, offline: undefined } as const;

// The mark is the first side's own, so only the others are drawn at the end.
const others = computed(() => body.value.environments.slice(1));

// The hover, in the order the facts matter: each side with what is wrong with it, or how it stands; what is wrong with a
// sandbox on it; then what the computer is.
const sideRow = (side: BoardEnvironment, label: string): TipRow =>
    side.warnings.length > 0
        ? { label, value: side.warnings.map(opening).join(` · `), tone: `warning` }
        : { label, value: [side.state, side.lastSeen].filter((part) => part !== undefined).join(` · `) };
const tip = computed<Tip>(() => {
    const { environments, faults, self } = body.value;
    const [first] = environments;
    const device = machine.environments[0]?.device;
    const sides: readonly TipRow[] =
        first === undefined || device === undefined
            ? []
            : manySided(machine)
              ? environments.map((side) => sideRow(side, side.label))
              : [sideRow(first, t(`sandbox.deviceBoardCard.state`)), { label: t(`sandbox.words.os`), value: osLabel(device) ?? `` }];
    return {
        title: machine.label,
        tone: TIP_TONE[line.value.verdict.status],
        rows: [
            ...sides,
            ...faults.map((fault): TipRow => ({ label: fault.about, value: fault.text, tone: `warning` })),
            { label: t(`sandbox.mobileComputer.hardware`), value: machineCapacity(machine) ?? `` },
            { label: t(`sandbox.deviceBoardCard.reachedThrough`), value: manySided(machine) ? `` : (first?.doors.join(`, `) ?? ``) },
            { label: t(`sandbox.deviceBoardCard.yoursHere`), value: self?.title ?? `` },
        ],
    };
});

const said = computed(() =>
    [
        line.value.verdict.presence.word,
        line.value.verdict.status === `attention` ? line.value.verdict.word : undefined,
        body.value.self === undefined ? undefined : t(`sandbox.deviceBoardCard.yoursHere`),
        ...others.value.map((side) => `${side.label}: ${side.state}`),
    ]
        .filter((part) => part !== undefined)
        .join(`, `),
);
</script>

<template>
    <DeviceTile
        :to="deviceRoute(machine.key)"
        :name="machine.label"
        :turns-as="`device:${machine.key}`"
        :icon="line.mark.icon"
        :tint="line.mark.tint"
        :tone="line.verdict.variant"
        :pulsing="line.verdict.presence.returning"
        :away="away"
        :said="said"
        :tip="tip"
    >
        <!-- This sandbox's own logo: identity, not health, so it wears no tone. -->
        <template v-if="body.self" #beside>
            <span class="inline-flex size-5 shrink-0 items-center justify-center overflow-hidden rounded bg-content/5" data-runs-here>
                <SandboxLogo :image="ownSandbox?.image ?? null" :name="ownSandbox?.name ?? body.self.title" :size="14" />
            </span>
        </template>
        <template v-if="hasWords(line)" #line><ComputerWords :line="line" /></template>
        <template v-if="others.length > 0 || line.gone" #end>
            <span v-for="side in others" :key="side.key" class="relative inline-flex size-5 shrink-0 items-center justify-center" data-side>
                <Icon v-if="agentInFlight(side.key) !== undefined" name="spinner" spin class="text-xs text-muted" aria-hidden="true" />
                <template v-else>
                    <BrandMark :size="20" :name="side.label" :icon="side.mark.icon" :tint="side.mark.tint" plain :idle="side.tone === `neutral`" />
                    <span :class="ui.dot({ tone: side.tone, size: `md`, cut: `card` }, `absolute -bottom-0.5 -right-0.5`)" aria-hidden="true" />
                </template>
            </span>
            <span v-if="line.gone">{{ line.gone }}</span>
        </template>
    </DeviceTile>
</template>
