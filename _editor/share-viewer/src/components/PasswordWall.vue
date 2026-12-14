<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { ui } from "@intentic/ui/recipes";
import { computed, ref } from "vue";
import { useCooldown } from "../cooldown";
import type { WallOutcome, Sender, ShareSession } from "../session";
import PrimaryButton from "./PrimaryButton.vue";
import StatusScreen from "./StatusScreen.vue";

// A password share's wall. The password never leaves this page: it is stretched here (scrypt, about a second on a
// phone, which the seal's ring traces), and only a check derived from it is sent. A wrong one costs the same second
// again, and the platform counts attempts.

const { session, sender } = defineProps<{ session: ShareSession; sender: Sender }>();
const t = useT();

const password = ref(``);
const progress = ref<number>();
const failure = ref<WallOutcome>();
const { blocked, left, hold } = useCooldown();
const title = computed(() => (sender.name === `` ? t(`viewer.wall.sharedWithYouAnon`) : t(`viewer.wall.sharedWithYou`, { name: sender.name })));

const message = computed((): string => {
    const outcome = failure.value;
    if (outcome === undefined || outcome.ok) {
        return ``;
    }
    switch (outcome.code) {
        case `wrong-password`:
            return t(`viewer.wall.wrongPassword`);
        case `too-many-attempts`:
            return blocked.value ? t(`viewer.wall.tooMany`, { wait: left.value }) : ``;
        case `network`:
            return t(`viewer.closed.unreachableLine`);
        default:
            return t(`viewer.wall.unexpected`);
    }
});

const submit = async (): Promise<void> => {
    if (password.value === `` || progress.value !== undefined || blocked.value) {
        return;
    }
    failure.value = undefined;
    progress.value = 0;
    try {
        const outcome = await session.unlock(password.value, (fraction) => {
            progress.value = Math.round(fraction * 100);
        });
        failure.value = outcome;
        if (!outcome.ok && outcome.code === `too-many-attempts`) {
            hold(outcome.retryAfter);
        }
    } finally {
        progress.value = undefined;
    }
};
</script>

<template>
    <StatusScreen :title="title" :line="t(`viewer.wall.passwordLine`)" :progress="progress">
        <form class="flex flex-col gap-3" @submit.prevent="submit">
            <label class="flex flex-col gap-1.5">
                <span class="text-xs text-muted">{{ t(`viewer.wall.password`) }}</span>
                <input
                    v-model="password"
                    type="password"
                    name="password"
                    autocomplete="current-password"
                    autofocus
                    :class="ui.input()"
                    :disabled="progress !== undefined"
                    :aria-invalid="message !== ``"
                />
            </label>
            <p v-if="message" role="alert" class="text-xs text-danger">{{ message }}</p>
            <PrimaryButton type="submit" :busy="progress !== undefined" :disabled="password === `` || progress !== undefined || blocked">
                {{ progress === undefined ? t(`viewer.wall.open`) : t(`viewer.wall.unlocking`) }}
            </PrimaryButton>
        </form>
    </StatusScreen>
</template>
