// WHAT PLAYS IN A DOCUMENT, and the few things a person does with it from outside the page: the strip's now-playing sign and
// the keyboard's own keys (the app's browser/playing.rs). What is playing is said in the web's own words for it
// (`navigator.mediaSession`): a site that names its track there, as every music service does, is named here, and one that
// answers "next track" is asked for the next.
//
// A sound that is over before anybody could reach for it is not among them, nor one nobody hears, nor a call.

import { Small, type Turn } from "./small.js";

/** What the page's own world hands over (the app's browser/engine/playing.rs): what is played, and what its site answers to. */
export const PLAYS = `plays`;
export const CAN = `can:`;
export const CANNOT = `cannot:`;
/** What it is asked, with what goes along as the node's text. */
export const DO = `do:`;

export type Hand = `previous` | `next` | `seek`;

export interface Plays {
    /** Heard now, or stopped where it could go on. */
    readonly going: boolean;
    readonly title?: string | undefined;
    readonly artist?: string | undefined;
    /** The address of its picture. */
    readonly art?: string | undefined;
    /** In seconds; how far it was as this was said. */
    readonly at: number;
    /** None where it has no end, as a broadcast has none. */
    readonly length?: number | undefined;
    readonly rate: number;
    readonly muted: boolean;
    readonly can: readonly Hand[];
}

export type Does =
    | { readonly do: `play` | `pause` | `next` | `previous` }
    | { readonly do: `seek`; readonly to: number }
    | { readonly do: `mute`; readonly on: boolean }
    /** Its page is out of sight, or in it again: a film goes on in a small window meanwhile. */
    | { readonly do: `out` | `in` };

/** In seconds: a chime, a click, a ringtone's first note. */
const SHORT = 5;
const LOOK_EVERY_MS = 1000;
/** A track gives way to the next with a moment of nothing between them. */
const BETWEEN_MS = 3000;
/** What a site is given to do as it was asked, before the player itself is told. */
const ANSWERS_WITHIN_MS = 400;
const LONGEST = 300;
/** Large enough for the panel's picture on a screen that shows two points as one. */
const ART = 192;

const SESSION: Readonly<Record<Hand, MediaSessionAction>> = { previous: `previoustrack`, next: `nexttrack`, seek: `seekto` };

const words = (text: string | undefined): string | undefined => {
    const said = text?.trim().slice(0, LONGEST);
    return said === undefined || said === `` ? undefined : said;
};

const sizeOf = ({ sizes }: MediaImage): number => Number.parseInt(sizes ?? ``, 10) || 0;

/** The smallest picture that is large enough, or else the largest. */
export const artOf = (pictures: readonly MediaImage[]): string | undefined => {
    const known = pictures.filter(({ src }) => /^https?:/u.test(src)).toSorted((left, right) => sizeOf(left) - sizeOf(right));
    return (known.find((picture) => sizeOf(picture) >= ART) ?? known.at(-1))?.src;
};

// How much of its sound was read, where the engine says: a film with none is a picture that moves.
const isSilent = (player: HTMLMediaElement): boolean =>
    player instanceof HTMLVideoElement && (player as { readonly webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount === 0;

const isHeard = (player: HTMLMediaElement): boolean => !player.paused && !player.muted && player.volume > 0 && !isSilent(player);

const isOut = (player: HTMLMediaElement): boolean => player.readyState === 0 || (player.paused && !player.isConnected && player.currentTime === 0);

export class Playing {
    #current: HTMLMediaElement | undefined;
    readonly #known = new WeakSet<HTMLMediaElement>();
    readonly #going = new Set<HTMLMediaElement>();
    readonly #can = new Set<string>();
    #hands: EventTarget | undefined;
    #said = ``;
    #looks: ReturnType<typeof setInterval> | undefined;
    #gone: ReturnType<typeof setTimeout> | undefined;

    readonly #say: (plays: Plays | undefined) => void;
    readonly #small: Small;
    constructor(say: (plays: Plays | undefined) => void, turned: (turn: Turn) => void = () => undefined) {
        this.#say = say;
        this.#small = new Small(turned);
    }

    /** `hands` is what the page's own world and this one alone know (`PLAYS`, `CAN`, `DO`). */
    handed(hands: EventTarget): void {
        this.#hands = hands;
        hands.addEventListener(PLAYS, (event) => {
            const player = (event as MouseEvent).relatedTarget;
            if (player instanceof HTMLMediaElement) {
                this.#knows(player);
            }
        });
        for (const action of Object.values(SESSION).concat(`play`, `pause`)) {
            hands.addEventListener(`${CAN}${action}`, () => this.#answers(action, true));
            hands.addEventListener(`${CANNOT}${action}`, () => this.#answers(action, false));
        }
    }

    /** One that plays by itself, with no word of the page's. */
    listen(): void {
        addEventListener(
            `playing`,
            ({ target }) => {
                if (target instanceof HTMLMediaElement) {
                    this.#knows(target);
                    this.#began(target);
                }
            },
            { capture: true },
        );
    }

    does(asked: Does): void {
        const player = this.#current;
        if (player === undefined) {
            return;
        }
        switch (asked.do) {
            case `play`:
                this.#asked(`play`);
                setTimeout(() => player.paused && void player.play().catch(() => undefined), this.#can.has(`play`) ? ANSWERS_WITHIN_MS : 0);
                break;
            case `pause`:
                this.#asked(`pause`);
                setTimeout(() => player.pause(), this.#can.has(`pause`) ? ANSWERS_WITHIN_MS : 0);
                break;
            case `next`:
            case `previous`:
                this.#asked(SESSION[asked.do]);
                break;
            case `seek`:
                if (!this.#asked(SESSION.seek, { seekTime: asked.to }) && Number.isFinite(player.duration)) {
                    player.currentTime = Math.min(Math.max(asked.to, 0), player.duration);
                }
                break;
            case `mute`:
                player.muted = asked.on;
                break;
            case `out`:
                if (isHeard(player)) {
                    void this.#small.out(player);
                }
                break;
            case `in`:
                void this.#small.back();
                break;
        }
    }

    /** Says it again: whoever heard it is another. */
    again(): void {
        this.#said = ``;
        if (this.#current !== undefined) {
            this.#tell();
        }
    }

    // Whether its site has a hand of its own for `action`, which was asked then.
    #asked(action: string, given: Readonly<Record<string, number>> = {}): boolean {
        const hands = this.#hands;
        if (hands === undefined || !this.#can.has(action)) {
            return false;
        }
        (hands as Comment).data = JSON.stringify(given);
        hands.dispatchEvent(new Event(`${DO}${action}`));
        return true;
    }

    #answers(action: string, can: boolean): void {
        if (can) {
            this.#can.add(action);
        } else {
            this.#can.delete(action);
        }
        if (this.#current !== undefined) {
            this.#tell();
        }
    }

    #knows(player: HTMLMediaElement): void {
        if (this.#known.has(player)) {
            return;
        }
        this.#known.add(player);
        this.#small.knows(player);
        player.addEventListener(`playing`, () => this.#began(player));
        for (const over of [`pause`, `ended`, `emptied`]) {
            player.addEventListener(over, () => this.#stopped(player));
        }
        for (const moved of [`seeked`, `ratechange`]) {
            player.addEventListener(moved, () => player === this.#current && this.#tell(true));
        }
        for (const changed of [`volumechange`, `durationchange`]) {
            player.addEventListener(changed, () => this.#look());
        }
        if (!player.paused) {
            this.#began(player);
        }
    }

    #began(player: HTMLMediaElement): void {
        this.#going.add(player);
        this.#looks ??= setInterval(() => this.#look(), LOOK_EVERY_MS);
        this.#look();
        if (player === this.#current) {
            this.#tell(true);
        }
    }

    #stopped(player: HTMLMediaElement): void {
        this.#going.delete(player);
        if (this.#going.size === 0) {
            clearInterval(this.#looks);
            this.#looks = undefined;
        }
        if (player !== this.#current) {
            return;
        }
        this.#tell(true);
        clearTimeout(this.#gone);
        this.#gone = setTimeout(() => {
            if (player === this.#current && isOut(player)) {
                this.#current = undefined;
                this.#said = ``;
                this.#say(undefined);
            }
        }, BETWEEN_MS);
    }

    // The one last begun that can be heard, unless the one before is heard still.
    #look(): void {
        const current = this.#current;
        if (current === undefined || !isHeard(current)) {
            const other = [...this.#going].findLast((player) => player !== current && this.#counts(player));
            if (other !== undefined) {
                this.#current = other;
                this.#tell(true);
                return;
            }
        }
        if (current !== undefined) {
            this.#tell();
        }
    }

    #counts(player: HTMLMediaElement): boolean {
        const isCall = player.srcObject instanceof MediaStream;
        return !isCall && isHeard(player) && (player.duration >= SHORT || (player.duration > 0 && this.#named() !== undefined));
    }

    #named(): MediaMetadata | undefined {
        return `mediaSession` in navigator ? (navigator.mediaSession.metadata ?? undefined) : undefined;
    }

    // What is said already is not said again, but for how far it is, where that `moved`.
    #tell(moved = false): void {
        const player = this.#current;
        if (player === undefined) {
            return;
        }
        const named = this.#named();
        const { duration, currentTime, paused, playbackRate, muted } = player;
        const plays: Plays = {
            going: !paused,
            title: words(named?.title),
            artist: words(named?.artist) ?? words(named?.album),
            art: artOf(named?.artwork ?? []),
            at: 0,
            length: Number.isFinite(duration) ? duration : undefined,
            rate: playbackRate,
            muted: muted || player.volume === 0,
            can: (Object.keys(SESSION) as Hand[]).filter((hand) => (hand === `seek` ? Number.isFinite(duration) : this.#can.has(SESSION[hand]))),
        };
        const said = JSON.stringify(plays);
        if (moved || said !== this.#said) {
            this.#said = said;
            this.#say({ ...plays, at: currentTime });
        }
    }
}
