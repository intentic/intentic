import { sandboxSummary } from "../../../testing/sandboxSummary";
import { cloudOffered, firstCloudAsked, pickAsked } from "./firstCloud";
import { COMMAND, HOSTED } from "./useAddSandbox";

// When "Start in your browser" is answered by making the sandbox, and when by the form.

const ask = { machine: `hosted`, tier: undefined } as const;

it(`makes one at once only for an account whose list was read and is empty`, () => {
    expect([firstCloudAsked(ask, []), firstCloudAsked(ask, undefined), firstCloudAsked(ask, [sandboxSummary({ id: `row1` })])]).toEqual([true, false, false]);
});

it(`asks first where a plan was named, or no machine of ours was`, () => {
    expect([firstCloudAsked({ ...ask, tier: `standard` }, []), firstCloudAsked({ machine: undefined, tier: undefined }, [])]).toEqual([false, false]);
});

it(`asks first where this account cannot have a machine of ours right now`, () => {
    const hosted = { value: HOSTED, label: `Intentic`, icon: `cloud` as const };
    const command = { value: COMMAND, label: `A command`, icon: `terminal` as const };
    expect([cloudOffered([hosted, command]), cloudOffered([command]), cloudOffered([])]).toEqual([true, false, false]);
});

describe(`the pick an address asks for`, () => {
    it(`is a machine of ours, or the command the site's "Get the command" promises`, () => {
        expect(pickAsked(`hosted`, false)).toBe(HOSTED);
        expect(pickAsked(`mine`, false)).toBe(COMMAND);
        expect([pickAsked(undefined, false), pickAsked(`else`, false)]).toEqual([undefined, undefined]);
    });

    it(`leaves the app its own computer, which needs no command`, () => {
        expect(pickAsked(`mine`, true)).toBeUndefined();
        expect(pickAsked(`hosted`, true)).toBe(HOSTED);
    });
});
