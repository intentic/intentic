<!-- Google's sign-in on Intentic OS's screen, which has no browser for it: a code the reader's phone scans, signs in on, and
     this screen follows by itself (phoneSignIn.ts). Drawn as PhoneConnectDialog draws a pairing: the code, and the steps
     as glyphs beside it. -->
<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { IconName } from "@intentic/ui/icons";
import { computed } from "vue";
import { arriveFromPhone } from "../signInDialog";
import { usePhoneSignIn } from "./phoneSignIn";

const t = useT();

// `destination`: where the surface was going once signed in. A window already signed in (a sandbox's wall wanting a
// fresh Google proof) stays where it is; signInDialog.ts decides.
const props = defineProps<{ readonly destination: string }>();

const { code, expired, arriving, renew } = usePhoneSignIn(true, (handoff, verifier) => arriveFromPhone(handoff, verifier, props.destination));

// Read as drawn, so a change of language redraws them.
const steps = computed<readonly { readonly icon: IconName; readonly label: string }[]>(() => [
    { icon: `mobile`, label: t(`auth.phoneSignIn.scan`) },
    { icon: `google`, label: t(`auth.phoneSignIn.signInThere`) },
    { icon: `check`, label: t(`auth.phoneSignIn.follows`) },
]);
</script>

<template>
    <div class="flex w-full items-center gap-5 text-left" data-testid="phone-sign-in">
        <div class="relative size-32 shrink-0">
            <!-- eslint-disable-next-line vue/no-v-html -- an SVG drawn here from the link alone, no outside markup -->
            <div
                v-if="code !== ``"
                class="size-full rounded-md bg-white p-1 [&>svg]:size-full"
                role="img"
                :aria-label="t(`auth.phoneSignIn.codeLabel`)"
                data-testid="phone-sign-in-code"
                v-html="code"
            />
            <div v-else class="size-full rounded-md bg-white transition-opacity" :class="expired ? `opacity-10` : `opacity-60 motion-safe:animate-pulse`" aria-hidden="true" />
            <div v-if="expired" class="absolute inset-0 grid place-items-center">
                <Button tier="accent" size="small" :label="t(`auth.phoneSignIn.newCode`)" @click="renew">
                    <template #icon><Icon name="refresh" /></template>
                </Button>
            </div>
            <p v-else-if="arriving" class="absolute inset-0 flex items-center justify-center text-xl text-muted" role="status">
                <Icon name="spinner" class="animate-spin" />
                <span class="sr-only">{{ t(`auth.desktopAuthComplete.signingIn`) }}</span>
            </p>
        </div>

        <ol class="flex min-w-0 flex-1 flex-col gap-2.5">
            <li v-for="step in steps" :key="step.icon" class="flex items-center gap-3">
                <span class="phone-glyph flex size-8 shrink-0 items-center justify-center rounded-full"><Icon :name="step.icon" /></span>
                <span class="min-w-0 text-sm leading-snug text-content">{{ step.label }}</span>
            </li>
        </ol>
    </div>
</template>

<style scoped>
/* The glyphs wear the surface's own signal colour: the entry material's metal on the sign-in's plate, the accent on a
   sandbox's wall. */
.phone-glyph {
    color: var(--gold, var(--color-accent));
    background: color-mix(in oklab, currentColor 12%, transparent);
}
</style>
