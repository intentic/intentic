<!-- The desktop app's sign-in, over the view the reader is on (signInDialog.ts says when and why): /login's own door, cut
     down to a dialog. Scanned, not read (2026-12-05, the owner: "people don't read, they scan"): a title, the two ways in,
     and one line of small print. -->
<script setup lang="ts">
import type { SignInOptions } from "@intentic/api-contract";
import { AppBrand, Button, Divider, Modal, Notice, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, shallowRef, useId, watch } from "vue";
import { useBrowserHandoff } from "./browserHandoff";
import EmailCodeSignIn from "./EmailCodeSignIn.vue";
import EntryTerms from "./entry/EntryTerms.vue";
import EntryTrail from "./entry/EntryTrail.vue";
import EntryWait from "./entry/EntryWait.vue";
import PhoneSignIn from "./phone/PhoneSignIn.vue";
import { dismissSignIn, signedIn, signInAsk } from "./signInDialog";
import { GOOGLE_ONLY, readSignInOptions } from "./signInOptions";
import { onOsScreen } from "../../app/environments/osScreen";
import { waysInHere } from "../../client/auth/waysIn";

const t = useT();

// What is drawn, kept as it was while the dialog closes.
const ask = shallowRef(signInAsk.value);
const arriving = computed(() => ask.value?.stage.kind === `arriving`);
const notice = computed(() => (ask.value?.stage.kind === `choose` ? ask.value.stage.notice : undefined));
const lapsed = computed(() => ask.value?.reason === `lapsed`);

// Said only when the dialog came up for a reason the reader did not give: a lapse, or a press on something that needs the
// account. A sign-in the reader asked for needs no sentence at all.
const why = computed(() => (lapsed.value ? t(`auth.signInDialog.sessionEnded`) : ask.value?.reason === `needed` ? t(`auth.signInDialog.ledeNeeded`) : undefined));

// Which ways in the platform offers, asked the first time the dialog comes up: Google alone until it says. On Intentic OS's
// screen, which has no browser to finish Google in, Google through the reader's phone and the emailed code, whatever the
// platform says (client/auth/waysIn.ts).
const options = ref<SignInOptions>(GOOGLE_ONLY);
let optionsRead = false;
const readOptions = async (): Promise<void> => {
    optionsRead = true;
    options.value = await readSignInOptions();
};
const ways = computed(() => waysInHere(options.value, onOsScreen()));

// A code is on its way to the reader's mail: the press that brings them back to this window often lands beside the dialog,
// and must not put it away. Its × still does.
const codeSent = ref(false);

watch(
    signInAsk,
    (now) => {
        if (now === undefined) {
            codeSent.value = false;
            return;
        }
        ask.value = now;
        if (!optionsRead) {
            void readOptions();
        }
    },
    { immediate: true },
);

// Google cannot run in the app's webview, so its sign-in goes to the default browser and comes back by itself; until it
// does, the dialog says where it went, and can open it again (browserHandoff.ts).
const handoff = useBrowserHandoff();
const waiting = handoff.waiting;
const waitingLong = handoff.waitingLong;
const continueInBrowser = (): void => {
    const current = ask.value;
    if (current !== undefined) {
        handoff.start(current.returnTo);
    }
};

// The emailed code signed this window in where it stands: on to where the ask was going.
const arrive = async (): Promise<void> => {
    await signedIn(ask.value?.returnTo ?? `/`);
};

const waitId = useId();
</script>

<template>
    <!-- The hand-off coming back is one wait, with nothing to press and nothing to leave: no header, so no ×. -->
    <Modal
        :open="signInAsk !== undefined"
        size="sm"
        :chrome="!arriving"
        :header="lapsed ? t(`auth.signInDialog.signInAgain`) : t(`ui.action.signIn`)"
        :description="why"
        :labelled-by="arriving ? waitId : undefined"
        :dismissable="!arriving && !codeSent"
        @update:open="dismissSignIn"
    >
        <EntryWait v-if="arriving" class="px-6 py-10" data-testid="sign-in-dialog">
            <h2 :id="waitId" class="font-normal">{{ t(`auth.desktopAuthComplete.signingIn`) }}</h2>
        </EntryWait>
        <div v-else class="flex flex-col" data-testid="sign-in-dialog">
            <!-- A live region from the first frame, so a refusal that appears in it is read out. -->
            <div role="status">
                <Notice v-if="notice" :of="notice" class="mb-4" />
            </div>

            <template v-if="ways.google">
                <!-- After the press: the sign-in is in the browser now, and the button's place says so until it returns. A
                     picture first (this window, the way out of it, the browser), then one line, then the one thing to do. -->
                <div v-if="waiting" class="flex flex-col items-center gap-2 text-center" role="status">
                    <EntryTrail glyph="external-link" live>
                        <template #from
                            ><span :class="ui.disc({ size: `xl`, plate: true })"><AppBrand shape="mark" class="text-brand-500!" /></span
                        ></template>
                        <template #to
                            ><span :class="ui.disc({ size: `xl`, plate: true })"><Icon name="google" /></span
                        ></template>
                    </EntryTrail>
                    <p class="text-base font-semibold text-content">{{ t(`auth.signInDialog.waitingTitle`) }}</p>
                    <button type="button" :class="ui.textButton()" @click="continueInBrowser">
                        <Icon name="external-link" />
                        {{ t(`auth.words.openBrowserAgain`) }}
                    </button>
                    <!-- A wait that has run long may never end by itself: the emailed code below is the way on. -->
                    <p v-if="waitingLong && ways.email" class="flex items-center gap-1.5 text-sm text-content" data-testid="sign-in-waiting-long">
                        <Icon name="arrow-down" />
                        {{ t(`auth.signInDialog.waitingLong`) }}
                    </p>
                </div>
                <Button v-else tier="accent" :label="t(`auth.words.continueGoogle`)" class="w-full justify-center" @click="continueInBrowser">
                    <template #icon><Icon name="google" /></template>
                </Button>
            </template>

            <!-- Intentic OS's screen, which has no browser: Google on the reader's phone, which this screen follows. -->
            <PhoneSignIn v-if="ways.phone" :destination="ask?.returnTo ?? `/`" />

            <!-- The second way in: a code mailed to any address, typed here, so it stays while Google waits in the browser. -->
            <template v-if="ways.email">
                <Divider v-if="ways.google || ways.phone" class="my-4" :word="t(`shared.or`)" />
                <EmailCodeSignIn
                    surface="dialog"
                    in-app
                    brief
                    :google-offered="ways.google"
                    :return-to="ask?.returnTo"
                    @code-sent="(sent: boolean) => (codeSent = sent)"
                    @signed-in="arrive"
                />
            </template>

            <EntryTerms brief class="mt-5 text-center" />
        </div>
    </Modal>
</template>
