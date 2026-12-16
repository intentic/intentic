import type { NoticeModel } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { sameTab } from "../../workbench/browsers/browsersPaths";
import { browsersFront, browsersPinned, showTab } from "../../workbench/browsers/browsersSurface";
import { operationKey, type RunOptions } from "../../workbench/operations/operations";
import type { PreviewTarget } from "./previewModel";

// THE PRESSES ON ONE LIVE APP, kept in the operations ledger under the app's id rather than in the surface that offered
// them. Browsers' tab of the app and the Run view's row of it press the same Start: both read the one run, so a start
// pressed in one is held in the other, and a refusal that lands while the reader is elsewhere waits for whichever they
// open next. A start or stop outlives the surface being left, so a second press can't go in under the first.

/** Every press on every app, for a surface with a row per app (the Run view). */
export const PREVIEW_PRESSES = `preview`;

// Every press on one app.
const previewScope = (targetId: string): string => `${PREVIEW_PRESSES}/${targetId}`;

/** The app's process: one start, stop or restart (both) at a time. */
export const PREVIEW_PROCESS = operationKey<undefined>()((targetId: string) => `${previewScope(targetId)}/process`);

/** A server of a fanned-out repo being forwarded into a target of its own: the port as its progress, that target's id as its answer. */
export const PREVIEW_FORWARD = operationKey<string, NoticeModel, number>()((targetId: string) => `${previewScope(targetId)}/forward`);

export type PreviewPress = `starting` | `stopping` | `restarting`;

// What the hub row and a receipt call each press, one literal key each so the catalogs can see every one is used.
const pressWords = (press: PreviewPress, name: string): string => {
    switch (press) {
        case `starting`:
            return t(`preview.previewPanel.starting`, { name });
        case `stopping`:
            return t(`preview.previewPanel.stopping`, { name });
        case `restarting`:
            return t(`preview.previewPanel.restarting`, { name });
    }
};

/**
 * A press on the app's process, to run under PREVIEW_PROCESS(target.id): its tag is the press, so a surface can tell a
 * refused start from a refused stop.
 */
export const processPress = (
    target: PreviewTarget,
    press: PreviewPress,
    act: (target: PreviewTarget) => Promise<void>,
): RunOptions<undefined, NoticeModel> => ({
    what: pressWords(press, target.label),
    tag: press,
    failed: t(`preview.previewPanel.actionFailed`),
    task: async () => {
        await act(target);
        return undefined;
    },
});

// The target a server became, opened as a tab of its own by the work itself, not by the tab that pressed: that tab may
// be closed, or another may be in front, by the time the forward answers. It comes to the front only if the tab that
// pressed still is; otherwise it waits on the strip.
const openForwarded = (from: string, id: string): void => {
    const tab = { kind: `preview`, id } as const;
    if (sameTab(browsersFront.value, { kind: `preview`, id: from })) {
        showTab(tab);
    } else if (!browsersPinned.value.some((held) => sameTab(held, tab))) {
        browsersPinned.value = [...browsersPinned.value, tab];
    }
};

/**
 * Forwards one server of a fanned-out repo, to run under PREVIEW_FORWARD(from.id), and opens the target it becomes.
 * `forward` answers that target's id, or undefined where it got no public address.
 */
export const forwardPress = (
    from: Pick<PreviewTarget, `id`>,
    port: number,
    forward: (port: number) => Promise<string | undefined>,
): RunOptions<string, NoticeModel, number> => ({
    what: t(`preview.previewPanel.forwarding`, { port }),
    failed: t(`preview.previewPanel.forwardFailed`, { port }),
    progress: port,
    // What it becomes opens as a tab of its own, which says it.
    quiet: true,
    task: async () => {
        const id = await forward(port);
        if (id === undefined) {
            throw new Error(t(`preview.previewPanel.noPublicAddress`));
        }
        openForwarded(from.id, id);
        return id;
    },
});
