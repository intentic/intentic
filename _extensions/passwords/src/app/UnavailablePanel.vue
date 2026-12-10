<!-- WHY PASSWORDS CANNOT OPEN, and its way out where the port offers one. A fix that takes a while (an update, a repair)
     draws its stages as it reaches them: what is done, what runs now and what the person does for it (a Windows prompt
     to answer), what is still to come. A person watching a disabled button for minutes cannot tell working from stuck. -->
<script setup lang="ts">
import { Button, Icon, messageOr } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { t } from "../i18n.js";
import type { FixProgress, StatusFix } from "./port.js";
import { fixProgressLine, fixProgressPercent } from "./words.js";

// `recheck` reads the status again after the fix, with this panel waiting on it: the panel stays while it reads, and a
// status still unavailable once it has is said, rather than the button coming back as if nothing had been pressed.
const { reason, fix, recheck } = defineProps<{ reason: string; fix?: StatusFix | undefined; recheck: () => Promise<void> }>();
const emit = defineEmits<{ retry: [] }>();

const running = ref(false);
// The fix ran and the status is being read again.
const checking = ref(false);
// The fix finished, the status was read again, and Passwords is still not available: this panel is still up.
const stillDown = ref(false);
const error = ref<string | undefined>(undefined);
// The stage reached last, by its index in `fix.steps`; -1 before the first.
const reached = ref(-1);
// Where the last run stopped, so a failure is drawn on the stage it happened in.
const failedAt = ref<number | undefined>(undefined);
// How far the running stage has got, where it counts (the download): said under it with a bar.
const progress = ref<FixProgress | undefined>(undefined);
const percent = computed(() => fixProgressPercent(progress.value));

const steps = computed(() => fix?.steps ?? []);
const showSteps = computed(() => steps.value.length > 0 && (running.value || failedAt.value !== undefined));

type StepState = `done` | `now` | `failed` | `later`;
const stateOf = (index: number): StepState => {
    if (failedAt.value === index) {
        return `failed`;
    }
    if (index < reached.value) {
        return `done`;
    }
    return index === reached.value && running.value ? `now` : `later`;
};

const run = async (): Promise<void> => {
    if (fix === undefined || running.value) {
        return;
    }
    running.value = true;
    error.value = undefined;
    stillDown.value = false;
    failedAt.value = undefined;
    reached.value = -1;
    progress.value = undefined;
    let fixed = false;
    try {
        await fix.run((id, moved) => {
            const index = steps.value.findIndex((step) => step.id === id);
            // A stage this fix does not draw (a repair skips the keyring's own yes) leaves the list where it was.
            if (index > reached.value) {
                reached.value = index;
                progress.value = undefined;
            }
            if (moved !== undefined && index === reached.value) {
                progress.value = moved;
            }
        });
        reached.value = steps.value.length;
        fixed = true;
    } catch (failure) {
        error.value = messageOr(failure, t(`app.error.act`));
        failedAt.value = steps.value.length > 0 ? Math.max(reached.value, 0) : undefined;
    }
    checking.value = true;
    try {
        await recheck();
    } finally {
        running.value = false;
        checking.value = false;
        // Still here once the status was read again: the fix did not bring Passwords back.
        stillDown.value = fixed;
    }
};
</script>

<template>
    <div class="m-auto flex w-full max-w-md flex-col items-center gap-3 px-6 text-center">
        <Icon name="key" class="text-4xl text-subtle" />
        <p class="text-base font-semibold text-content">{{ checking ? t(`app.unavailable.checking`) : running ? (fix?.doing ?? fix?.label) : t(`app.unavailable.title`) }}</p>
        <p v-if="running && showSteps && !checking" class="text-sm text-muted">{{ t(`app.unavailable.takesAWhile`) }}</p>
        <p v-else class="text-sm text-muted">{{ reason }}</p>

        <ol v-if="showSteps" class="mt-1 flex w-full flex-col gap-2.5 rounded-xl border border-line-subtle bg-card px-4 py-3 text-left" :aria-label="fix?.doing ?? fix?.label">
            <li
                v-for="(step, index) in steps"
                :key="step.id"
                class="flex items-start gap-2.5"
                :aria-current="stateOf(index) === `now` ? `step` : undefined"
            >
                <span class="mt-0.5 flex size-4 shrink-0 items-center justify-center text-sm" aria-hidden="true">
                    <Icon v-if="stateOf(index) === `done`" name="check-circle" class="text-success" />
                    <Icon v-else-if="stateOf(index) === `now`" name="spinner" spin class="text-info" />
                    <Icon v-else-if="stateOf(index) === `failed`" name="exclamation-circle" class="text-danger" />
                    <span v-else class="size-2 rounded-full bg-line" />
                </span>
                <span class="flex min-w-0 flex-col gap-0.5">
                    <span
                        class="text-sm"
                        :class="{
                            'text-content': stateOf(index) === `now` || stateOf(index) === `failed`,
                            'text-muted': stateOf(index) === `done`,
                            'text-subtle': stateOf(index) === `later`,
                        }"
                    >{{ step.label }}</span>
                    <span v-if="step.hint && stateOf(index) === `now`" class="text-xs text-info" role="status">{{ step.hint }}</span>
                    <template v-if="progress && stateOf(index) === `now`">
                        <span class="text-xs text-muted" role="status">{{ fixProgressLine(progress) }}</span>
                        <span v-if="percent !== undefined" class="mt-0.5 h-1 w-48 max-w-full overflow-hidden rounded-full bg-line" role="progressbar" :aria-valuenow="Math.floor(percent)" aria-valuemin="0" aria-valuemax="100">
                            <span class="block h-full rounded-full bg-info transition-[width] duration-300" :style="{ width: `${percent}%` }" />
                        </span>
                    </template>
                </span>
            </li>
        </ol>

        <p v-if="error" class="text-sm text-danger" role="alert">{{ error }}</p>
        <p v-else-if="stillDown" class="text-sm text-warning" role="status">{{ t(`app.unavailable.stillDown`) }}</p>
        <template v-if="!running">
            <Button tier="accent" v-if="fix" :label="error || stillDown ? t(`app.unavailable.tryAgain`) : fix.label" @click="run()" />
            <Button v-else tier="accent" :label="t(`app.retry`)" @click="emit(`retry`)" />
        </template>
        <Button tier="accent" v-else-if="!showSteps" :label="fix?.label ?? ``" disabled />
    </div>
</template>
