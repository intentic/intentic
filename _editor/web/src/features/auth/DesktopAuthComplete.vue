<!-- Where the browser's handoff lands, inside the app: /login's screen at the size of a two-second wait. -->
<script setup lang="ts">
import { Button, Card, Notice, type NoticeModel } from "@intentic/ui";
import { onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { tellSignedInOnThisComputer } from "../../app/environments/desktop";
import { useT } from "@intentic/ui/i18n";
import { toTop } from "../../lib/routes/links";
import { takeBrowserHandoffDestination } from "./browserHandoff";
import EntryScreen from "./entry/EntryScreen.vue";
import EntryWait from "./entry/EntryWait.vue";
import { readDesktopHandoff, redeemDesktopHandoff } from "./redeemHandoff";

// The hand-off's landing in a workspace page that had nothing on screen yet: a sign-in begun on This computer before the
// workspace was ever opened, which the app loads out of sight to redeem it (auth.rs), so the reader stays on This
// computer. A page already showing a view takes it there instead, in the sign-in dialog (signInDialog.ts
// `arriveInPlace`); the redemption is the same (redeemHandoff.ts). Done, the page tells the app (a folder waiting on the
// account carries on) and goes to its own first screen, Home, where it waits until the reader opens it.
// This link cannot be retried after failure: sign in again rather than reload.

const t = useT();

const route = useRoute();
const router = useRouter();

const error = ref<NoticeModel | undefined>(undefined);

const complete = async (): Promise<void> => {
    const taken = readDesktopHandoff(route.query);
    error.value = await redeemDesktopHandoff(taken);
    if (error.value !== undefined || taken === undefined) {
        return;
    }
    const destination = takeBrowserHandoffDestination();
    if (taken.backToFolder) {
        tellSignedInOnThisComputer();
    }
    await router.replace(taken.backToFolder ? `/` : destination);
};

onMounted(() => void complete());
</script>

<template>
    <EntryScreen>
        <!-- No card while it works: nothing is being asked, so there is nothing to put one round. -->
        <EntryWait v-if="error === undefined">{{ t(`auth.desktopAuthComplete.signingIn`) }}</EntryWait>

        <!-- A failure is terminal for this link, so the card comes up around the one thing left to do. -->
        <Card v-else class="flex w-full flex-col p-6">
            <Notice :of="error" class="text-left" />
            <Button
                :label="t(`auth.desktopAuthComplete.backToSignIn`)"
                tier="accent"
                class="mt-4 self-center"
                @click="void router.replace(toTop(`login`))"
            />
        </Card>
    </EntryScreen>
</template>
