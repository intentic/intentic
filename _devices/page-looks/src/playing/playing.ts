// WHAT PLAYS IN A DOCUMENT, and the few things a person does with it from outside the page: the strip's now-playing sign and
// the keyboard's own keys (the app's browser/playing.rs). What is playing is said in the web's own words for it
// (`navigator.mediaSession`): a site that names its track there, as every music service does, is named here, and one that
// answers "next track" is asked for the next.
//
// A sound that is over before anybody could reach for it is not among them, nor one nobody hears, nor a call.
//
// ONE THAT BREAKS OFF stays, and says so: its site gave it up in the middle, or the connection did, and what the page says of
// that may be under another window or in a tab nobody looks at. It goes as something plays again, or its reader is at the page.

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
    /** It stopped in the middle, and nobody asked it to: `at` is where. */
    readonly broke?: true | undefined;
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
/** Whoever did something at the page this shortly before a track stopped has stopped it, or sees there what became of it. */
const THERE_MS = 5000;
/** The same of a pointer on the player itself, as over a picture that plays while it is pointed at. */
const POINTS_MS = 1000;
/** In seconds: a site may let go of a track this shortly before its end, which was no end in the middle. */
const NEAR_END = 5;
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
    /** What was last heard of the current one, while it was. */
    #heard: Plays | undefined;
    #broke = false;
    /** Until when what stops is the doing of somebody at the page, or of whoever asked for something from outside of it. */
    #there = Number.NEGATIVE_INFINITY;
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
        const heeds = { capture: true, passive: true };
        for (const done of [`pointerdown`, `wheel`, `keydown`]) {
            addEventListener(
                done,
                () => {
                    this.#isThere(THERE_MS);
                    if (this.#broke) {
                        this.#over();
                    }
                },
                heeds,
            );
        }
        addEventListener(
            `pointermove`,
            ({ clientX, clientY }: PointerEvent) => {
                const on = this.#current?.getBoundingClientRect();
                if (on !== undefined && clientX >= on.left && clientX <= on.right && clientY >= on.top && clientY <= on.bottom) {
                    this.#isThere(POINTS_MS);
                }
            },
            heeds,
        );
    }

    does(asked: Does): void {
        const player = this.#current;
        if (player === undefined) {
            return;
        }
        this.#isThere(THERE_MS);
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
        player.addEventListener(`ended`, () => player === this.#current && (this.#heard = undefined));
        player.addEventListener(`error`, () => player === this.#current && this.#stopped(player));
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
        this.#broke &&= player !== this.#current;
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
        const isAsked = performance.now() < this.#there;
        this.#tell(true);
        clearTimeout(this.#gone);
        this.#gone = setTimeout(() => {
            if (player !== this.#current) {
                return;
            }
            if (!isOut(player) && player.error === null) {
                // Stopped where it can go on: what its site does with it later breaks nothing off.
                this.#heard = player.paused ? undefined : this.#heard;
            } else if (!isAsked && this.#isMidway()) {
                this.#broke = true;
                this.#tell(true);
            } else {
                this.#over();
            }
        }, BETWEEN_MS);
    }

    // Heard until just now, and not at its end.
    #isMidway(): boolean {
        const heard = this.#heard;
        return heard !== undefined && !(heard.length !== undefined && heard.at > heard.length - NEAR_END);
    }

    #isThere(ms: number): void {
        this.#there = Math.max(this.#there, performance.now() + ms);
    }

    #over(): void {
        this.#current = undefined;
        this.#heard = undefined;
        this.#broke = false;
        this.#said = ``;
        this.#say(undefined);
    }

    // The one last begun that can be heard, unless the one before is heard still.
    #look(): void {
        const current = this.#current;
        if (current === undefined || !isHeard(current)) {
            const other = [...this.#going].findLast((player) => player !== current && this.#counts(player));
            if (other !== undefined) {
                this.#current = other;
                this.#broke = false;
                this.#heard = undefined;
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
        if (this.#broke && this.#heard !== undefined) {
            // The player is empty, and its site may have taken the name back.
            const can = this.#heard.can.filter((hand) => hand !== `seek`);
            const plays: Plays = { ...this.#heard, going: false, can, broke: true };
            const said = JSON.stringify(plays);
            if (said !== this.#said) {
                this.#said = said;
                this.#say(plays);
            }
            return;
        }
        const named = this.#named();
        const { duration, currentTime, paused, playbackRate, muted } = player;
        const plays: Plays = {
            going: !paused && player.error === null,
            title: words(named?.title),
            artist: words(named?.artist) ?? words(named?.album),
            art: artOf(named?.artwork ?? []),
            at: 0,
            length: Number.isFinite(duration) ? duration : undefined,
            rate: playbackRate,
            muted: muted || player.volume === 0,
            can: (Object.keys(SESSION) as Hand[]).filter((hand) => (hand === `seek` ? Number.isFinite(duration) : this.#can.has(SESSION[hand]))),
        };
        if (plays.going) {
            this.#heard = isHeard(player) ? { ...plays, at: currentTime } : undefined;
        }
        const said = JSON.stringify(plays);
        if (moved || said !== this.#said) {
            this.#said = said;
            this.#say({ ...plays, at: currentTime });
        }
    }
}
