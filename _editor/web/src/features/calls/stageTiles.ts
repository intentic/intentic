import type { LiveSeat, S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import type { TypedT } from "@intentic/ui/i18n";
import type { CallLink, Shows } from "../../models/calls/callLink";
import type { CallPerson } from "../../models/calls/callSession";
import { type FaceLook, seatLook, seatName, standingOf } from "./callPeople";

// WHAT A CALL'S STAGE SHOWS: a tile for each person, one more for each screen somebody shares, and the reader's own while
// their camera is on. Pure, so tested by value (stageTiles.test.ts).

export interface StageTile {
    readonly key: string;
    readonly kind: `face` | `screen`;
    readonly own: boolean;
    readonly look: FaceLook;
    /** The picture, while there is one to show. */
    readonly stream: MediaStream | undefined;
    readonly link: CallLink | undefined;
    /** What is wrong with the way to them, or not there yet: a message's key. */
    readonly standing: string | undefined;
    /** Their microphone is off. */
    readonly silent: boolean;
    /** Drawn as a mirror would, which is how a person knows their own face. */
    readonly mirrored: boolean;
}

/** The reader, as their own tile needs them. */
export interface Myself {
    readonly name: string;
    readonly src?: string | undefined;
    readonly face: MediaStream | undefined;
    readonly muted: boolean;
    readonly facing: `user` | `environment` | undefined;
}

export const screenKey = (seat: string): string => `${seat}:screen`;
const present = (person: CallPerson, what: keyof Shows): boolean => person.shows[what] && person.state !== `ringing`;

/** `seats` is every seat of the call, those left among them (callPeople.ts `seatLook`). */
export const stageTiles = (people: readonly CallPerson[], seats: readonly LiveSeat[], known: readonly S2sContact[], me: Myself, t: TypedT): StageTile[] => {
    const screens = people
        .filter((person) => present(person, `screen`))
        .map(
            ({ seat, link }): StageTile => ({
                key: screenKey(seat.id),
                kind: `screen`,
                own: false,
                look: { name: t(`calls.screenOf`, { name: seatName(seat) }) },
                stream: link?.screen,
                link,
                standing: undefined,
                silent: false,
                mirrored: false,
            }),
        );
    const faces = people.map(
        (person): StageTile => ({
            key: person.seat.id,
            kind: `face`,
            own: false,
            look: seatLook(person.seat, seats, known),
            stream: present(person, `camera`) ? person.link?.person : undefined,
            link: person.link,
            standing: standingOf(person),
            silent: person.state === `connected` && !person.shows.voice,
            mirrored: false,
        }),
    );
    const own: StageTile[] =
        me.face === undefined
            ? []
            : [
                  {
                      key: `me`,
                      kind: `face`,
                      own: true,
                      look: { name: t(`calls.you`), ...(me.src === undefined ? {} : { src: me.src }) },
                      stream: me.face,
                      link: undefined,
                      standing: undefined,
                      silent: me.muted,
                      mirrored: me.facing !== `environment`,
                  },
              ];
    return [...screens, ...faces, ...own];
};

/** Which tile has the room: the one the reader pressed while it is there, else the newest screen shared, else none. */
export const largeTile = (tiles: readonly StageTile[], pressed: string | undefined, screens: readonly string[]): string | undefined =>
    tiles.some((tile) => tile.key === pressed) ? pressed : pressed === EVERYONE ? undefined : screens.findLast((key) => tiles.some((tile) => tile.key === key));
/** Pressed back from a large tile: everybody alike, a screen among them. */
export const EVERYONE = `everyone`;
