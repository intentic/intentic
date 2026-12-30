<!-- The sign-in screen. -->
<script setup lang="ts">
import { Button, Card, Notice, ui, vAction } from "@intentic/ui";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useGoogleReturn } from "../../client/auth/googleReturn";
import { useAuth } from "../../client/auth/useAuth";
import type { SignInOptions } from "@intentic/api-contract";
import { useBrowserHandoff } from "./browserHandoff";
import EmailCodeSignIn from "./EmailCodeSignIn.vue";
import EntryHeadline from "./entry/EntryHeadline.vue";
import EntryOr from "./entry/EntryOr.vue";
import EntryScreen from "./entry/EntryScreen.vue";
import EntrySteps from "./entry/EntrySteps.vue";
import PhoneSignIn from "./phone/PhoneSignIn.vue";
import LoginAccounts from "./LoginAccounts.vue";
import { useLoginAccounts } from "./loginAccounts";
import { hasFedCm, useGooglePress } from "./googlePress";
import { GOOGLE_ONLY, readSignInOptions } from "./signInOptions";
import { onOsScreen } from "../../app/environments/osScreen";
import { waysInHere } from "../../client/auth/waysIn";
import { useGoogleIdentity } from "../../client/auth/useGoogleIdentity";
import { desktopVersion, openThisComputer } from "../../app/environments/desktop";
import { inIntenticBrowser } from "../../app/environments/presence/intenticBrowser";
import { desktopInstaller } from "../../app/environments/desktopDownloads";
import { inNativeShell } from "../../workbench/window/capacitor";
import { toTop } from "../../lib/routes/links";
import { returnPath } from "../../lib/routes/signIn";
import { messageOr } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";

const t = useT();

const { signInWithGoogle, signInWithGoogleCredential } = useAuth();
const { getIdToken, renderButton, refusedCredentials } = useGoogleIdentity();
const router = useRouter();
const route = useRoute();

// Where the guard sent this visitor; sanitized as both a router push and an OAuth callback (lib/routes/signIn.ts).
const destination = computed(() => returnPath(route.query[`returnTo`]));
// Signing in on the way to a cloud sandbox: the cloud entry (router/hostedEntry.ts), or Home's ask with a machine of ours.
const hosted = computed(() => {
    const [path = ``, search = ``] = destination.value.split(`?`, 2);
    return path === toTop(`startHosted`) || new URLSearchParams(search).get(`machine`) === `hosted`;
});
// Adding an account beside the one signed in, or continuing as one still signed in here (loginAccounts.ts).
const accounts = useLoginAccounts(destination);
const { asked: addAsked, adding, remaining } = accounts;

// True in the desktop webview, where Google can't run; sign-in there hands off to the real browser instead.
const desktop = computed(() => desktopVersion() !== undefined);
// A window whose mail links open somewhere else (the desktop webview, the iOS shell): the emailed code runs in place,
// typed rather than followed, so it needs no hand-off at all.
const inApp = computed(() => desktop.value || inNativeShell());

// Which ways in this platform offers; Google alone until it says, which is what every platform before email offered. On
// Intentic OS's screen, which has no browser to finish Google in, Google through the reader's phone and the emailed code
// (client/auth/waysIn.ts).
const offered = ref<SignInOptions>(GOOGLE_ONLY);
onMounted(async () => {
    offered.value = await readSignInOptions();
});
const options = computed(() => waysInHere(offered.value, onOsScreen()));

// Mirrors the site's 'Getting started' band, in order; the current step makes this a rail, not a list.
// The third step must match `desktopInstaller()`, the same call the setup page uses, so the two screens agree.
// Titles only: a station on a rail names where you are, and the sentences under them cost this screen the
// height that put a scrollbar on the desktop window. Inside the installed app the third is behind the reader already,
// so it is not offered as the step still to come.
const install = desktopInstaller();
const steps = computed<readonly string[]>(() => {
    const signIn = options.value.email ? t(`auth.login.stepSignInAnyWay`) : t(`auth.login.stepSignIn`);
    // A cloud sandbox is made by itself after the sign-in (setup/add/firstCloud.ts); what is left to do is bring a plan.
    if (hosted.value) {
        return [signIn, t(`hostedStart.connectPlan`), t(`hostedStart.firstTask`)];
    }
    return desktop.value
        ? [signIn, t(`auth.login.stepSandboxWaiting`)]
        : [signIn, t(`auth.login.stepSandboxWaiting`), install === undefined ? t(`auth.login.stepPasteCommand`) : t(`auth.login.stepInstallApp`)];
});

// Mints one Google credential and spends it on both the platform and the sandbox, removing the second ask; the
// credential the sandbox gets is unchanged. The road around it is offered unconditionally because one failure mode (a
// button that renders but can't be clicked) is invisible from here; a press that went nowhere is seen only afterwards.
const googleButton = ref<HTMLElement>();
// Whether Google's button shows; true so the container exists to render into, false once refused or rejected.
const googleReady = ref(true);
// Said from the first frame to a reader Google's own page sent back without a sign-in.
const error = ref<string | undefined>(useGoogleReturn());

// A press on Google's button that comes back with no answer (googlePress.ts).
const press = useGooglePress(googleButton, `login`);
// No FedCM: Google's button opens a pop-up that can fail without a word, so the road around it is a real button from
// the first frame here, not the small print under it.
const popupOnly = !hasFedCm();
// Google answered and the answer was refused (most often a clock set wrong, which puts a fresh token past its expiry).
// The button still waits for a press, but the reader is told why that one did not sign in, and given the road that does
// not depend on this machine's clock.
const refused = ref(false);
watch(refusedCredentials, () => {
    refused.value = true;
    press.answered();
});
// What the page says once Google's button has failed in front of the reader; undefined while it has not.
const stallNote = computed(() =>
    refused.value ? t(`auth.words.googleAnswerRefused`) : press.stalled.value ? t(`auth.words.googleDidntComeBack`) : undefined,
);

// The desktop window's wait for the browser (browserHandoff.ts), drawn in the button's place.
const handoff = useBrowserHandoff();
const handoffWaiting = handoff.waiting;

const redirectSignIn = async (): Promise<void> => {
    if (desktop.value) {
        handoff.start(destination.value);
        return;
    }
    error.value = undefined;
    try {
        await (addAsked.value ? signInWithGoogle(destination.value, { chooseAccount: true }) : signInWithGoogle(destination.value));
    } catch (refusal) {
        error.value = messageOr(refusal, t(`auth.useAuth.googleUnreachable`));
    }
};

// Started on mount so a click has something to resolve, and a returning user needs none at all (Google's silent
// re-auth). Only fires for someone who's signed in this way before; a first-time visitor still sees the visible
// button and consent line.
// Both roads REPLACE this page with the destination, never push: left in the history, Back (or a dialog closing with
// Back, as Home's new-sandbox dialog does) returned here, where the silent re-auth signed in again and pushed the same
// destination, so `/home?add=sandbox` reopened its dialog every time it was closed (2026-10-27).
const signInWithCredential = async (): Promise<void> => {
    // The mechanism refuses this window anyway; skip loading Google's script where it can never be used.
    if (desktop.value) {
        return;
    }
    try {
        // `gate: false`: this page's own button is the gate; the shared overlay would be a second one.
        // Adding an account: Google is asked which one, and what it answers is not kept as the signed-in account's.
        const idToken = await getIdToken(addAsked.value ? { gate: false, forAnotherAccount: true } : { gate: false });
        if (idToken === undefined) {
            return; // Dismissed, or Google unavailable; the fallback is already on screen.
        }
        // Google answered: stop timing the press. Counted as a sign-in only once the platform has taken it.
        press.answered();
        await (addAsked.value ? signInWithGoogleCredential(idToken, { adding: true }) : signInWithGoogleCredential(idToken));
        press.completed();
        await accounts.arrive();
    } catch {
        // The platform can refuse a token Google actually signed (no endpoint, client-id mismatch); the redirect
        // doesn't
        // depend on it, so offer that instead of a dead end. The credential stays cached, since the sandbox may accept
        // what the platform just refused.
        googleReady.value = false;
        error.value = t(`auth.login.signInDidntFinish`);
    }
};

onMounted(() => void signInWithCredential());

// Always rendered in light theme, never following the app's scheme: in a dark look, a light button is the one object
// needing the visitor's attention.
watch(
    googleButton,
    async () => {
        if (googleButton.value === undefined) {
            return;
        }
        googleReady.value = await renderButton(googleButton.value, false);
    },
    { flush: `post` },
);
</script>

<template>
    <EntryScreen>
        <!-- The way back: this screen is outside the shell and its sandbox switcher, and the desktop app's window has no frame of
             its own, so without this the only way off it is a sign-in. -->
        <template #corner>
            <Button v-if="adding" :label="t(`auth.accounts.addBack`, { email: adding.email })" tier="quiet" size="small" data-test="add-back" @click="accounts.back">
                <template #icon><Icon name="arrow-left" /></template>
            </Button>
            <Button v-else-if="desktop && !inIntenticBrowser()" :label="t(`shared.backToThisComputer`)" tier="quiet" size="small" @click="openThisComputer()">
                <template #icon><Icon name="arrow-left" /></template>
            </Button>
        </template>

        <EntryHeadline v-if="adding" :beats="[t(`auth.accounts.addTitle`)]" data-test="add-title" />
        <EntryHeadline v-else :beats="[t(`ui.action.signIn`), hosted ? t(`hostedStart.loginTitle`) : t(`auth.login.buildAgents`)]" />
        <p class="mt-3 max-w-[40ch] text-balance text-base text-muted">
            <template v-if="adding">{{ t(`auth.accounts.addDetail`, { email: adding.email }) }}</template>
            <template v-else>{{ hosted ? t(`hostedStart.loginDetail`) : t(`auth.login.sharedAgents`) }}</template>
        </p>

        <Card class="mt-7 w-full p-6">
            <LoginAccounts v-if="!addAsked" :accounts="remaining" :failure="accounts.failure.value" class="mb-4" @continue="accounts.continueWith" />

            <!-- A live region standing from the first frame, so a note that appears in it is read out, not just drawn. -->
            <div role="status">
                <Notice v-if="error ?? stallNote" tone="warning" class="mb-4 text-left">{{ error ?? stallNote }}</Notice>
            </div>

            <!-- Google's button also supplies the sandbox credential, one sign-in for both. Left out only on a platform
                 that says it offers no Google sign-in at all. -->
            <template v-if="options.google">
                <!-- Google draws its button to the scheme it finds, and this one is always the light one. The slot is full
                     width, or it is 0px wide until Google renders something inside it. -->
                <div v-show="googleReady" class="scheme-light">
                    <div ref="googleButton" class="flex w-full justify-center" data-google-button></div>
                </div>

                <!-- The desktop app after the press: the sign-in is in the browser now, and this window says so until it returns. -->
                <div v-if="desktop && handoffWaiting" class="flex flex-col gap-2" role="status">
                    <p class="text-base font-semibold text-content">{{ t(`auth.words.finishInBrowser`) }}</p>
                    <p class="text-sm text-muted">{{ t(`auth.words.finishInBrowserDetail`) }}</p>
                    <Button :label="t(`auth.words.openBrowserAgain`)" tier="boring" class="mt-2 w-full justify-center" @click="handoff.start(destination)">
                        <template #icon><Icon name="google" /></template>
                    </Button>
                    <Button :label="t(`ui.action.cancel`)" tier="quiet" class="w-full justify-center" @click="handoff.cancel" />
                </div>

                <!-- Shown only when Google's embedded button could not render. -->
                <Button
                    v-else-if="!googleReady"
                    tier="accent"
                    :label="desktop ? t(`auth.words.continueGoogleInBrowser`) : t(`auth.words.continueGoogle`)"
                    class="w-full justify-center"
                    @click="redirectSignIn"
                >
                    <template #icon><Icon name="google" /></template>
                </Button>

                <!-- The road around Google's button as a real button: the page's primary action once that button has failed
                     in front of the reader, and a secondary one from the start where it can only open a pop-up. -->
                <Button
                    v-else-if="!desktop && (stallNote || popupOnly)"
                    :label="t(`auth.words.continueOnGooglesPage`)"
                    :tier="stallNote ? `accent` : `boring`"
                    class="mt-3 w-full justify-center"
                    @click="redirectSignIn"
                >
                    <template #icon><Icon name="google" /></template>
                </Button>

                <!-- Embedded-button failures are handled by the direct login path. -->
                <button v-else-if="googleReady && !desktop" type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `mx-auto mt-3`)" v-action="redirectSignIn">
                    {{ t(`auth.words.troubleSigningInUse`) }}
                </button>
            </template>

            <!-- Intentic OS's screen, which has no browser: Google on the reader's phone, which this screen follows. An
                 account being added is not: the phone's hand-off signs this window in, it does not add a second one. -->
            <PhoneSignIn v-if="options.phone && !addAsked" :destination="destination" />

            <!-- The second way in, under Google's: a code mailed to any address. Inside the app it runs in place (the
                 code is typed), so it stays while Google's sign-in waits in the browser. -->
            <template v-if="options.email">
                <EntryOr v-if="options.google || (options.phone && !addAsked)" />
                <EmailCodeSignIn
                    surface="login"
                    :in-app="inApp"
                    :google-offered="options.google"
                    :adding="addAsked"
                    :return-to="destination"
                    :for-cloud="hosted"
                    @signed-in="accounts.arrive"
                />
            </template>

            <p class="mt-5 text-pretty text-xs text-subtle [&_a]:underline [&_a:hover]:text-content">
                {{ t(`auth.login.weKeepEmailAddress`) }}
                <!-- Named separately from Terms since breaching it can destroy a hosted machine without notice. -->
                <a href="https://intentic.dev/terms/" target="_blank" rel="noopener">{{ t(`auth.login.terms`) }}</a
                >, <a href="https://intentic.dev/acceptable-use/" target="_blank" rel="noopener">{{ t(`auth.login.acceptableUsePolicy`) }}</a>
                {{ t(`auth.login.and`) }}
                <a href="https://intentic.dev/privacy/" target="_blank" rel="noopener">{{ t(`auth.login.privacyPolicy`) }}</a
                >.
            </p>
        </Card>

        <!-- Not while adding an account: the reader is past the first steps, with an account already here. -->
        <EntrySteps v-if="!adding" :steps="steps" :at="0" :aria-label="desktop ? t(`auth.login.twoStepsToFirst`) : t(`auth.login.threeStepsToFirst`)" />
    </EntryScreen>
</template>
