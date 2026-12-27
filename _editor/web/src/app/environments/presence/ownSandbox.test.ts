import "@intentic/testing/dom";
import { inSetup } from "../../../testing/inSetup";
import { canMakeOwnAgain, isOwnSandbox, type OwnSandbox, useOwnSandbox } from "./ownSandbox";

// The sandbox an Intentic OS PC came with, as the app says it to the page (its own_sandbox.rs `script`).

const say = (own: OwnSandbox | null | undefined): void => {
    Object.assign(window, { __INTENTIC_OWN_SANDBOX__: own });
    window.dispatchEvent(new Event(`intentic-own-sandbox`));
};
afterEach(() => {
    say(undefined);
    Object.assign(window, { __INTENTIC_DESKTOP__: undefined });
});

it(`has it from the start and follows it, until the caller is gone`, () => {
    say({ id: `own`, name: `Office PC`, making: {} });
    const { result: own, stop } = inSetup(useOwnSandbox);
    expect(own.value?.making).toEqual({});
    say({ id: `s1`, name: `Office PC` });
    expect(own.value).toEqual({ id: `s1`, name: `Office PC` });
    expect([isOwnSandbox(`s1`), isOwnSandbox(`own`), isOwnSandbox(undefined)]).toEqual([true, false, false]);
    stop();
    say(null);
    expect(own.value?.id).toBe(`s1`);
});

it(`is none on a computer that came with none, or in an app from before it`, () => {
    say(null);
    expect(inSetup(useOwnSandbox).result.value).toBeUndefined();
    expect(isOwnSandbox(`s1`)).toBe(false);
    expect(canMakeOwnAgain()).toBe(false);
});
