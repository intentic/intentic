import { codeDigits, codeSpent, emailCodeError, type EmailCodeRefusal, refusalOf } from "./emailCode";

// The platform's answers to a mailed code, named so the screens can say what to do: wait, retype, or ask for a new one.
// Everything else is said in the platform's own words.

describe(`refusalOf`, () => {
    it(`names the rate limit by its status, whatever the code says`, () => {
        expect(refusalOf({ status: 429, code: `INVALID_OTP` })).toBe(`rate-limited`);
    });

    it(`names the email-OTP plugin's own codes`, () => {
        expect([`INVALID_OTP`, `OTP_EXPIRED`, `TOO_MANY_ATTEMPTS`].map((code) => refusalOf({ status: 400, code }))).toEqual([
            `invalid`,
            `expired`,
            `too-many-attempts`,
        ]);
    });
});

describe(`emailCodeError`, () => {
    // Entering codes too fast is the same status as asking for them too fast, and another sentence.
    it(`says a rate limit as what the caller was doing`, () => {
        expect(emailCodeError({ status: 429 }, `Couldn't sign in.`, `Too many tries at once.`).message).toBe(`Too many tries at once.`);
    });
});

describe(`the code itself`, () => {
    // A code is good for another try after a typo; it is used up only once it ran out or was guessed at too often.
    it(`is spent only by running out or by too many tries`, () => {
        const refusals: readonly EmailCodeRefusal[] = [`expired`, `too-many-attempts`, `invalid`, `rate-limited`, `failed`];
        expect(refusals.map((refusal) => codeSpent(refusal))).toEqual([
            true,
            true,
            false,
            false,
            false,
        ]);
    });

    it(`is six digits, whatever was pasted around them`, () => {
        expect(codeDigits(` 123-456 `)).toBe(`123456`);
        expect(codeDigits(`12345678`)).toBe(`123456`);
        expect(codeDigits(`abc`)).toBe(``);
    });
});
