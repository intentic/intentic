import { usePollWhile } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, onScopeDispose } from "vue";
import { useRouter } from "vue-router";
import { askDeployed, takeQuietly, updatedQuietly, waitingQuietly } from "../app/appUpdate";
import { desktopApp, tellDesktopHolds } from "../app/environments/desktop";
import { updatePace, updatePaceTold } from "../app/preferences/updatePace";
import { handsFreeOn } from "../features/chat/composer/voice/useComposerVoice";
import { externalDirtyPaths } from "../features/workspace/files/externalDirty";
import { useUploadQueue } from "../features/workspace/files/upload/useUploadQueue";
import { here, page } from "../lib/routes/links";
import { windowRole } from "../lib/windows/windowRole";
import { inCall } from "../models/calls/inCall";
import { useSpeechPlayer } from "../models/voice/speechPlayer";
import { allDirtyPaths } from "../models/workspace/files/useEditBuffers";
import { settingHash } from "../workbench/hub/hubSearch";
import { useNotifications } from "../workbench/notifications/notifications";
import { operationsGoing } from "../workbench/operations/operations";
import { attended } from "../workbench/window/attended";
import { awayFromWindow } from "../workbench/window/inputAway";
import { onScreen } from "../workbench/window/onScreen";
import { holdsTypedWords } from "../workbench/window/typedFields";

// AN UPDATE THAT TAKES ITSELF WHILE NOBODY IS THERE (2026-12-29), for whoever did not choose to be asked at once
// (app/preferences/updatePace.ts). The page reloads onto a newer deploy once nobody is at the window and nothing on it
// would be lost, and says so once, to the first person back. One of the window's runners (shell/editorRunners.ts): a
// popped-out panel is a page of its own, as stale as the window it came out of.

/** How often a page whose moment has come looks whether what held it is over. */
const LOOK_MS = 60_000;
/** How often a page out of sight asks what is deployed: its own clock (appUpdate.ts) waits for the reader. */
const ASK_AWAY_MS = 60 * 60_000;

// Out of sight and untouched for ten minutes, or on screen with nobody at any window of the app for thirty: at ten a
// person reading along without touching anything is common (attended.ts), and would see the page blink under them.
const nobodyHere = computed(() => !attended.value || (!onScreen.value && awayFromWindow.value));

const playingAloud = (): boolean =>
    [...document.querySelectorAll<HTMLMediaElement>(`video, audio`)].some((media) => !media.paused && !media.ended && !media.muted);

export const startQuietUpdates = (): void => {
    const router = useRouter();
    const { fileCount, finished, scanning, preparing } = useUploadQueue();
    const { state: speech } = useSpeechPlayer();
    const { report } = useNotifications();

    // Whatever a reload would end or lose. The composer's words, the open tabs and the place on the page are kept anyway.
    const holds = (): boolean =>
        inCall.value ||
        allDirtyPaths.value.size > 0 ||
        externalDirtyPaths.value.size > 0 ||
        scanning.value ||
        preparing.value > 0 ||
        (fileCount.value > 0 && !finished.value) ||
        operationsGoing().length > 0 ||
        handsFreeOn.value ||
        speech.value !== `idle` ||
        // An iPhone's Safari has no such field at all, rather than none in it.
        Boolean(document.fullscreenElement) ||
        playingAloud() ||
        holdsTypedWords();

    // allow(product-polling): what is deployed lives on the platform, which pushes nothing to a page; once an hour, only while nobody is at the window
    usePollWhile(() => updatePace.value === `away` && nobodyHere.value && !waitingQuietly.value, {
        everyMs: ASK_AWAY_MS,
        visible: true,
        check: () => askDeployed(LOOK_MS),
    });
    // allow(product-polling): what holds a reload back is partly the document's own (a playing video, a half-typed field), which tells nobody; only while an update waits and nobody is here
    usePollWhile(() => waitingQuietly.value && nobodyHere.value, {
        everyMs: LOOK_MS,
        visible: true,
        check: async () => {
            if (!holds()) {
                await takeQuietly(() => nobodyHere.value && !holds());
            }
        },
    });

    // The app's own restart takes every page of it along, so a page out of sight says when one would cost it something.
    if (desktopApp()?.quietUpdates === true) {
        // Said whichever it is the first time: the page before this one may have left the app its own word.
        let told: boolean | undefined;
        const tell = (held: boolean): void => {
            if (held !== told) {
                told = held;
                tellDesktopHolds(held);
            }
        };
        // allow(product-polling): the same facts of the document as above, said to the desktop app; only while the window is in the tray or minimised
        usePollWhile(() => !onScreen.value, { everyMs: LOOK_MS, visible: true, check: () => tell(holds()) });
    }

    // Said once per account, to the first hand on the page after it: a line that came and went in an empty room told nobody.
    if (windowRole !== `main` || updatePaceTold.value || !updatedQuietly()) {
        return;
    }
    const back = new AbortController();
    onScopeDispose(() => back.abort());
    const say = (): void => {
        back.abort();
        if (updatePaceTold.value) {
            return;
        }
        updatePaceTold.value = true;
        report({
            tone: `info`,
            icon: `refresh`,
            title: t(`shell.quietUpdate.updated`),
            actions: [{ label: t(`shell.quietUpdate.change`), run: () => void router.push(here(page.account(`notifications`, { hash: settingHash(`updates`) }))) }],
        });
    };
    for (const event of [`pointerdown`, `pointermove`, `keydown`, `touchstart`] as const) {
        window.addEventListener(event, say, { capture: true, passive: true, signal: back.signal });
    }
};
