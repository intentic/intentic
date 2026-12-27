import type { LiveSeat, S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import type { TypedT } from "@intentic/ui/i18n";
import type { CallPerson } from "../../models/calls/callSession";
import { callStanding, namesOf, seatLook, troubleWords } from "./callPeople";

const t = ((key: string, values?: Record<string, unknown>) => (values === undefined ? key : `${key}(${Object.values(values).join(`,`)})`)) as TypedT;
const seat = (id: string, more: Partial<LiveSeat> = {}): LiveSeat => ({ id, state: `in`, sandbox: `ops`, ...more });
const contact = { id: `c-ops`, fingerprint: `aa11`, name: `ops` } as S2sContact;

describe(`a face in a call`, () => {
    const caller = seat(`1`, { contact: `c-ops`, name: `Ada` });
    const colleague = seat(`2`, { contact: `c-ops`, name: `Bob` });

    it(`is the contact's for the first of theirs, and initials for everybody after`, () => {
        expect(seatLook(caller, [caller, colleague], [contact])).toEqual({ name: `Ada`, src: expect.stringContaining(`data:image/svg`) });
        expect(seatLook(colleague, [caller, colleague], [contact])).toEqual({ name: `Bob`, hue: expect.any(Number) });
    });

    it(`does not pass to somebody else once the first has left`, () => {
        const left = { ...caller, state: `left` as const };
        expect(seatLook(colleague, [left, colleague], [contact])).not.toHaveProperty(`src`);
    });

    it(`is the ringing sandbox's by name until somebody there answers`, () => {
        expect(seatLook(seat(`3`, { contact: `c-ops`, state: `ringing` }), [seat(`3`, { contact: `c-ops` })], [contact]).name).toBe(`ops`);
    });
});

it(`names one, two, and the first of many`, () => {
    expect([namesOf([`Ada`], t), namesOf([`Ada`, `Bob`], t), namesOf([`Ada`, `Bob`, `Cy`, `Di`], t)]).toEqual([`Ada`, `Ada, Bob`, `calls.andMore(Ada,3)`]);
});

describe(`what a call's one line says for its clock`, () => {
    const person = (state: CallPerson[`state`], health: CallPerson[`health`] = `good`) => ({ state, health });

    it(`is nothing while anybody is there and heard well`, () => {
        expect(callStanding([person(`connected`), person(`ringing`)])).toBeUndefined();
    });
    it.each([
        [[person(`ringing`)], `calls.ringing`],
        [[person(`ringing`), person(`connecting`)], `calls.connecting`],
        [[person(`reconnecting`)], `calls.reconnecting`],
        [[person(`blocked`)], `calls.blocked`],
        [[person(`connected`, `poor`)], `calls.weak`],
    ] as const)(`says how the way stands otherwise`, (people, words) => {
        expect(callStanding(people)).toBe(words);
    });
});

describe(`a call that did not happen`, () => {
    it(`says who did not take it and how, with the sandbox's own reason`, () => {
        const never = (more: Partial<LiveSeat>) => troubleWords({ kind: `notTaken`, seats: [seat(`1`, more)] }, t);
        expect(never({ state: `missed` })).toEqual({ title: `calls.trouble.missed(ops)` });
        expect(never({ state: `declined` })).toEqual({ title: `calls.trouble.declined(ops)` });
        expect(never({ state: `unreachable`, reason: `ops is from before calls` })).toEqual({ title: `calls.trouble.unreachable(ops)`, detail: `ops is from before calls` });
    });
});
