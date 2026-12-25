// SPDX-License-Identifier: AGPL-3.0-only
// After ranuts/document lib/onlyoffice/iframe-guards.ts at 1301bb8b (AGPL-3.0); see editor/NOTICE.
import { installAboutSourceNotice } from "./about-source.js";
import {
    installBadImageUrlGuard,
    installCommentSelectionGuard,
    installFontLoadAcceleration,
    installLongActionLeakGuard,
    installSeriesSettingsGuard,
    installServerlessImagePipeline,
    installServerlessSaveSemantics,
} from "./api-guards.js";
import type { MediaProblem } from "../../../src/protocol.js";
import { leaveDroppedFiles } from "./dropped-files.js";
import { installFamilyFacesFix } from "./font-faces.js";
import type { FontSystemWindow } from "./font-system.js";
import { injectLocalChromeCss, installCanvasLossGuard, installFetchFontsGuard, installHintFallbackGuard, installSingleUnloadPrompt, shadowSharedWorker } from "./frame-guards.js";
import { installMediaInsert } from "./media-insert.js";
import { installMediaPlayer } from "./media-player.js";
import { installOpenFailureGuard, type OpenFailureHooks } from "./open-failure.js";
import { releaseWasmBinary } from "./wasm-binary-release.js";
import { installX2tWorkerProxy } from "./x2t-worker.js";

// The runtime corrections the offline build needs to open and save documents without a document server, each one a
// defect that reached real users of the build (the files beside this one say which). All are idempotent per frame and
// independent of each other; the SDK pieces they hook land at different points of the editor's boot, so the page
// applies them repeatedly until the ones a document needs are in place.

export interface FrameHooks extends OpenFailureHooks {
    // The reader asked to save (Ctrl+S, the Save button).
    readonly userSave: () => void;
    // A medium the reader picked was not added, or one in the document cannot be played in this browser.
    readonly mediaProblem: (problem: MediaProblem) => void;
    // The interface language, for the media player's controls.
    readonly lang: string;
    // Files dropped on the document are the browser's to open, not the editor's to refuse.
    readonly leavesDroppedFiles: boolean;
}

// Applies every correction to the editor frame `win`; true once those a document needs to open and save have landed.
export const prepareEditorFrame = (win: Window, hooks: FrameHooks): boolean => {
    const doc = win.document;
    installOpenFailureGuard(win, hooks);
    injectLocalChromeCss(doc);
    if (hooks.leavesDroppedFiles) {
        leaveDroppedFiles(win);
    }
    const essential = [
        shadowSharedWorker(win),
        installFetchFontsGuard(win),
        installServerlessImagePipeline(win),
        installServerlessSaveSemantics(win, hooks.userSave),
        installLongActionLeakGuard(win),
        installX2tWorkerProxy(win),
        releaseWasmBinary(win),
    ];
    // SAFETY: the frame's globals are the vendor's; FontSystemWindow declares every member read here as optional.
    installFamilyFacesFix(win as Window & FontSystemWindow);
    installSeriesSettingsGuard(win);
    installFontLoadAcceleration(win);
    installCommentSelectionGuard(win);
    installCanvasLossGuard(win, doc);
    installSingleUnloadPrompt(win);
    installHintFallbackGuard(win);
    installBadImageUrlGuard(win);
    installAboutSourceNotice(doc);
    installMediaInsert(win, hooks.mediaProblem);
    installMediaPlayer(win, hooks);
    return essential.every(Boolean);
};
