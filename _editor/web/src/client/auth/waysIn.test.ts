import "@intentic/testing/dom";
import { onOsScreen, waysInHere } from "./waysIn";

// Intentic OS's screen has no browser, so no sign-in surface there offers Google's own sign-in: Google goes through the
// reader's phone, and the emailed code is always there. Everywhere else the platform's ways in are offered as it says.

it(`offers the platform's ways in as they are anywhere but Intentic OS's screen`, () => {
    expect(waysInHere({ google: true, email: false }, false)).toEqual({ google: true, email: false, phone: false });
    expect(waysInHere({ google: true, email: true }, false)).toEqual({ google: true, email: true, phone: false });
    expect(waysInHere({ google: false, email: true }, false)).toEqual({ google: false, email: true, phone: false });
});

it(`offers Google on Intentic OS's screen only through the phone, and always the emailed code`, () => {
    expect(waysInHere({ google: true, email: true }, true)).toEqual({ google: false, email: true, phone: true });
    // A platform that says Google only (or could not be asked): the email form anyway, beside the phone.
    expect(waysInHere({ google: true, email: false }, true)).toEqual({ google: false, email: true, phone: true });
    // A platform without Google: nothing for the phone to finish.
    expect(waysInHere({ google: false, email: true }, true)).toEqual({ google: false, email: true, phone: false });
});

it(`knows Intentic OS's screen by every page of its app, and by the one with the bar in an app from before`, () => {
    const app = { version: `1.0.0`, installId: `id`, update: null };
    try {
        for (const [said, there] of [
            [undefined, false],
            [app, false],
            [{ ...app, osScreen: true }, true],
            [{ ...app, osShell: true }, true],
        ] as const) {
            window.__INTENTIC_DESKTOP__ = said;
            expect(onOsScreen()).toBe(there);
        }
    } finally {
        delete window.__INTENTIC_DESKTOP__;
    }
});
