import { onScopeDispose, readonly, type ShallowRef, shallowRef } from "vue";
import type { LocalBrowserHost, LocalBrowserPlay, LocalBrowserPlaying } from "../../../app/environments/localHost";
import type { StripTab } from "../../../features/browsers/stripTab";

// WHAT PLAYS IN THE BROWSER'S TABS, for the strip: a speaker on the tab, and on Intentic OS a sign of its own
// (PlayingSign.vue), there whichever tab is in front.

type Host = Pick<LocalBrowserHost, `playing` | `onPlaying` | `play`>;

export interface PlayingTabs {
    readonly playing: Readonly<ShallowRef<readonly LocalBrowserPlaying[]>>;
    readonly does: (id: number, asked: LocalBrowserPlay) => void;
}

export const usePlaying = (host: Host): PlayingTabs => {
    const playing = shallowRef<readonly LocalBrowserPlaying[]>([]);
    let isTold = false;
    onScopeDispose(
        host.onPlaying((now) => {
            isTold = true;
            playing.value = now;
        }),
    );
    void host.playing().then(
        (now) => {
            // What was told meanwhile is newer.
            if (!isTold) {
                playing.value = now;
            }
        },
        (error: unknown) => console.warn(`browser: what plays is not known`, error),
    );
    const does = (id: number, asked: LocalBrowserPlay): void =>
        void host.play(id, asked).catch((error: unknown) => console.warn(`browser: ${asked.do} was not done`, error));
    return { playing: readonly(playing) as PlayingTabs[`playing`], does };
};

/** What tab `id` is heard as. */
export const soundOf = (playing: readonly LocalBrowserPlaying[], id: number): StripTab[`sound`] => {
    const own = playing.find((one) => one.id === id && one.going);
    return own === undefined ? undefined : own.muted ? `muted` : `playing`;
};

/** How far it is at `now`, by the clock. */
export const farOf = ({ at, since, rate, going, length }: LocalBrowserPlaying, now: number): number =>
    Math.min(going ? at + (Math.max(now - since, 0) / 1000) * rate : at, length ?? Number.POSITIVE_INFINITY);

/** The one press that means quiet while anything is heard, and going on with the last of it once nothing is. */
export const toggled = (playing: readonly LocalBrowserPlaying[]): readonly { readonly id: number; readonly does: LocalBrowserPlay }[] => {
    const going = playing.filter((one) => one.going);
    return going.length > 0
        ? going.map(({ id }) => ({ id, does: { do: `pause` } as const }))
        : playing.slice(0, 1).map(({ id }) => ({ id, does: { do: `play` } as const }));
};
