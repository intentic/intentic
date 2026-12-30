<!-- The desktop app's sign-in seen from the browser; wears /login's screen, being the same door. -->
<script setup lang="ts">
import { Button, Card, Notice, type NoticeModel, ui, vAction } from "@intentic/ui";
import { noticeFrom, noticeOf } from "@intentic/ui/async";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { idTokenClaims } from "../../client/auth/googleToken";
import { hasFedCm, useGooglePress } from "./googlePress";
import { countHandoffSent, handoffSpent, markHandoffSpent } from "./handoffSpent";
import { apiClient } from "../../lib/useApi";
import { useGoogleReturn } from "../../client/auth/googleReturn";
import { useAuth } from "../../client/auth/useAuth";
import { emailOnly } from "../../client/auth/signInMethods";
import { useGoogleIdentity } from "../../client/auth/useGoogleIdentity";
import { useOtherWays } from "./desktopOtherWays";
import EntryHeadline from "./entry/EntryHeadline.vue";
import EntryScreen from "./entry/EntryScreen.vue";
import EntrySteps from "./entry/EntrySteps.vue";
import EntryWait from "./entry/EntryWait.vue";
import { openedOnPhone } from "./phone/phoneLink";
import { desktopAuthLinkParts } from "./redeemHandoff";
import { desktopAuthLink, signInThroughBrowser } from "../../app/environments/desktop";
import { arrivingProfile } from "../../app/useProfile";
import { useT } from "@intentic/ui/i18n";

// Runs in the user's real browser, not the app's webview (Google refuses OAuth there; see environments/desktop.ts).
// Session handling is this page's own job, not a route guard's: bouncing a signed-out window to /login would sign
// in the wrong browser while the app that asked stays stuck. Only the handoff row's id crosses to the app, never
// the credentials; `state` is the app's nonce, echoed back to match.
//
// TWO CREDENTIALS CROSS HERE AND THEY HAVE TO NAME ONE PERSON: a one-time token for this browser's Intentic session,
// and a Google ID token minted beside it. The app shows the first and the sandbox daemon trusts the second, so a row
// carrying two identities hands the app a sandbox it can never open — and no screen in the app can say why, since each
// half looks right on its own. That is what `agreed` below refuses. An account with no Google sign-in sends the first
// alone: the app's webview asks the platform for identity assertions with the session it gives it, and no Google
// token is minted at all (an email account has no Google account to mint one for).

const t = useT();

const route = useRoute();
const { user, refresh, signInWithGoogleCredential } = useAuth();
const { getIdToken, renderButton, adoptIdToken, refusedCredentials, cancelSignIn } = useGoogleIdentity();

// Said from the first frame to a reader Google's own page sent back without a sign-in, in place of the hand-off that
// would start by itself: it would only put the same button up again.
const googleSaid = useGoogleReturn();
const error = ref<NoticeModel | undefined>(googleSaid === undefined ? undefined : noticeOf(googleSaid, { tone: `warning` }));
const working = ref(false);
// Which wait the user is in; only `signin` (Google) can need a click, so only then does the button show.
const stage = ref<`checking` | `signin` | `handing` | `done`>(`checking`);
// Opened again after its hand-off finished (a restored tab): done, with nothing to redo (handoffSpent.ts).
const spent = ref(false);
// On the reader's phone, from Intentic OS's code: no link back, and the words name that computer (phone/phoneLink.ts).
const onPhone = openedOnPhone(route.query);

// The app's press said "not that account" (`intentic://signin?switch=1`), so every road that answers without asking
// is refused here and Google's chooser is what this page puts up. The fork below turns it on too.
const picking = ref(route.query[`switch`] === `1`);
const { emailOffered, emailSignInLink, useGooglesOwnPage } = useOtherWays({
    picking,
    failed: (err) => void (error.value = noticeFrom(err, t(`auth.useAuth.googleUnreachable`))),
});

// The pair that would not name one person, held for the reader to settle rather than handed over.
const disagreement = ref<{ readonly google: string; readonly intentic: string; readonly idToken: string } | undefined>(undefined);

// Whose credential is crossing, once one is in hand — the Google account, which is the half the sandbox verifies.
// Before that there is only this browser's Intentic account to name.
const googleEmail = ref<string | undefined>(undefined);
const handingEmail = computed(() => googleEmail.value ?? user.value?.email);

const googleButton = ref<HTMLElement>();

// A press on Google's button that came back with no answer (googlePress.ts), told apart here as on /login: this page is
// the same door, and a pop-up nothing answers leaves it looking just as dead.
const press = useGooglePress(googleButton, `desktop-auth`);
// A credential Google gave this page that has not reached the app yet: the sign-in counts (press.completed) once its
// hand-off goes through, which for someone else's account is only after the reader takes it.
let mintedUnhanded = false;
// No FedCM: Google's button can only open a pop-up, so Google's own page is a real button from the start.
const popupOnly = !hasFedCm();
// Google's answer was refused (a clock set wrong puts a fresh token past its expiry). The mint keeps waiting on the
// button, so this is said beside it rather than as the failure box, which would take the button away from a mint
// still waiting on it.
const refused = ref(false);
watch(refusedCredentials, () => {
    refused.value = true;
    press.answered();
});
const stallNotice = computed<NoticeModel | undefined>(() =>
    refused.value
        ? noticeOf(t(`auth.words.googleAnswerRefused`), { tone: `warning` })
        : press.stalled.value
          ? noticeOf(t(`auth.words.googleDidntComeBack`), { tone: `warning` })
          : undefined,
);

// Minimum life left to hand over a token; Google's last about an hour, most of which this asks for.
const HANDOFF_USABLE_FOR_MS = 45 * 60 * 1000;

// Tried first when there's a session, avoiding a redundant Google consent. Re-checks expiry since the token leaves
// for a process that may not spend it soon; too-close-to-expiring counts as nothing held, and a live pull is
// cached for this browser too.
const platformHeldToken = async (): Promise<string | undefined> => {
    try {
        const { idToken } = await apiClient.desktop.googleIdToken();
        if (idToken === undefined || idToken === ``) {
            return undefined;
        }
        const claims = idTokenClaims(idToken);
        if (claims === undefined || Date.now() >= claims.expiresAt - HANDOFF_USABLE_FOR_MS) {
            return undefined;
        }
        adoptIdToken(idToken);
        return idToken;
    } catch {
        // An older or self-hosted platform without this route isn't an error, just one that holds nothing.
        return undefined;
    }
};

// Checked first: a sessionless call gets a 401, tearing down the signed-in runtime and cancelling the Google mint
// the router started. An unreachable platform also answers false, since nothing further can work anyway.
const platformSession = async (): Promise<boolean> => {
    if (user.value !== null) {
        return true;
    }
    try {
        return (await refresh()) !== null;
    } catch {
        return false;
    }
};

// Whether this credential may cross as this browser's own sign-in. A browser with no Intentic session takes the
// credential as one (the trade the login screen makes), equal addresses hand over, and anything else stops at the
// fork: the app has no way to reconcile two people, and shipping both is what made "Switch Google account" loop.
const agreed = async (idToken: string, session: boolean): Promise<boolean> => {
    const google = idTokenClaims(idToken)?.email;
    if (google === undefined) {
        error.value = noticeOf(t(`auth.desktopAuth.googleAnswerUnreadable`));
        return false;
    }
    googleEmail.value = google;
    const intentic = session ? user.value?.email : undefined;
    if (intentic === undefined) {
        stage.value = `handing`;
        await signInWithGoogleCredential(idToken);
        return true;
    }
    if (intentic.toLowerCase() === google.toLowerCase()) {
        return true;
    }
    disagreement.value = { google, intentic, idToken };
    return false;
};

const linkParts = () => desktopAuthLinkParts(route.query);

const hand = async (): Promise<void> => {
    const link = linkParts();
    if (link === undefined) {
        error.value = noticeOf(t(`auth.desktopAuth.linkMissingValue`));
        return;
    }
    // Parks the credential for one pickup; the app receives only the row's id, never the credential itself. Without a
    // Google token for an account that has none: the session alone crosses.
    const deliver = async (idToken: string | undefined): Promise<void> => {
        stage.value = `handing`;
        const { handoff } = await apiClient.desktop.handoff(idToken === undefined ? { challenge: link.challenge } : { idToken, challenge: link.challenge });
        stage.value = `done`;
        markHandoffSpent(link.state);
        countHandoffSent();
        if (!onPhone) {
            globalThis.location.href = desktopAuthLink(handoff, link.state, arrivingProfile());
        }
    };
    working.value = true;
    error.value = undefined;
    disagreement.value = undefined;
    stage.value = `checking`;
    try {
        const session = await platformSession();
        // An account with no Google sign-in: nothing to mint and nothing to agree, so the mint the router started on
        // arrival is called off and the session crosses alone. Not on a switch: that session is the account being left, and
        // "Add another account" answered with it, over and over (2026-12-24).
        if (session && !picking.value && emailOnly(user.value?.signInMethods)) {
            cancelSignIn();
            await deliver(undefined);
            return;
        }
        // Skipped on a switch: the platform's own token names the account being rejected, and it would answer
        // before the reader was asked anything.
        let idToken = session && !picking.value ? await platformHeldToken() : undefined;
        if (idToken === undefined) {
            stage.value = `signin`;
            // `gate: false`: this page's own button is already up, so the shared overlay is redundant; a silent re-auth
            // attempt races it. `usableFor`: the token leaves for the app, which may be a whole setup away from having a
            // daemon to spend it on, so a nearly-expired one is re-minted here instead. `pick`: no silent attempt at
            // all, so Google's chooser is the only road to a credential.
            idToken = await getIdToken({ gate: false, usableFor: HANDOFF_USABLE_FOR_MS, pick: picking.value });
            press.answered();
            mintedUnhanded ||= idToken !== undefined;
        }
        if (idToken === undefined) {
            error.value = noticeOf(t(`auth.desktopAuth.needsGoogleSignIn`));
            return;
        }
        // A refusal inside (client-id mismatch, no endpoint) falls to the catch below, which offers Google's own page.
        if (await agreed(idToken, session)) {
            await deliver(idToken);
            if (mintedUnhanded) { mintedUnhanded = false; press.completed(); }
        }
    } catch (err) {
        error.value = noticeFrom(err, t(`auth.desktopAuth.couldntFinishInApp`));
    } finally {
        working.value = false;
    }
};

// The fork's first road: this browser's Intentic account becomes the Google account that answered — the same trade
// the login screen makes — after which the ordinary road has one person to hand over.
const continueAsGoogle = async (): Promise<void> => {
    const pair = disagreement.value;
    if (pair === undefined) {
        return;
    }
    working.value = true;
    stage.value = `handing`;
    try {
        await signInWithGoogleCredential(pair.idToken);
    } catch (err) {
        error.value = noticeFrom(err, t(`auth.desktopAuth.couldntSignInAs`, { email: pair.google }));
        return;
    } finally {
        working.value = false;
    }
    picking.value = false;
    disagreement.value = undefined;
    await hand();
};

// The fork's other road, and what the app's own "Switch Google account" asks for: Google is asked again with
// auto-select off, so its chooser lists every account signed in here instead of re-answering with one.
const pickAnother = async (): Promise<void> => {
    picking.value = true;
    disagreement.value = undefined;
    googleEmail.value = undefined;
    await hand();
};

// Shown from the first frame rather than after a timer; the silent attempt is often blocked (a suppressed FedCM
// prompt), and this is the only thing that can then end the wait. A render refusal means this is running in the
// desktop webview, so the fallback opens the real browser instead — carrying the same switch intent this page has.
const googleReady = ref(true);
const openInBrowser = (): void => signInThroughBrowser({ pickAccount: picking.value });

// A beat the reader has to answer before it can move: a failure, or the two accounts disagreeing.
const stalled = computed(() => error.value !== undefined || disagreement.value !== undefined);

// Always rendered in light theme, never following the app's scheme, for /login's reason: this screen has one
// near-black ground, and a light button is the only light-on-dark object needing the visitor's attention.
watch(
    [stage, googleButton],
    async () => {
        if (stage.value === `signin` && googleButton.value) {
            googleReady.value = await renderButton(googleButton.value, false);
        }
    },
    { flush: `post`, immediate: true },
);

// Automatic: reaching this page already means the app's button was pressed; asking again would be redundant. Unless
// this very hand-off already finished here: then the tab is a restored one, and the app stopped waiting long ago.
onMounted(() => {
    const link = linkParts();
    if (link !== undefined && handoffSpent(link.state)) {
        spent.value = true;
        stage.value = `done`;
        return;
    }
    if (googleSaid !== undefined) {
        return;
    }
    void hand();
});

// The three waits, in the order they happen. A beat the flow SKIPPED counts as reached: the platform already holding the
// credential satisfies Google's beat without asking.
const BEATS = [`checking`, `signin`, `handing`] as const;
const reached = computed(() => (stage.value === `done` ? BEATS.length : BEATS.indexOf(stage.value)));
const beats = computed(() => [t(`auth.desktopAuth.beatCheckBrowser`), t(`auth.desktopAuth.beatConfirmGoogle`), t(`auth.desktopAuth.beatHandOver`)]);
</script>

<template>
    <EntryScreen>
        <!-- Turns over on arrival: the same two beats end the sentence the page opened with. -->
        <EntryHeadline
            :beats="
                stage === `done` && !error
                    ? [t(`auth.desktopAuth.signedIn`), onPhone ? t(`auth.desktopAuth.backToComputer`) : t(`auth.desktopAuth.backToApp`)]
                    : [t(`auth.desktopAuth.finishHere`), onPhone ? t(`auth.desktopAuth.computerWaiting`) : t(`auth.desktopAuth.appWaiting`)]
            "
        >
            <!-- The reason this tab exists. -->
            <template v-if="stage !== `done` || error" #default>
                {{ onPhone ? t(`auth.desktopAuth.phoneSignsInComputer`) : t(`auth.desktopAuth.appCantShowGoogles`) }}
            </template>
        </EntryHeadline>

        <!-- Whichever single thing this moment asks of the reader. -->
        <Card class="mt-7 flex w-full flex-col p-6">
            <!-- The account actually crossing, which is the Google one as soon as there is a credential: naming the
                 Intentic account here while another Google account's token shipped is what made the mismatch in the
                 app unreadable. Held back while the two disagree, since the fork below names them both. -->
            <p v-if="handingEmail && !disagreement" class="mb-5 flex flex-col gap-0.5">
                <span class="text-xs text-subtle">{{ t(`auth.desktopAuth.signingIn`) }}</span>
                <span class="text-sm font-medium text-content wrap-anywhere">{{ handingEmail }}</span>
            </p>

            <template v-if="error">
                <Notice :of="error" class="text-left" />
                <div class="mt-4 flex flex-wrap items-center justify-center gap-3">
                    <Button :label="t(`ui.action.tryAgain`)" tier="accent" :loading="working" @click="hand" />
                </div>
                <!-- Offered with the retry, since retrying alone repeats what just failed (often the platform refusing the token). -->
                <button type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `mx-auto mt-3`)" v-action="useGooglesOwnPage">{{ t(`auth.desktopAuth.useGooglesOwnPage`) }}</button>
            </template>

            <!-- THE PAIR THAT WOULD NOT NAME ONE PERSON. Handing it over is what put the app in front of a sandbox
                 it could never open, with no screen able to say why; so both names are shown and the reader says
                 which of them this is. -->
            <template v-else-if="disagreement">
                <p class="text-pretty text-sm text-muted">{{ t(`auth.desktopAuth.twoAccountsHere`) }}</p>
                <dl class="my-4 flex flex-col gap-3 text-left">
                    <div>
                        <dt class="text-xs text-subtle">{{ t(`auth.desktopAuth.googleAccount`) }}</dt>
                        <dd class="text-sm text-content wrap-anywhere">{{ disagreement.google }}</dd>
                    </div>
                    <div>
                        <dt class="text-xs text-subtle">{{ t(`auth.desktopAuth.intenticAccount`) }}</dt>
                        <dd class="text-sm text-content wrap-anywhere">{{ disagreement.intentic }}</dd>
                    </div>
                </dl>
                <p class="mt-1.5 text-pretty text-xs text-subtle">{{ t(`auth.desktopAuth.sandboxOpensForGoogle`) }}</p>
                <div class="mt-4 flex flex-wrap items-center justify-center gap-3">
                    <Button
                        :label="t(`auth.desktopAuth.continueAs`, { email: disagreement.google })"
                        class="w-full justify-center"
                        :loading="working" tier="accent"
                        @click="continueAsGoogle"
                    />
                    <Button
                        :label="t(`auth.desktopAuth.useDifferentGoogle`)"
                        tier="boring"
                        class="w-full justify-center"
                        :disabled="working"
                        @click="pickAnother"
                    />
                </div>
            </template>

            <!-- The ring is this page's one moving part: it turns while the handoff runs and closes when it lands. -->
            <template v-else-if="stage === `done`">
                <EntryWait done>{{ spent ? t(`auth.desktopAuth.alreadyHandedOver`) : t(`auth.desktopAuth.closeTab`) }}</EntryWait>
                <p class="mt-1.5 text-pretty text-xs text-subtle">{{ onPhone ? t(`auth.desktopAuth.computerDidntSignIn`) : t(`auth.desktopAuth.appDidntComeForward`) }}</p><!-- spent too: Chrome may have refused its link without a click -->
                <div class="mt-4 flex flex-wrap items-center justify-center gap-3">
                    <Button :label="t(`auth.words.sendItAgain`)" tier="boring" :loading="working" @click="hand" />
                </div>
            </template>

            <template v-else-if="stage === `checking` || stage === `handing`">
                <EntryWait>{{ stage === `handing` ? t(`auth.desktopAuth.handingSignInTo`) : t(`auth.desktopAuth.checkingWhatBrowserAlready`) }}</EntryWait>
            </template>

            <!-- Google may resolve this silently, or need this button; it's on screen from the start either way. -->
            <template v-else>
                <p class="text-pretty text-sm text-muted">
                    <template v-if="!googleReady">{{ t(`auth.desktopAuth.pageToRunIn`) }}</template>
                    <!-- A switch press: the button is the whole of this beat, since nothing here may answer silently. -->
                    <template v-else-if="picking">{{ t(`auth.desktopAuth.pickAccountForSandbox`) }}</template>
                    <template v-else>{{ t(`auth.desktopAuth.continueGoogleAppTakes`) }}</template>
                </p>
                <div v-show="googleReady" class="mt-4 scheme-light">
                    <div ref="googleButton" class="flex w-full justify-center" data-google-button></div>
                </div>
                <div v-if="!googleReady" class="mt-4 flex flex-wrap items-center justify-center gap-3">
                    <Button tier="accent" :label="t(`auth.desktopAuth.openInBrowser`)" class="w-full justify-center" @click="openInBrowser">
                        <template #icon><Icon name="external-link" /></template>
                    </Button>
                </div>
                <template v-else>
                    <!-- Google's button failed in front of the reader: said, and its road around promoted to the primary action. -->
                    <Notice v-if="stallNotice" :of="stallNotice" class="mt-4 text-left" />
                    <div v-if="stallNotice || popupOnly" class="mt-4 flex flex-wrap items-center justify-center gap-3">
                        <Button
                            :label="t(`auth.words.continueOnGooglesPage`)"
                            :tier="stallNotice ? `accent` : `boring`"
                            class="w-full justify-center"
                            @click="useGooglesOwnPage"
                        >
                            <template #icon><Icon name="google" /></template>
                        </Button>
                    </div>
                    <!-- The escape is always rendered because blocked frames are indistinguishable. -->
                    <button v-else type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `mx-auto mt-3`)" v-action="useGooglesOwnPage">
                        {{ t(`auth.words.troubleSigningInUse`) }}
                    </button>
                </template>
                <!-- No Google account for this sign-in: an emailed code on /login, which brings the reader back here. -->
                <a v-if="emailOffered" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `mx-auto mt-3`)" :href="emailSignInLink">{{ t(`auth.desktopAuth.useEmailCode`) }}</a>
            </template>
        </Card>

        <EntrySteps :steps="beats" :at="reached" :stalled="stalled" />
    </EntryScreen>
</template>
