<script setup lang="ts">
import { machinesOf } from "@intentic/sandbox-contract/schemas/devices";
import { Button, Icon, SegmentedControl, toneFill, toneInk, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink, type RouteLocationRaw } from "vue-router";
import { deviceRoute } from "../../../models/sandbox/devices/deviceLinks";
import { useDevices } from "../../../models/sandbox/devices/useDevices";
import { idleChoice, planWords } from "../../../models/sandbox/devices/placement/moveSteps";
import type { MoveAsk, PlanRead } from "./useSandboxMove";

// THE MOVE, SAID BEFORE IT IS MADE (2026-12-09): a tinted strip, not a dialog, so the columns it is about stay in view.
// It reads the daemon's plan (`sandboxMoves.plan`) and says in one sentence what will happen to the sandbox, warm or cold,
// whether only the changes cross, whether this page goes with it, then the way back. "When idle" holds the stop until no
// turn is running, offered only where the move can hold it. A refusal replaces the sentence with the gate's own words
// and the one switch or update that fixes it, and offers no "Move it". Used wherever a move is staged: the placement
// board under its columns, a sandbox's Overview under its row.

const t = useT();

const { ask, plan } = defineProps<{ ask: MoveAsk; plan: PlanRead }>();
const whenIdle = defineModel<boolean>("whenIdle", { required: true });
const emit = defineEmits<{ cancel: []; confirm: [] }>();

const answer = computed(() => (plan.state === `ready` ? plan.answer : undefined));
const ok = computed(() => (answer.value?.ok === true ? answer.value : undefined));
const refusal = computed(() => (answer.value?.ok === false ? answer.value : undefined));
const words = computed(() => (ok.value === undefined ? undefined : planWords(ok.value)));
// The control stands whenever the sandbox runs, so its place does not move between moves; held on Now where the move
// cannot wait for idle, with why.
const offersIdle = computed(() => ok.value !== undefined && ok.value.running);
const canIdle = computed(() => ok.value !== undefined && idleChoice(ok.value));
const idle = computed({
    get: () => (canIdle.value && whenIdle.value ? `idle` : `now`),
    set: (value: `idle` | `now`) => {
        whenIdle.value = value === `idle`;
    },
});
const idleOptions = computed(() => [
    {
        value: `idle` as const,
        label: t(`sandbox.placement.whenIdle`),
        title: canIdle.value ? t(`sandbox.placement.whenIdleHint`) : t(`sandbox.placement.whenIdleCold`),
        disabled: !canIdle.value,
    },
    { value: `now` as const, label: t(`sandbox.placement.now`) },
]);

// The fix the gate named, on the computer it named: its page, where its switch and its update are.
const { devices } = useDevices({ poll: false });
const fix = computed<{ readonly to: RouteLocationRaw; readonly label: string } | undefined>(() => {
    const named = refusal.value?.fix;
    if (named === undefined) {
        return undefined;
    }
    const machine = machinesOf(devices.value).find((held) => held.environments.some((side) => side.hostId === named.hostId));
    if (machine === undefined) {
        return undefined;
    }
    const label = {
        "manage-sandboxes": t(`sandbox.placement.fix.manage`, { name: machine.label }),
        "update-agent": t(`sandbox.placement.fix.update`, { name: machine.label }),
        "link-device": t(`sandbox.placement.fix.link`, { name: machine.label }),
    }[named.kind];
    return { to: deviceRoute(machine.key), label };
});

const tone = computed(() => (refusal.value !== undefined || plan.state === `failed` ? `danger` : `info`));
const title = computed(() => t(`sandbox.placement.title`, { name: ask.name, from: ask.from.name, to: ask.to.name }));
</script>

<template>
    <section :class="toneFill(tone, `soft`, `@container flex flex-col gap-3 rounded-xl px-4 py-3`)" :aria-label="title">
        <div class="flex flex-col gap-3 @2xl:flex-row @2xl:items-center">
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <p class="text-sm font-medium text-content">{{ title }}</p>
                <p v-if="plan.state === `reading`" class="flex items-center gap-1.5 text-sm text-muted" role="status">
                    <Icon name="spinner" spin class="shrink-0 text-xs" aria-hidden="true" />{{ t(`sandbox.placement.reading`) }}
                </p>
                <template v-else-if="words">
                    <p class="text-sm text-content">{{ words.lead }}</p>
                    <p class="text-xs text-muted">{{ words.net }}</p>
                </template>
                <template v-else-if="refusal">
                    <p class="flex items-start gap-1.5 text-sm text-content" role="alert">
                        <Icon name="exclamation-triangle" :class="toneInk(`danger`, `shrink-0 text-xs`)" aria-hidden="true" /><span class="min-w-0">{{ refusal.message }}</span>
                    </p>
                    <RouterLink v-if="fix" :to="fix.to" :class="ui.textButton({ flush: true })">{{ fix.label }}</RouterLink>
                </template>
                <p v-else-if="plan.state === `failed`" class="flex items-start gap-1.5 text-sm text-content" role="alert">
                    <Icon name="exclamation-triangle" :class="toneInk(`danger`, `shrink-0 text-xs`)" aria-hidden="true" /><span class="min-w-0">{{ plan.message }}</span>
                </p>
            </div>
            <div class="flex shrink-0 flex-wrap items-center gap-2">
                <SegmentedControl v-if="offersIdle" v-model="idle" :options="idleOptions" size="xs" :aria-label="t(`sandbox.placement.whenToStop`)" />
                <Button tier="quiet" size="small" :label="t(`sandbox.placement.cancel`)" @click="emit(`cancel`)" />
                <Button v-if="ok" tier="accent" size="small" :label="t(`sandbox.placement.moveIt`)" @click="emit(`confirm`)" />
            </div>
        </div>
    </section>
</template>
