<script setup lang="ts">
import { useHomeCommand } from "./commands/useHomeCommand";
import { useGettingStarted } from "../features/gettingStarted/useGettingStarted";
import { type PageBack, providePageBack, providePageBar, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, defineAsyncComponent, ref, watch } from "vue";
import { RouterView, useRoute, useRouter } from "vue-router";
import MobileRail from "./MobileRail.vue";
import PhoneSandboxBar from "./rail/phone/PhoneSandboxBar.vue";
import { useFootReveal } from "./rail/phone/footReveal";
import { useNativeSections } from "./rail/phone/nativeSections";
import { useSandbox } from "../client/sandbox/useSandbox";
import { switchableSandboxes } from "../models/sandbox/live/roster";
import { ownsWayBack } from "../lib/routes/phoneScreens";
import { HOME_PATH } from "../lib/routes/firstScreens";
import { here, isPage, page as pages, routeSandbox } from "../lib/routes/links";
import ViewBoundary from "../components/crash/ViewBoundary.vue";
import SandboxGate from "../features/sandbox/gates/SandboxGate.vue";
import { useEdgeBack } from "./edgeBack";
import { usePhoneTurn } from "./turn/phoneTurn";
import { useTerminalPresses } from "../features/terminal/touch/useTerminalPresses";
import { useKeybindings } from "../workbench/commands/useKeybindings";
import { embedded, nativeDrawsCards, nativeSaysShell } from "../app/environments/nativeApp";
import { nativeBarUp, nativePageBar } from "../app/environments/nativeBar";
import { callSeat } from "../models/calls/callSeat";

// Mobile chrome: one screen at a time. The first is the board (/agents) of the sandbox open last, with the rail down its
// left (MobileRail.vue) holding every other place (lib/routes/firstScreens.ts `rootLanding`). Home (/home), the list
// of sandboxes, each opening its home conversation (/home/:sandbox, back to the list by an edge swipe; no bar over the
// chat, by decision), is reached only from the quiet mark on the Menu page's sandboxes header (MobileMenu.vue), and is
// the first screen only with no sandbox open yet; a conversation
// (/agents/:id) is the board's drill-down, back by its own arrow. Everything else is a full-screen page the rail opened, with the way back drawn at its top. h-dvh tracks the
// browser's UI chrome. No tab bar, chat column, or docked terminal: chat and terminal are full-screen routes.
// Inside the Android app's WebView (app/environments/nativeApp.ts) the board, a conversation and the menu are the app's
// own screens, and its toolbar and system back are the way between them: this shell draws no rail and no edge swipe there,
// only the page, whose head leaves its name and its way back to the app's bar where one stands over it (nativeBar.ts),
// and tells the app the places views add, which its More lists (rail/phone/nativeSections.ts), the board's cards that are
// no agent's, which its board draws (features/agents/board/native/NativeBoardFeed.vue), and what this shell's own marks say
// (rail/phone/NativeShellFeed.vue).

const t = useT();
useHomeCommand();
useTerminalPresses();
const { keyboardOpen } = useDevice();

const route = useRoute();
const router = useRouter();
const onHome = computed(() => route.name === `home`);
const inApp = embedded();
// The board itself, where the rail is drawn. Not its drill-downs: a conversation keeps the whole width of the screen.
const onBoard = computed(() => isPage(route, `agents`));
// Once there is another sandbox to go to, the sandboxes run along the board's foot (PhoneSandboxBar.vue), the open one
// among them. Put away until called (footReveal.ts): by the rail's sandbox logo, or a swipe up from the board's foot.
// Away again by the same logo, a swipe down on it, a switch, or leaving the board.
const sandbox = useSandbox();
const sandboxBar = computed(() => switchableSandboxes(sandbox.sandboxes.value).length > 1);
const barOpen = ref(false);
watch([() => route.path, sandbox.activeSandboxId], () => {
    barOpen.value = false;
});

// Undefined on the board and a conversation under it: the board is home, and a conversation's screen carries its own
// arrow. Otherwise steps back when history.state.back shows one exists, else falls back to the board.
const back = computed<PageBack | undefined>(() => {
    if (inApp) {
        // For a screen that is a bar of its own (an open file's); a head under the app's bar draws none (PageHeader).
        return nativeBarUp.value ? { label: t(`ui.action.back`), go: () => router.back() } : undefined;
    }
    if (ownsWayBack(route.path) || (onHome.value && routeSandbox(route) === undefined)) {
        return undefined;
    }
    // One sandbox's home conversation is the list's drill-down: an edge swipe goes back to the list. Nothing is drawn
    // over the chat for it: Home carries no top bar, on purpose.
    if (onHome.value) {
        return { label: t(`home.open`), go: () => void router.push(HOME_PATH) };
    }
    const stepped = typeof router.options.history.state[`back`] === `string`;
    return {
        label: stepped ? t(`shell.shellMobile.back`) : t(`agents.agentDetail.backToAgents`),
        go: () => {
            if (stepped) {
                router.back();
                return;
            }
            void router.push(here(pages.agents()));
        },
    };
});
providePageBack(back);
if (inApp) {
    providePageBar(nativePageBar);
    useNativeSections();
}
const tellsCards = inApp && nativeDrawsCards();
const NativeBoardFeed = defineAsyncComponent(() => import(`../features/agents/board/native/NativeBoardFeed.vue`));
const saysShell = inApp && nativeSaysShell();
const NativeShellFeed = defineAsyncComponent(() => import(`./rail/phone/NativeShellFeed.vue`));

// The same way back, from the page's left edge (edgeBack.ts) and on the card of a page that crashed: the shell's back where
// it draws one, and on an agent's screen the board, where that screen's own arrow goes (AgentDetail's link to /agents,
// which it pushes, so this does too).
const wayBack = computed<PageBack | undefined>(() => {
    if (inApp) {
        return undefined;
    }
    if (back.value === undefined && (isPage(route, `agent`) || isPage(route, `agentPage`))) {
        return { label: t(`agents.agentDetail.backToAgents`), go: () => void router.push(here(pages.agents())) };
    }
    return back.value;
});
const surface = ref<HTMLElement>();
const page = ref<HTMLElement>();
const bar = ref<HTMLElement>();
const scrim = ref<HTMLElement>();
const chip = ref<HTMLElement>();
useEdgeBack({
    surface,
    page,
    scrim,
    chip,
    back: () => wayBack.value?.go,
    route: () => route.fullPath,
});
usePhoneTurn(page);
const callLine = callSeat;
useFootReveal({ surface: page, bar, available: () => onBoard.value && !inApp && sandboxBar.value, open: barOpen });
// The getting-started checklist, started with the shell so every mark in every feature has an answer to read
// (features/tour/tourState.ts), whichever screen a first run opens on.
useGettingStarted();
// The same keystroke dispatcher the desktop shell installs. The shell's own commands are desktop-only, but a surface
// that claims keys of its own (the review pass's j/k/v, reviewKeys.ts) does so through the registry, and a narrow
// window or a tablet with a keyboard lands here.
useKeybindings();
</script>

<template>
    <!-- The foot of the screen keeps clear of the home indicator: a chat's composer
         and the board's line for a new agent both sit there. Not while the keyboard is up, which covers that strip. -->
    <div
        class="flex h-dvh flex-col overflow-hidden bg-canvas text-content"
        :class="{ 'pb-[env(safe-area-inset-bottom)]': !keyboardOpen }"
        style="overscroll-behavior: none"
    >
        <NativeBoardFeed v-if="tellsCards" />
        <NativeShellFeed v-if="saysShell" />
        <main id="main-content" ref="surface" tabindex="-1" class="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" data-area="main">
            <!-- What an edge swipe uncovers (edgeBack.ts): the place a release goes back to, darker while the page still
                 covers most of it, and the arrow that fills once letting go would go there. Hidden unless a swipe is on. -->
            <div aria-hidden="true" class="pointer-events-none invisible absolute inset-0 bg-canvas">
                <div ref="scrim" class="absolute inset-0 bg-black/25" />
                <span ref="chip" class="edge-chip absolute left-3 top-1/2 -mt-5 flex h-10 w-10 items-center justify-center rounded-full opacity-0">
                    <Icon name="arrow-left" class="text-base" />
                </span>
            </div>
            <div ref="page" class="relative flex min-h-0 min-w-0 flex-1 flex-col bg-canvas">
                <!-- A call put away, as its one line (features/calls/CallHost.vue); nothing while there is none. -->
                <div ref="callLine" class="shrink-0" />
                <div class="relative flex min-h-0 min-w-0 flex-1">
                    <!-- Outside the gate, as the desktop's rail is: a sandbox that stopped answering still has a way to another. -->
                    <MobileRail v-if="onBoard && !inApp" :bar-open="sandboxBar ? barOpen : undefined" @toggle-bar="barOpen = !barOpen" />
                    <div class="relative flex min-h-0 min-w-0 flex-1 flex-col">
                        <ViewBoundary v-if="onHome" :at="route.path" :back="wayBack"><RouterView /></ViewBoundary>
                        <SandboxGate v-else>
                            <!-- Up and down only. A phone's page never moves sideways as a whole, and it did by a few pixels under any
                             diagonal swipe wherever a control's 44px touch target (`touch-target`) reached past the screen's edge,
                             as a top bar's last button does. What is wide (a diff, a table, a key row) scrolls in a box of its own. -->
                            <div class="min-h-0 flex-1 overflow-y-auto overflow-x-hidden" style="overscroll-behavior: contain">
                                <ViewBoundary :at="route.path" :back="wayBack"><RouterView /></ViewBoundary>
                            </div>
                        </SandboxGate>
                    </div>
                </div>
                <!-- Under the board, not over it: the board's line for a new agent rises with the bar. Kept mounted while away,
                     so its counts are already read when it comes up. -->
                <div
                    v-if="onBoard && !inApp && sandboxBar"
                    ref="bar"
                    data-area="bar"
                    data-lane-floor
                    class="grid shrink-0 transition-[grid-template-rows] duration-200 motion-reduce:transition-none"
                    :class="barOpen ? `grid-rows-[1fr]` : `grid-rows-[0fr]`"
                    :inert="!barOpen"
                >
                    <div class="min-h-0 overflow-hidden">
                        <PhoneSandboxBar />
                    </div>
                </div>
            </div>
        </main>
    </div>
</template>

<style scoped>
/* The back swipe's arrow: a quiet disc while the release would still spring back, the accent fill once it would go. */
.edge-chip {
    color: var(--color-content);
    background-color: var(--color-card);
    box-shadow: 0 4px 14px -4px rgb(0 0 0 / 0.35);
    transition:
        background-color 140ms var(--ease-smooth),
        color 140ms var(--ease-smooth);
}
.edge-chip[data-armed] {
    color: var(--color-fill-content);
    background-color: var(--color-primary-fill);
}
</style>
