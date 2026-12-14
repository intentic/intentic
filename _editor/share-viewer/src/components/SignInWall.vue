<script setup lang="ts">
import { activeLocale, useT } from "@intentic/ui/i18n";
import { ui } from "@intentic/ui/recipes";
import { computed, nextTick, onMounted, ref } from "vue";
import { useCooldown } from "../cooldown";
import { loadGoogleIdentity } from "../google";
import type { WallOutcome, Sender, ShareSession } from "../session";
import PrimaryButton from "./PrimaryButton.vue";
import StatusScreen from "./StatusScreen.vue";

// An invite share's wall: the visitor proves an invited address, by a code mailed to it or by Google. The platform
// answers a code request the same whether or not the address is invited, so this page says only that a code is on
// its way if it was.

const { session, sender, googleClientId, again } = defineProps<{ session: ShareSession; sender: Sender; googleClientId: string | null; again: boolean }>();
const t = useT();

const step = ref<`email` | `code`>(`email`);
const email = ref(``);
const code = ref(``);
const busy = ref(false);
const failure = ref<WallOutcome>();
const { blocked, left, hold } = useCooldown();
const googleSlot = ref<HTMLDivElement>();
const codeInput = ref<HTMLInputElement>();
const googleFailed = ref(false);

const title = computed(() => (sender.name === `` ? t(`viewer.wall.sharedWithYouAnon`) : t(`viewer.wall.sharedWithYou`, { name: sender.name })));

const message = computed((): string => {
    const outcome = failure.value;
    if (outcome === undefined || outcome.ok) {
        return ``;
    }
    switch (outcome.code) {
        case `wrong-code`:
            return t(`viewer.wall.wrongCode`);
        case `not-invited`:
            return t(`viewer.wall.notInvited`, { email: email.value });
        case `too-many-attempts`:
            return blocked.value ? t(`viewer.wall.tooMany`, { wait: left.value }) : ``;
        case `network`:
            return t(`viewer.closed.unreachableLine`);
        default:
            return t(`viewer.wall.unexpected`);
    }
});

const settle = (outcome: WallOutcome): WallOutcome => {
    failure.value = outcome;
    if (!outcome.ok && outcome.code === `too-many-attempts`) {
        hold(outcome.retryAfter);
    }
    return outcome;
};

const run = async (call: () => Promise<WallOutcome>): Promise<WallOutcome | undefined> => {
    if (busy.value || blocked.value) {
        return undefined;
    }
    busy.value = true;
    failure.value = undefined;
    try {
        return settle(await call());
    } finally {
        busy.value = false;
    }
};

const sendCode = async (): Promise<void> => {
    const outcome = await run(() => session.emailCode(email.value.trim()));
    if (outcome?.ok === true) {
        step.value = `code`;
        // The code arrives in another app; coming back, the reader types or pastes it straight in.
        await nextTick();
        codeInput.value?.focus();
    }
};

const verify = async (): Promise<void> => {
    await run(() => session.emailVerify(email.value.trim(), code.value.trim()));
};

const restart = (): void => {
    step.value = `email`;
    code.value = ``;
    failure.value = undefined;
};

// Google's button, drawn into its slot at the slot's width in the reader's language and scheme.
onMounted(async () => {
    if (googleClientId === null) {
        return;
    }
    try {
        const identity = await loadGoogleIdentity();
        await nextTick();
        const slot = googleSlot.value;
        if (slot === undefined) {
            return;
        }
        identity.initialize({
            client_id: googleClientId,
            ux_mode: `popup`,
            callback: ({ credential }) => void run(() => session.google(credential)),
        });
        identity.renderButton(slot, {
            type: `standard`,
            theme: document.documentElement.dataset[`mode`] === `dark` ? `filled_black` : `outline`,
            size: `large`,
            text: `signin_with`,
            width: Math.min(400, Math.max(200, slot.clientWidth)),
            locale: activeLocale.value,
        });
    } catch {
        // allow(silent-catch): a blocked or unreachable Google script leaves the mailed code, which always works.
        googleFailed.value = true;
    }
});
</script>

<template>
    <StatusScreen :title="title" :line="again ? t(`viewer.wall.signInAgain`) : t(`viewer.wall.signInLine`)">
        <template v-if="googleClientId !== null && !googleFailed">
            <div ref="googleSlot" class="flex min-h-11 w-full justify-center" />
            <div class="flex items-center gap-3 text-2xs text-subtle" aria-hidden="true">
                <span class="h-px flex-1 bg-line"></span>
                <span>{{ t(`viewer.wall.or`) }}</span>
                <span class="h-px flex-1 bg-line"></span>
            </div>
        </template>

        <form v-if="step === `email`" class="flex flex-col gap-3" @submit.prevent="sendCode">
            <label class="flex flex-col gap-1.5">
                <span class="text-xs text-muted">{{ t(`viewer.wall.email`) }}</span>
                <input v-model="email" type="email" name="email" autocomplete="email" inputmode="email" required :class="ui.input()" :disabled="busy" />
            </label>
            <p v-if="message" role="alert" class="text-xs text-danger">{{ message }}</p>
            <PrimaryButton type="submit" :busy="busy" :disabled="email.trim() === `` || busy || blocked">{{ t(`viewer.wall.sendCode`) }}</PrimaryButton>
        </form>

        <form v-else class="flex flex-col gap-3" @submit.prevent="verify">
            <p class="text-xs text-muted">{{ t(`viewer.wall.codeHint`, { email: email.trim() }) }}</p>
            <label class="flex flex-col gap-1.5">
                <span class="text-xs text-muted">{{ t(`viewer.wall.code`) }}</span>
                <input
                    ref="codeInput"
                    v-model="code"
                    type="text"
                    name="code"
                    inputmode="numeric"
                    autocomplete="one-time-code"
                    pattern="\d{6}"
                    maxlength="6"
                    required
                    class="tracking-[0.3em] tabular-nums"
                    :class="ui.input()"
                    :disabled="busy"
                    :aria-invalid="message !== ``"
                />
            </label>
            <p v-if="message" role="alert" class="text-xs text-danger">{{ message }}</p>
            <PrimaryButton type="submit" :busy="busy" :disabled="!/^\d{6}$/u.test(code.trim()) || busy || blocked">{{ t(`viewer.wall.open`) }}</PrimaryButton>
            <button type="button" :class="[ui.textButton({ tone: `quiet` }), `self-center`]" @click="restart">{{ t(`viewer.wall.chooseAnother`) }}</button>
        </form>
    </StatusScreen>
</template>
