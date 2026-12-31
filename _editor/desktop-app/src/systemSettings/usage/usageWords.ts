import type { IntenticOsPartUsage, IntenticOsUsage, IntenticOsUsageStep } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import type { IconName } from "@intentic/ui";
import {
    formatBinaryBytes,
    formatBytes,
    formatClock,
    formatDayHeadingShort,
    formatDayMonthTime,
    formatElapsed,
    formatFixed,
    formatList,
    formatPercent,
} from "@intentic/ui/format";
import type { TypedT } from "@intentic/ui/i18n";
import type { Span } from "../../device/intenticOs/usage/usage";
import { cacheOf, heldOf, type Measure, memoryHeld, type UsageRow } from "../../device/intenticOs/usage/usageMeasures";
import type { Family } from "../../device/intenticOs/usage/usageParts";
import { busiestOf, busyNow } from "../../device/intenticOs/usage/usageChart";
import type { Whole } from "../../device/intenticOs/usage/usageSums";
import type { Trouble } from "../../device/intenticOs/usage/usageTroubles";

// WHAT THE USAGE SECTION SAYS: the parts of the system under names a person knows, an amount of each measure as it is read
// at a glance, and the few figures that go with a measure. Pure, given the language.

/* AMOUNTS. */

const LEAST_PERCENT = 0.1;
/** Of the whole processor or of a graphics card's time. */
const saidPercent = (percent: number): string =>
    percent !== 0 && Math.abs(percent) < LEAST_PERCENT ? `<${formatPercent(LEAST_PERCENT)}` : formatPercent(percent);
const whole = (bytes: number): number => Math.round(bytes);

/** Of the processor's or a graphics card's time over a span: 0 to 100. */
const shareOfTime = (ms: number, seconds: number, processors = 1): number => ms / (seconds * 10 * processors);

/** What `amount` of a measure is over `all`, for one part of it. `drained` is all the battery gave. */
export const saidAmount = (measure: Measure, amount: number, { seconds, machine }: Whole, drained: number): string => {
    switch (measure) {
        case `processor`:
            return saidPercent(shareOfTime(amount, seconds, machine.processors));
        case `graphics`:
            return saidPercent(shareOfTime(amount, seconds));
        case `memory`:
            return `${amount < 0 ? `−` : ``}${formatBinaryBytes(whole(Math.abs(amount)))}`;
        case `battery`:
            return saidPercent(drained <= 0 ? 0 : (amount / drained) * 100);
        default:
            return `${amount < 0 ? `−` : ``}${formatBytes(whole(Math.abs(amount)))}`;
    }
};

/** The figure on a measure's tile, for all of the computer. */
export const headlineOf = (measure: Measure, all: Whole): string => {
    const { machine, seconds } = all;
    switch (measure) {
        case `processor`:
            return formatPercent(shareOfTime(machine.cpuMs, seconds, machine.processors), 0);
        case `memory`:
            return formatPercent((memoryHeld(all) / Math.max(1, machine.memoryTotal)) * 100, 0);
        case `graphics`:
            return formatPercent(Math.max(0, ...machine.cards.map(({ busyMs }) => shareOfTime(busyMs ?? 0, seconds))), 0);
        case `disk`:
            return formatBytes(whole(machine.read + machine.written));
        case `network`:
            return formatBytes(whole(machine.received + machine.sent));
        case `battery`:
            return formatPercent(machine.batteryPercent ?? 0, 0);
    }
};

/* NAMES. */

const FAMILY_ICONS: Readonly<Record<Exclude<Family, `sandbox` | `app`>, IconName>> = {
    gone: `boxes`,
    browser: `globe`,
    screen: `screen`,
    sound: `volume-up`,
    docker: `docker`,
    programs: `th-large`,
    system: `linux`,
    unexplained: `question-circle`,
};
/** The sandboxes and this app have marks of their own. */
export const iconOfRow = (family: keyof typeof FAMILY_ICONS, measure: Measure): IconName =>
    family === `unexplained` && measure === `battery` ? `battery` : FAMILY_ICONS[family];

/** A line's name. With no sandbox named at all, the unnamed ones are simply the sandboxes. */
export const nameOfRow = (t: TypedT, row: UsageRow, measure: Measure, isAnyNamed: boolean): string => {
    if (row.family === `sandbox`) {
        return row.name ?? t(`desktop.os.usage.family.sandboxes`);
    }
    if (row.family === `gone` && !isAnyNamed) {
        return t(`desktop.os.usage.family.sandboxes`);
    }
    // What the battery's own counter leaves over is no riddle.
    if (row.family === `unexplained` && measure === `battery`) {
        return t(`desktop.os.usage.family.restOfBattery`);
    }
    return t(`desktop.os.usage.family.${row.family}`);
};

/** The parts this app has words for; any other goes by the name the base gave it. */
const PARTS = {
    ahead: `ahead`,
    bluetooth: `bluetooth`,
    brightness: `brightness`,
    browser: `browserStart`,
    buttons: `buttons`,
    clock: `clock`,
    containerd: `containers`,
    control: `control`,
    devices: `devices`,
    docker: `askingDocker`,
    engine: `engine`,
    input: `controllers`,
    kernel: `kernel`,
    "kernel/checking": `checking`,
    "kernel/disk": `disk`,
    "kernel/drivers": `drivers`,
    "kernel/encryption": `encryption`,
    "kernel/files": `files`,
    "kernel/graphics": `graphics`,
    "kernel/interrupts": `interrupts`,
    "kernel/machines": `machines`,
    "kernel/memory": `memory`,
    "kernel/network": `traffic`,
    "kernel/objects": `objects`,
    "kernel/other": `otherKernel`,
    "kernel/swap": `swap`,
    "kernel/unpacking": `unpacking`,
    network: `network`,
    os: `ended`,
    power: `power`,
    printing: `printing`,
    "programs/another": `another`,
    "programs/intentic-machine": `machineAgent`,
    "programs/keeper": `another`,
    rest: `rest`,
    seat: `seat`,
    "session/helpers": `helpers`,
    "session/sway": `sway`,
    telemetry: `telemetry`,
    updates: `updates`,
    "work/another": `anotherContainer`,
    "work/builds": `builds`,
} as const;
const isKnownPart = (part: string): part is keyof typeof PARTS => Object.hasOwn(PARTS, part);

/** One part, inside the line that stands for it. */
export const nameOfPart = (t: TypedT, part: string): string => (isKnownPart(part) ? t(`desktop.os.usage.part.${PARTS[part]}`) : part);

const PROGRAMS = {
    "another program": `another`,
    ended: `ended`,
    browser: `browser`,
    "browser: page": `pages`,
    "browser: graphics": `graphics`,
    "browser: network": `network`,
    "browser: other": `other`,
} as const;
const isKnownProgram = (program: string): program is keyof typeof PROGRAMS => Object.hasOwn(PROGRAMS, program);
/** A program of the system's own image goes by its file's name. */
export const nameOfProgram = (t: TypedT, program: string, count: number): string => {
    const name = isKnownProgram(program) ? t(`desktop.os.usage.program.${PROGRAMS[program]}`) : program;
    return count > 1 ? t(`desktop.os.usage.program.several`, { name, count }) : name;
};

/* THE FIGURES THAT GO WITH A MEASURE. */

export interface Fact {
    readonly key: string;
    readonly label: string;
    readonly value: string;
}

const facts = (...all: readonly (Fact | undefined)[]): readonly Fact[] => all.filter((fact) => fact !== undefined);
const JOULES_IN_WH = 3600;
/** Off or asleep for less than this share of the time shown needs no saying. */
const WORTH_SAYING = 0.02;

/** A card's maker, as it writes itself. */
const CARDS: Readonly<Record<string, string>> = { intel: `Intel`, amd: `AMD`, nvidia: `NVIDIA` };
export const nameOfCard = (card: string): string => CARDS[card] ?? card;

/** What there is to say of a measure over the time shown, under its curve. */
export const factsOf = (
    t: TypedT,
    measure: Measure,
    all: Whole,
    steps: readonly IntenticOsUsageStep[],
    stores: IntenticOsUsage[`stores`],
): readonly Fact[] => {
    const { machine, seconds } = all;
    const fact = (
        key:
            | `now`
            | `highest`
            | `hottest`
            | `drawn`
            | `slowed`
            | `on`
            | `programs`
            | `files`
            | `free`
            | `memoryWaits`
            | `read`
            | `written`
            | `space`
            | `received`
            | `sent`
            | `used`,
        value: string,
    ): Fact => ({
        key,
        label: t(`desktop.os.usage.fact.${key}`),
        value,
    });
    const asked = steps.reduce((sum, step) => sum + (step.until - step.at) / 1000, 0);
    switch (measure) {
        case `processor`: {
            const now = busyNow(steps);
            const peak = busiestOf(steps);
            const slowed = (machine.throttledMs ?? 0) / 1000;
            return facts(
                now === undefined ? undefined : fact(`now`, formatPercent(now, 0)),
                peak === undefined ? undefined : fact(`highest`, formatPercent(peak, 0)),
                machine.celsius === undefined
                    ? undefined
                    : fact(`hottest`, t(`desktop.os.usage.celsius`, { degrees: formatFixed(machine.celsius, 0) })),
                machine.packageJoules === undefined
                    ? undefined
                    : fact(`drawn`, t(`desktop.os.usage.watts`, { watts: formatFixed(machine.packageJoules / seconds, 1) })),
                slowed < 1 ? undefined : fact(`slowed`, formatElapsed(slowed)),
                asked - seconds < WORTH_SAYING * asked ? undefined : fact(`on`, formatElapsed(seconds)),
            );
        }
        case `memory`: {
            const held = memoryHeld(all);
            const waited = machine.waited.memoryMs / 1000;
            return facts(
                fact(`programs`, formatBinaryBytes(whole(held))),
                fact(`files`, formatBinaryBytes(whole(machine.memory - held))),
                fact(`free`, formatBinaryBytes(whole(Math.max(0, machine.memoryTotal - machine.memory)))),
                waited < 1 ? undefined : fact(`memoryWaits`, formatElapsed(waited)),
            );
        }
        case `graphics`:
            return machine.cards.map((card) => ({
                key: card.card,
                label: nameOfCard(card.card),
                value:
                    card.onSeconds === 0
                        ? t(`desktop.os.usage.cardOff`)
                        : card.busyMs === undefined
                          ? t(`desktop.os.usage.cardOn`, { time: formatElapsed(card.onSeconds) })
                          : saidPercent(shareOfTime(card.busyMs, seconds)),
            }));
        case `disk`:
            return facts(
                fact(`read`, formatBytes(whole(machine.read))),
                fact(`written`, formatBytes(whole(machine.written))),
                stores === undefined ? undefined : fact(`space`, formatBytes(whole(stores.free))),
            );
        case `network`:
            return facts(fact(`received`, formatBytes(whole(machine.received))), fact(`sent`, formatBytes(whole(machine.sent))));
        case `battery`:
            return facts(
                fact(
                    `used`,
                    machine.batteryJoules === undefined
                        ? t(`desktop.os.usage.pluggedIn`)
                        : t(`desktop.os.usage.wattHours`, { hours: formatFixed(machine.batteryJoules / JOULES_IN_WH, 1) }),
                ),
            );
    }
};

/** What else is known of one line of the list than what it is sorted by. */
export const factsOfPart = (t: TypedT, part: IntenticOsPartUsage, all: Whole, sortedBy: Measure): readonly Fact[] => {
    const amount = (measure: `processor` | `memory` | `graphics`, of: number | undefined): Fact | undefined =>
        !of || measure === sortedBy
            ? undefined
            : { key: measure, label: t(`desktop.os.usage.measure.${measure}`), value: saidAmount(measure, of, all, 0) };
    const bytes = (key: `read` | `written` | `received` | `sent`): Fact | undefined =>
        part[key] ? { key, label: t(`desktop.os.usage.fact.${key}`), value: formatBytes(whole(part[key])) } : undefined;
    const binary = (key: `memoryPeak` | `files`, of: number | undefined): Fact | undefined =>
        of ? { key, label: t(`desktop.os.usage.fact.${key}`), value: formatBinaryBytes(whole(of)) } : undefined;
    return facts(
        amount(`processor`, part.cpuMs),
        amount(`memory`, heldOf(part)),
        binary(`memoryPeak`, part.memoryPeak),
        binary(`files`, cacheOf(part)),
        amount(`graphics`, part.graphicsMs),
        bytes(`read`),
        bytes(`written`),
        bytes(`received`),
        bytes(`sent`),
    );
};

/* WHETHER SOMETHING IS WRONG. */

/** A moment of the last two weeks: "Today, 14:02". */
export const nameOfMoment = (t: TypedT, at: number, now: number): string =>
    t(`desktop.os.usage.moment`, { day: formatDayHeadingShort(at, now), time: formatClock(at) });

export const titleOfTrouble = (t: TypedT, trouble: Trouble): string =>
    trouble.kind === `looked` ? t(`desktop.os.usage.why.${trouble.why}`) : t(`desktop.os.usage.trouble.${trouble.kind}`);

/** How much, or when, in the quieter words after it. */
export const detailOfTrouble = (t: TypedT, trouble: Trouble, now: number): string => {
    switch (trouble.kind) {
        case `memory`:
            return t(`desktop.os.usage.usedOf`, { used: formatBinaryBytes(whole(trouble.used)), total: formatBinaryBytes(trouble.total) });
        case `disk`:
            return t(`desktop.os.usage.isFree`, { free: formatBytes(whole(trouble.free)) });
        case `memoryWaits`:
        case `heat`:
            return t(`desktop.os.usage.forTime`, { time: formatElapsed(trouble.seconds) });
        case `processor`:
            return t(`desktop.os.usage.busy`, { percent: formatPercent(trouble.share * 100, 0) });
        case `unexplained`:
            return formatList(
                [
                    trouble.processor === undefined
                        ? undefined
                        : t(`desktop.os.usage.ofProcessor`, { percent: formatPercent(trouble.processor * 100, 0) }),
                    trouble.memory === undefined ? undefined : t(`desktop.os.usage.ofMemory`, { size: formatBinaryBytes(whole(trouble.memory)) }),
                ].filter((part) => part !== undefined),
            );
        case `looked`:
            return nameOfMoment(t, trouble.at, now);
    }
};

/** When a step of the curve ended, as short as the time shown allows. */
export const nameOfStep = (span: Span, { until }: IntenticOsUsageStep): string => (span === `weeks` ? formatDayMonthTime(until) : formatClock(until));
