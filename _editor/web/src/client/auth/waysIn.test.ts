import { waysInHere } from "./waysIn";

// Intentic OS's screen has no browser, so no sign-in surface there offers Google, and the emailed code is always there;
// everywhere else the platform's ways in are offered as it says.

it(`offers the platform's ways in as they are anywhere but Intentic OS's screen`, () => {
    expect(waysInHere({ google: true, email: false }, false)).toEqual({ google: true, email: false, googleWithheld: false });
    expect(waysInHere({ google: true, email: true }, false)).toEqual({ google: true, email: true, googleWithheld: false });
    expect(waysInHere({ google: false, email: true }, false)).toEqual({ google: false, email: true, googleWithheld: false });
});

it(`never offers Google on Intentic OS's screen, and always the emailed code`, () => {
    expect(waysInHere({ google: true, email: true }, true)).toEqual({ google: false, email: true, googleWithheld: true });
    // A platform that says Google only (or could not be asked): the email form anyway, and the screen says why.
    expect(waysInHere({ google: true, email: false }, true)).toEqual({ google: false, email: true, googleWithheld: true });
    // Nothing was taken away, so there is nothing to explain.
    expect(waysInHere({ google: false, email: true }, true)).toEqual({ google: false, email: true, googleWithheld: false });
});
