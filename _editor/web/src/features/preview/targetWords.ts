import { t } from "@intentic/ui/i18n";
import type { PreviewTarget } from "../../models/preview/previewModel";

// How an app reads where it is listed: its state in words and the colour its glyph wears.

// The app's state, as its row says it.
export const stateOf = (target: PreviewTarget): string => {
    if (target.kind !== `repo` && target.kind !== `app`) {
        return t(`preview.previewPanel.stateLive`);
    }
    if (target.healthy) {
        return t(`preview.previewPanel.stateRunning`);
    }
    if (target.running) {
        return t(`preview.previewPanel.stateStarting`);
    }
    return target.startable ? t(`preview.previewPanel.stateStopped`) : t(`preview.previewPanel.stateNothingToStart`);
};
// The colour an app's glyph wears: answering, on its way, or down. Anything without a process (a port, the outbox page)
// is answering by being listed.
export const tintOf = (target: PreviewTarget | undefined): string =>
    target === undefined ? `text-subtle` : target.healthy ? `text-success` : target.running ? `text-info` : `text-subtle`;
