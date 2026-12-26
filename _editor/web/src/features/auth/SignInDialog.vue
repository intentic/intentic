<!-- The desktop app's sign-in, over the view the reader is on (signInDialog.ts says when and why): /login's own door, cut
     down to the frame, and drawn in the same entry material, so the two read as one place in either light. -->
<script setup lang="ts">
import type { SignInOptions } from "@intentic/api-contract";
import { AppBrand, Button, Notice, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import FocusTrap from "primevue/focustrap";
import { computed, nextTick, ref, useId, watch } from "vue";
import { useBrowserHandoff } from "./browserHandoff";
import EmailCodeSignIn from "./EmailCodeSignIn.vue";
import PhoneSignIn from "./phone/PhoneSignIn.vue";
import { dismissSignIn, signedIn, signInAsk } from "./signInDialog";
import { GOOGLE_ONLY, readSignInOptions } from "./signInOptions";
import { onOsScreen } from "../../app/environments/osScreen";
import { waysInHere } from "../../client/auth/waysIn";

const t = useT();

const ask = signInAsk;
const arriving = computed(() => ask.value?.stage.kind === `arriving`);
const notice = computed(() => (ask.value?.stage.kind === `choose` ? ask.value.stage.notice : undefined));
const lapsed = computed(() => ask.value?.reason === `lapsed`);

// Said only when the dialog came up for a reason the reader did not give: a press on something that needs the account.
// A lapse says itself in the eyebrow and the headline, and a sign-in the reader asked for needs no sentence at all.
const lede = computed(() => (ask.value?.reason === `needed` ? t(`auth.signInDialog.ledeNeeded`) : undefined));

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

const close = (): void => {
    if (!arriving.value) {
        dismissSignIn();
    }
};

const titleId = useId();
const ledeId = useId();
// Tab stays inside while it is up, as in every <Modal>.
const vFocustrap = FocusTrap;
const surface = ref<HTMLElement>();

// The keyboard goes to the dialog as it comes up, and back to what had it when it goes.
let returnFocus: HTMLElement | undefined;
watch(
    () => ask.value !== undefined,
    async (open) => {
        if (open) {
            returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
            if (!optionsRead) {
                // Not waited for: a platform slow to answer left the keyboard on the page behind, Escape and all.
                void readOptions();
            }
            await nextTick();
            surface.value?.focus();
            return;
        }
        returnFocus?.focus();
        returnFocus = undefined;
    },
    { immediate: true },
);
</script>

<template>
    <Teleport to="body">
        <Transition name="sign-in-dialog">
            <!-- Over everything the page has, the app's own dialogs included: a sign-in that stood behind one would wait unseen. -->
            <div
                v-if="ask"
                class="sign-in-scrim ui-scrim fixed inset-0 z-[1150] flex overflow-y-auto p-4 sm:p-6"
                data-testid="sign-in-dialog"
                @keydown.esc.stop="close"
            >
                <section
                    ref="surface"
                    v-focustrap
                    class="entry sign-in entry-frame"
                    :class="{ 'sign-in-arriving': arriving }"
                    role="dialog"
                    aria-modal="true"
                    :aria-labelledby="titleId"
                    :aria-describedby="arriving || lede === undefined ? undefined : ledeId"
                    tabindex="-1"
                >
                    <span class="entry-corner entry-corner-tl"></span>
                    <span class="entry-corner entry-corner-tr"></span>
                    <span class="entry-corner entry-corner-bl"></span>
                    <span class="entry-corner entry-corner-br"></span>
                    <span class="entry-finial" aria-hidden="true"><AppBrand shape="mark" /></span>

                    <!-- The way out, where every dialog keeps it: the reader stays on the view behind (Home's first run, after a
                         lapse). Not while the hand-off is being redeemed, which has nothing to leave. -->
                    <button
                        v-if="!arriving"
                        type="button"
                        :class="ui.iconButton({ size: `lg`, tone: `subtle` }, `sign-in-close`)"
                        :aria-label="t(`ui.action.close`)"
                        @click="close"
                    >
                        <Icon name="times" />
                    </button>

                    <!-- THE HAND-OFF COMING BACK: one wait, with nothing to press. -->
                    <div v-if="arriving" class="arrival" role="status">
                        <div class="entry-seal entry-seal-turning" aria-hidden="true">
                            <span class="entry-seal-ring"></span>
                            <span class="entry-seal-sweep"></span>
                            <AppBrand shape="mark" class="entry-seal-mark" />
                        </div>
                        <h2 :id="titleId" class="arrival-say">{{ t(`auth.desktopAuthComplete.signingIn`) }}</h2>
                    </div>

                    <template v-else>
                        <!-- Scanned, not read (2026-12-05, the owner: "people don't read, they scan"): a headline, the two ways
                             in, and one line of small print. The eyebrow only says a lapse, the one reason the reader did not
                             give, flanked rather than underlined, as on /login. -->
                        <p v-if="lapsed" class="entry-eyebrow eyebrow">
                            <span class="entry-lozenge"></span>
                            <span>{{ t(`auth.signInDialog.sessionEnded`) }}</span>
                            <span class="entry-lozenge"></span>
                        </p>
                        <h2 :id="titleId" class="headline">
                            <span class="entry-display">{{ lapsed ? t(`auth.signInDialog.signInAgain`) : t(`ui.action.signIn`) }}</span
                            ><span class="entry-stop">.</span>
                        </h2>
                        <p v-if="lede" :id="ledeId" class="lede">{{ lede }}</p>

                        <!-- A live region from the first frame, so a refusal that appears in it is read out. -->
                        <div role="status" class="ways w-full">
                            <Notice v-if="notice" :of="notice" class="mb-4 rounded-none text-left" />
                        </div>

                        <template v-if="ways.google">
                            <!-- After the press: the sign-in is in the browser now, and the button's place says so until it
                                 returns. A picture first (this window, handing over to the browser, Google there), then one
                                 line, then the one thing to do: open the tab again. Words on the plate, not a panel inside it. -->
                            <div v-if="waiting" class="handoff" role="status">
                                <div class="handoff-trail" aria-hidden="true">
                                    <span class="handoff-end"><AppBrand shape="mark" /></span>
                                    <span class="handoff-dots"><span></span><span></span><span></span></span>
                                    <span class="handoff-end">
                                        <Icon name="globe" />
                                        <span class="handoff-badge"><Icon name="google" /></span>
                                    </span>
                                </div>
                                <p class="handoff-title">{{ t(`auth.signInDialog.waitingTitle`) }}</p>
                                <button type="button" :class="ui.textButton({ size: `sm` }, `handoff-again mx-auto`)" @click="continueInBrowser">
                                    <Icon name="external-link" />
                                    <span>{{ t(`auth.words.openBrowserAgain`) }}</span>
                                </button>
                                <!-- A wait that has run long may never end by itself: the emailed code below is the way on. -->
                                <p v-if="waitingLong && ways.email" class="handoff-long" data-testid="sign-in-waiting-long">
                                    <Icon name="arrow-down" />
                                    <span>{{ t(`auth.signInDialog.waitingLong`) }}</span>
                                </p>
                            </div>
                            <Button tier="accent" v-else :label="t(`auth.words.continueGoogle`)" class="w-full justify-center" @click="continueInBrowser">
                                <template #icon><Icon name="google" /></template>
                            </Button>
                        </template>

                        <!-- Intentic OS's screen, which has no browser: Google on the reader's phone, which this screen follows. -->
                        <PhoneSignIn v-if="ways.phone" :destination="ask?.returnTo ?? `/`" />

                        <!-- The second way in: a code mailed to any address, typed here, so it stays while Google waits in the browser. -->
                        <template v-if="ways.email">
                            <p v-if="ways.google || ways.phone" class="or" aria-hidden="true">
                                <span>{{ t(`auth.login.or`) }}</span>
                            </p>
                            <EmailCodeSignIn surface="dialog" in-app brief :google-offered="ways.google" :return-to="ask?.returnTo" @signed-in="arrive" />
                        </template>

                        <!-- The agreement a press makes, in one line of small print: what the account keeps is on /login and in
                             the privacy policy it links. -->
                        <i18n-t keypath="auth.signInDialog.agree" tag="p" class="fine" scope="global">
                            <template #terms
                                ><a href="https://intentic.dev/terms/" target="_blank" rel="noopener">{{ t(`auth.login.terms`) }}</a></template
                            >
                            <template #use
                                ><a href="https://intentic.dev/acceptable-use/" target="_blank" rel="noopener">{{
                                    t(`auth.signInDialog.acceptableUse`)
                                }}</a></template
                            >
                            <template #privacy
                                ><a href="https://intentic.dev/privacy/" target="_blank" rel="noopener">{{ t(`auth.signInDialog.privacy`) }}</a></template
                            >
                        </i18n-t>
                    </template>
                </section>
            </div>
        </Transition>
    </Teleport>
</template>

<style scoped>
/* Layout only: the frame, its corners and finial, the seal and every colour are the entry material (@intentic/entry-css).
   What this undoes is the part of `.entry` that is about being a whole screen: its height, its ground, and the title
   band a frameless window keeps clear at the top of one. */
.entry.sign-in {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 100%;
    max-width: 27rem;
    min-height: 0;
    margin: auto;
    padding: 2.25rem 2rem 1.5rem;
    background: var(--plate);
    text-align: center;
    outline: none;
}
/* The wait is one object, not a form: the frame closes in round it. */
.entry.sign-in.sign-in-arriving {
    max-width: 20rem;
    padding: 2.5rem 2rem 2rem;
}

/* The scrim scrolls a short window rather than cropping the frame: `margin: auto` above centres it while there is room. */
.sign-in-scrim {
    align-items: flex-start;
}

.eyebrow {
    color: var(--gold);
}

/* /login's display line at a dialog's size. */
.headline {
    margin: 0.85rem 0 0;
    font-family: var(--face-display);
    font-size: clamp(1.75rem, 5.5vh, 2.25rem);
    line-height: 1.2;
    font-weight: var(--font-weight-semibold);
}

.lede {
    margin: 0.6rem auto 1.5rem;
    max-width: 36ch;
    font-size: 0.9375rem;
    line-height: 1.55;
    color: var(--ink-lede);
    text-wrap: balance;
}

/* With no lede under it, the headline keeps the lede's room above the ways in. */
.headline + .ways {
    margin-top: 1.5rem;
}

/* The wait for the browser: in the button's place, on the plate, so nothing nests. */
.handoff {
    display: flex;
    width: 100%;
    flex-direction: column;
    align-items: center;
    gap: 0.4rem;
}
/* This window, three dots travelling over, the browser with Google in it: the hand-off as a picture. */
.handoff-trail {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin-bottom: 0.35rem;
}
.handoff-end {
    position: relative;
    display: grid;
    place-items: center;
    width: 2.75rem;
    height: 2.75rem;
    border: 1px solid var(--rule-strong);
    border-radius: 9999px;
    font-size: 1.35rem;
    color: var(--gold);
}
.handoff-badge {
    position: absolute;
    right: -0.25rem;
    bottom: -0.25rem;
    display: grid;
    place-items: center;
    width: 1.25rem;
    height: 1.25rem;
    border-radius: 9999px;
    background: var(--plate);
    box-shadow: 0 0 0 1px var(--rule-strong);
    font-size: 0.75rem;
}
.handoff-dots {
    display: flex;
    gap: 0.35rem;
}
.handoff-dots > span {
    width: 0.375rem;
    height: 0.375rem;
    border-radius: 9999px;
    background: var(--gold);
    opacity: 0.2;
    animation: handoff-dot 1.4s ease-in-out infinite;
}
.handoff-dots > span:nth-child(2) {
    animation-delay: 0.2s;
}
.handoff-dots > span:nth-child(3) {
    animation-delay: 0.4s;
}
@keyframes handoff-dot {
    0%,
    100% {
        opacity: 0.2;
    }
    40% {
        opacity: 1;
    }
}
/* Still under the Appearance setting's reduced motion: the dots stand lit, and the picture still says where it went. */
:root[data-motion="reduced"] .handoff-dots > span {
    animation: none;
    opacity: 0.6;
}
.handoff-title {
    font-size: 0.9375rem;
    font-weight: var(--font-weight-semibold);
    color: var(--ink);
}
.handoff-again {
    color: var(--gold-bright);
}
/* The one line that changes what the reader should do, pointing at the email field under it. */
.handoff-long {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    margin-top: 0.25rem;
    font-size: 0.8125rem;
    color: var(--ink);
}

/* Inside the frame's turned corner, clear of its ornament. */
.sign-in-close {
    position: absolute;
    top: 0.85rem;
    right: 0.85rem;
    z-index: 1;
}

/* A hairline either side of the word, as on /login: the two ways in are peers, not a list. */
.or {
    display: flex;
    width: 100%;
    align-items: center;
    gap: 0.75rem;
    margin: 1.1rem 0 0.9rem;
    font-size: 0.6875rem;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--ink-subtle);
}
.or::before,
.or::after {
    content: "";
    flex: 1;
    border-top: 1px solid var(--rule);
}

.fine {
    margin-top: 1.25rem;
    font-size: 0.6875rem;
    line-height: 1.6;
    color: var(--ink-subtle);
    text-wrap: balance;
}
.fine a {
    color: var(--gold-bright);
    text-decoration: underline;
}

.arrival {
    display: flex;
    flex-direction: column;
    align-items: center;
}
.arrival-say {
    font-family: var(--face-read);
    font-size: 0.9375rem;
    font-weight: var(--font-weight-medium);
    color: var(--ink-muted);
}

/* In and out: the scrim fades, the frame rises a little into place. */
.sign-in-dialog-enter-active,
.sign-in-dialog-leave-active {
    transition: opacity var(--motion-base, 200ms) var(--ease-smooth, ease);
}
.sign-in-dialog-enter-active .sign-in,
.sign-in-dialog-leave-active .sign-in {
    transition:
        transform var(--motion-base, 200ms) var(--ease-smooth, ease),
        opacity var(--motion-base, 200ms) var(--ease-smooth, ease);
}
.sign-in-dialog-enter-from,
.sign-in-dialog-leave-to {
    opacity: 0;
}
.sign-in-dialog-enter-from .sign-in,
.sign-in-dialog-leave-to .sign-in {
    opacity: 0;
    transform: translateY(0.5rem) scale(0.985);
}
/* Still, under the Appearance setting's reduced motion (ui/motion, which answers for the OS too): only the fade. */
:root[data-motion="reduced"] .sign-in-dialog-enter-from .sign-in,
:root[data-motion="reduced"] .sign-in-dialog-leave-to .sign-in {
    transform: none;
}
</style>
