import { computed, ref, shallowRef, watch } from "vue";
import { useCopied } from "@intentic/ui/clipboard";
import { activeLocale } from "@intentic/ui/i18n";
import {
    handedSetup,
    handedSetupAct,
    handedSetupWords,
    isMarker,
    onHandedSetup,
    progressOf,
    requirementOf,
    revealLog,
    workspaceOpen,
    type HandedSetup,
    type HandedSetupAct,
    type RequirementProgress,
    type RunEvent,
} from "../desktop";
import { progressView, setupWords } from "../setupPlan";
import { dockerReady, info, refresh } from "./machine";
import { eventsOf, keep, record, running, settingUp } from "./runs";

// A SANDBOX'S SETUP ON THIS MACHINE, handed over by a page (`intentic://setup`) or made here (new_sandbox.rs). The app runs
// it, whichever window is open (src-tauri/src/handed_setup.rs), and says how it stands; this page draws that as a card,
// passes the reader's presses on, and keeps the log on screen. Its process on both faces' rails is the app's to tell too.
// A folder's own sandbox is not one of these: it is made on the folder's press (folderSetups.ts), and drawn in its window.
// _(2026-12-22) Until then this page held the run: what it was asked with, its bar, its fresh code and its park._

// The card as the app last said it stands, put away included; none while nothing is handed over.
const card = shallowRef<HandedSetup | undefined>(undefined);

/** Whose card it is. */
export const pending = computed(() =>
    card.value === undefined
        ? undefined
        : { sandboxId: card.value.sandboxId ?? undefined, name: card.value.name ?? undefined, slug: card.value.slug ?? undefined },
);
/** A handed-over setup owns the top of This device until it hands back, failed included. */
export const setupMode = computed(() => card.value !== undefined && !card.value.away);
export const setupError = computed(() => card.value?.error ?? undefined);
/** What this computer still needs, as the run named it, and how each is going, by its id. */
export const requirements = computed(() => (card.value?.requirements ?? []).flatMap((asked) => requirementOf(asked) ?? []));
export const requirementState = computed((): Readonly<Record<string, RequirementProgress>> =>
    Object.fromEntries((card.value?.rows ?? []).flatMap((said) => progressOf(said) ?? []).map((row) => [row.id, row])),
);
/** The one thing on screen to act on, while it is up: the plan behind it goes quiet rather than competing with it. */
export const requirementsShown = computed(() => card.value?.requirementsShown === true);
/** It stopped on that list by design, which is not a failure. */
export const awaitingConsent = computed(() => card.value?.awaitingConsent === true);
export const progressShown = computed(() => (card.value?.bar ? progressView(card.value.bar, info.value?.os === `windows`) : undefined));
/** Where the running (or last) setup wrote its transcript. */
export const setupLog = computed(() => card.value?.log ?? undefined);
/** A stop has been asked for: the exit it produces reads as an answer, not a failure. */
export const stopping = computed(() => card.value?.stopping === true);
/** A user-ended run is neither failure nor success; it needs its own state or it shows nothing at all. */
export const wasStopped = computed(() => card.value?.wasStopped === true);
/** Picked up after a restart or a sign-out, and which: a sign-out that changed nothing is answered with a restart (Requirements.vue). */
export const resuming = computed(() => card.value?.resuming === true);
export const resumedHow = computed(() => card.value?.resumedHow ?? undefined);
/** Its code ran out, and the app could not have a fresh one by itself. */
export const expired = computed(() => card.value?.expired === true);
/** Parked until this PC's own setup (Docker/WSL, pcSetup/PcSetupCard.vue) is done; it carries on by itself then. */
export const pcParked = computed(() => card.value?.parked === true);
/** What the card's question asks. */
export const waitingFor = computed(() => card.value?.waitingFor);
/** Whether this PC is waiting for Windows to end the session (a restart or a sign-out) before Docker can run. */
export const sessionEndAwaited = computed(() => !pcParked.value && (waitingFor.value === `restart` || waitingFor.value === `signOut`));

const hear = (now: HandedSetup | undefined): void => {
    const was = settingUp.value;
    // The app asks Docker as it decides on a setup, and again while one waits for this PC: newer than this window's own ask.
    if (now !== undefined && now.dockerReady !== null && now.dockerReady !== card.value?.dockerReady) {
        dockerReady.value = now.dockerReady;
    }
    card.value = now;
    settingUp.value = now?.state === `running`;
    // Another attempt: the last one's words are not this one's.
    if (!was && settingUp.value && eventsOf(`setup`).some((event) => event.kind === `exit`)) {
        keep(`setup`, []);
    }
    if (was && !settingUp.value) {
        void refresh();
    }
};

/** One event of the setup's run, kept for its log but for its markers, which the card draws. */
export const recordSetup = (event: RunEvent): void => {
    if (event.kind === `started`) {
        keep(`setup`, [event]);
    } else if (event.kind !== `line` || !isMarker(event.event)) {
        record(event);
    }
};

// What the run had said when this window asked, ahead of what it has heard since: joined where the two meet.
const joined = (said: readonly RunEvent[], heard: readonly RunEvent[]): RunEvent[] => {
    const text = (events: readonly RunEvent[]): string =>
        JSON.stringify(events.map((event) => (event.kind === `line` ? [event.stream, event.text] : event.kind)));
    let both = Math.min(said.length, heard.length);
    while (text(said.slice(said.length - both)) !== text(heard.slice(0, both))) {
        both -= 1;
    }
    return [...said, ...heard.slice(both)];
};

const sendWords = async (): Promise<void> => {
    try {
        await handedSetupWords(setupWords());
    } catch (error) {
        console.error(`[setup] the app was not given this language's words:`, error);
    }
};

/** Draw the setup handed over as the app says it stands, one already under way included. Once, in the main window. */
export const followSetup = async (): Promise<void> => {
    let heard = false;
    await onHandedSetup((now) => {
        heard = true;
        hear(now ?? undefined);
    });
    watch(activeLocale, () => void sendWords());
    void sendWords();
    const now = await handedSetup();
    if (now === null) {
        return;
    }
    // A run that started since this window has been listening is all here already.
    if (!eventsOf(`setup`).some((event) => event.kind === `started`)) {
        keep(`setup`, joined(now.lines, eventsOf(`setup`)));
    }
    if (!heard) {
        hear(now.view ?? undefined);
    }
};

/* THE CARD'S PRESSES, answered by the app as the same presses on its process are. */

const act = async (press: HandedSetupAct): Promise<void> => {
    if (card.value !== undefined) {
        await handedSetupAct(card.value.id, press);
    }
};
export const runSetup = (press: `recheck` | `retry`): Promise<void> => act(press);
export const stopSetup = (): Promise<void> => act(`stop`);
/** The reader's go-ahead after the first pass reported what it would change: the terminal path's typed "y". */
export const installRequirements = (): Promise<void> => act(`consent`);
export const endSession = (how: `restart` | `signout`): Promise<void> => act(how === `restart` ? `restart-now` : `sign-out`);
/** The way on from a code that ran out: a fresh one, and the setup run again on it. */
export const freshCode = (): Promise<void> => act(`fresh-code`);
/** The way out that is not "give up": this sandbox on a machine of ours. */
export const setUpElsewhere = (): Promise<void> => act(`use-hosted`);
/** A finished or failed setup's card dismissed by the reader. */
export const closeSetup = (): Promise<void> => act(`dismiss`);

/** The way back to the workspace the setup came from. It stops nothing: a run that goes on keeps its card. */
export const backToWorkspace = async (): Promise<void> => {
    await act(`put-away`);
    await workspaceOpen();
};

/* THE LOG, on this page alone. */

/** Held here, not in the card, so every verb about the transcript sits in one row (SetupProgress opens it on failure). */
export const setupLogOpen = ref(false);
/** The transcript shown or hidden: someone stuck reading what the setup said. */
export const toggleSetupLog = (): void => {
    setupLogOpen.value = !setupLogOpen.value;
    if (setupLogOpen.value) {
        void act(`log-shown`);
    }
};

/** Puts the transcript on the clipboard: what someone stuck actually needs to hand over. */
const logCopy = useCopied();
export const logCopied = logCopy.copied;
export const copyLog = async (): Promise<void> => {
    void act(`log-copied`);
    const text = eventsOf(`setup`)
        .flatMap((event) => (event.kind === `line` ? [`${event.stream === `stderr` ? `! ` : ``}${event.text}`] : []))
        .join(`\n`);
    // A refused write leaves the flag down rather than rejecting into nothing; the log folder is the other way out.
    await logCopy.copy(text);
};

export const openLogFolder = async (): Promise<void> => {
    if (setupLog.value !== undefined) {
        void act(`log-folder`);
        await revealLog(setupLog.value);
    }
};
