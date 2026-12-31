import type { LocalBrowserListed, LocalBrowserSandboxApp } from "../../../app/environments/localHost";

// WHICH SANDBOX'S APPS STAND WHERE ON A NEW TAB. This PC's own come first, since they are at hand; the ones of the
// sandboxes the person pinned after them, each less what this PC has too: the same program twice is a question every time
// it is wanted. The other one stays a press away, on the one that is shown.

/** The same program in another sandbox, for the press that opens that one. */
export interface AppElsewhere {
    readonly box: LocalBrowserListed;
    readonly app: LocalBrowserSandboxApp;
}

export interface AppOnTab {
    readonly app: LocalBrowserSandboxApp;
    readonly elsewhere: readonly AppElsewhere[];
}

export interface AppBand {
    readonly box: LocalBrowserListed;
    readonly apps: readonly AppOnTab[];
}

// By name where the keys differ: one program comes from more than one source, and each names it its own way.
const isSame = (left: LocalBrowserSandboxApp, right: LocalBrowserSandboxApp): boolean =>
    left.key === right.key || left.name.toLocaleLowerCase() === right.name.toLocaleLowerCase();

// Nothing runs in a sandbox that sleeps, whatever it last said.
export const isRunning = (box: LocalBrowserListed, app: LocalBrowserSandboxApp): boolean => app.running === true && box.presence !== `asleep`;

// What runs first, as in that sandbox's own dock (features/run/apps/AppDock.vue).
const inOrder = (box: LocalBrowserListed): readonly LocalBrowserSandboxApp[] =>
    (box.apps ?? []).toSorted((left, right) => Number(isRunning(box, right)) - Number(isRunning(box, left)));

/** The one this PC came with; none on any other computer. */
export const ownOf = (boxes: readonly LocalBrowserListed[]): LocalBrowserListed | undefined => boxes.find((box) => box.own === true);

export const appBands = (boxes: readonly LocalBrowserListed[], order: `running` | `asListed` = `running`): readonly AppBand[] => {
    const ordered = (box: LocalBrowserListed): readonly LocalBrowserSandboxApp[] => (order === `running` ? inOrder(box) : (box.apps ?? []));
    const own = ownOf(boxes);
    const mine = own === undefined || own.making !== undefined ? [] : ordered(own);
    const others = boxes.filter((box) => box.pinned === true && box !== own);
    const elsewhere = (app: LocalBrowserSandboxApp): readonly AppElsewhere[] =>
        others.flatMap((box) => (box.apps ?? []).filter((other) => isSame(app, other)).map((other) => ({ box, app: other })));
    const bands = [
        ...(own === undefined ? [] : [{ box: own, apps: mine.map((app) => ({ app, elsewhere: elsewhere(app) })) }]),
        ...others.map((box) => ({
            box,
            apps: ordered(box)
                .filter((app) => !mine.some((here) => isSame(here, app)))
                .map((app) => ({ app, elsewhere: [] })),
        })),
    ];
    return bands.filter((band) => band.apps.length > 0);
};

/**
 * The sandbox a new one on this PC is offered to be made like: the first the person pinned, or the only other one. Among
 * several with no pin any name is a guess, and the copy page asks which.
 */
export const likeOf = (boxes: readonly LocalBrowserListed[]): LocalBrowserListed | undefined => {
    const others = boxes.filter((box) => box.own !== true);
    return others.find((box) => box.pinned === true) ?? (others.length === 1 ? others[0] : undefined);
};
