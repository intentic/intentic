// A FILM GOES ON IN A SMALL WINDOW WHEN ITS TAB IS LEFT (2026-12-29, the app's browser/small.rs says when): the engine's own
// picture-in-picture, for the one the person was watching. Not a film that is a picture in a corner, one the page wants
// nowhere else, nor one out of sight already.

/** What became of it: it is in its window, the person is to be taken to its page, they closed it, or its page has it back. */
export type Turn = `out` | `back` | `closed` | `in`;

/** The least of a film's own size on its page, for one that is watched and not passed by. */
const WIDE = 200;
const HIGH = 110;
/** Closing it stops the film, and going back to its page does not; which it was is seen a moment after. */
export const SETTLES_MS = 200;

const isWatched = (film: HTMLVideoElement): boolean => {
    const { width, height, top, bottom, left, right } = film.getBoundingClientRect();
    const isInSight = bottom > 0 && right > 0 && top < innerHeight && left < innerWidth;
    return film.isConnected && isInSight && width >= WIDE && height >= HIGH;
};

export class Small {
    /** The one put there for the person, which comes back by itself. */
    #out: HTMLVideoElement | undefined;
    readonly #say: (turn: Turn) => void;
    constructor(say: (turn: Turn) => void) {
        this.#say = say;
    }

    knows(player: HTMLMediaElement): void {
        if (!(player instanceof HTMLVideoElement)) {
            return;
        }
        player.addEventListener(`enterpictureinpicture`, () => this.#say(`out`));
        player.addEventListener(`leavepictureinpicture`, () => {
            if (this.#out === undefined) {
                // Its page has it back, or never let the app have it: the site's own button does this too.
                this.#say(`in`);
                return;
            }
            this.#out = undefined;
            setTimeout(() => this.#say(player.paused ? `closed` : `back`), SETTLES_MS);
        });
    }

    async out(player: HTMLMediaElement): Promise<void> {
        const can = player instanceof HTMLVideoElement && document.pictureInPictureEnabled && !player.disablePictureInPicture;
        if (!can || document.pictureInPictureElement !== null || document.fullscreenElement !== null || !isWatched(player)) {
            return;
        }
        this.#out = player;
        // One the engine has nothing to show of yet is left as it is.
        await player.requestPictureInPicture().catch(() => (this.#out = undefined));
    }

    async back(): Promise<void> {
        if (this.#out !== undefined) {
            this.#out = undefined;
            await document.exitPictureInPicture().catch(() => undefined);
        }
    }
}
