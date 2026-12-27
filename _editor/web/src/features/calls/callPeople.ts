import type { LiveSeat, S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import type { TypedT } from "@intentic/ui/i18n";
import { identityHue } from "../../lib/identityHue";
import type { CallPerson } from "../../models/calls/callSession";
import type { CallTrouble } from "../../models/calls/useCalls";
import { sandboxAvatar } from "../../models/messages/sandboxFace";

// WHO IS IN A CALL, as its tiles, its card and its notices name and draw them. Pure, so tested by value (callPeople.test.ts).

/** What an <Avatar> wears. */
export interface FaceLook {
    readonly name: string;
    readonly src?: string;
    readonly hue?: number;
}

/** Who sits there once somebody does; the sandbox that rings until then. */
export const seatName = (seat: Pick<LiveSeat, `name` | `sandbox`>): string => seat.name ?? seat.sandbox;

/**
 * The face a seat wears: its contact's, the one its conversation has. Only the first of the call's seats at a contact wears
 * it, whoever has left since: a colleague of theirs, or somebody the host rang whom this sandbox knows only through it,
 * wears their initials, so no two look alike.
 */
export const seatLook = (seat: LiveSeat, seats: readonly LiveSeat[], known: readonly S2sContact[]): FaceLook => {
    const name = seatName(seat);
    const contact = known.find((each) => each.id === seat.contact);
    const first = seats.find((each) => each.contact === seat.contact)?.id === seat.id;
    return contact !== undefined && first ? { name, ...sandboxAvatar(contact.fingerprint, contact.id) } : { name, hue: identityHue(name) };
};

/** Everybody in one line: a name, two, or the first and how many more. */
export const namesOf = (names: readonly string[], t: TypedT): string => {
    const [first = ``, second] = names;
    return names.length > 2 ? t(`calls.andMore`, { name: first, count: names.length - 1 }) : second === undefined ? first : `${first}, ${second}`;
};

const STANDING: Partial<Record<CallPerson[`state`], string>> = {
    ringing: `calls.ringing`,
    connecting: `calls.connecting`,
    reconnecting: `calls.reconnecting`,
    blocked: `calls.blocked`,
};
/** What there is to say of the way to somebody; nothing while they are simply there. */
export const standingOf = (person: Pick<CallPerson, `state` | `health`>): string | undefined =>
    STANDING[person.state] ?? (person.health === `poor` ? `calls.weak` : undefined);

/** What the whole call's one line says in place of its clock: how the one it depends on stands. */
export const callStanding = (people: readonly Pick<CallPerson, `state` | `health`>[]): string | undefined => {
    const [first] = people;
    if (first === undefined || people.some((person) => person.state === `connected` && person.health !== `poor`)) {
        return undefined;
    }
    return standingOf(people.find((person) => person.state !== `ringing`) ?? first);
};

/** What went wrong, in one sentence, and the sandbox's own words for it where it had some. */
export const troubleWords = (what: CallTrouble, t: TypedT): { readonly title: string; readonly detail?: string } => {
    if (what.kind === `refused`) {
        return { title: t(`calls.trouble.refused`), detail: what.words };
    }
    if (what.kind !== `notTaken`) {
        return { title: t(`calls.trouble.${what.kind}`) };
    }
    const name = namesOf(what.seats.map((seat) => seat.sandbox), t);
    const [seat] = what.seats;
    const state = seat?.state === `declined` || seat?.state === `unreachable` ? seat.state : `missed`;
    return { title: t(`calls.trouble.${state}`, { name }), ...(seat?.reason === undefined ? {} : { detail: seat.reason }) };
};
