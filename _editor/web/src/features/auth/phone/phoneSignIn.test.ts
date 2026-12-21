import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createHash } from "node:crypto";
import { effectScope, ref } from "vue";
import { openedOnPhone, phoneSignInLink } from "./phoneLink";
import { challengeOf, mintPhoneAttempt, PHONE_ATTEMPT_MS, PHONE_POLL_MS, usePhoneSignIn } from "./phoneSignIn";

// Intentic OS's screen signs in through the reader's phone: it mints the desktop hand-off's attempt itself, shows
// /desktop-auth as a code, and asks the platform for the hand-off the phone parks under the challenge.

// The platform's half (desktop.routes.ts `pending`), handed in where the page asks it.
const pending = jest.fn<(verifier: string) => Promise<{ handoff?: string }>>();

// The platform's own reckoning (desktop.routes.ts `challengeOf`), which the page's has to match to the byte.
const platformChallenge = (verifier: string): string => createHash(`sha256`).update(verifier).digest(`base64url`);

describe(`the attempt`, () => {
    it(`keys the hand-off by the challenge the platform computes from the verifier`, async () => {
        for (const verifier of [`a`.repeat(43), `0123456789-_abcdefghijklmnopqrstuvwxyzABCDEFG`]) {
            expect(await challengeOf(verifier)).toBe(platformChallenge(verifier));
        }
    });

    it(`holds a verifier the contract takes, and its challenge, and never puts the verifier in the link`, async () => {
        const attempt = await mintPhoneAttempt(`https://app.example.org`, `/`, 1_000);

        // desktop.pending and desktop.redeem take 43 to 128 characters; desktop.handoff's challenge 43 to 64.
        expect(attempt.verifier).toMatch(/^[\w-]{43}$/);
        expect(attempt.challenge).toBe(platformChallenge(attempt.verifier));
        expect(attempt.link).not.toContain(attempt.verifier);
        expect(attempt.expiresAt).toBe(1_000 + PHONE_ATTEMPT_MS);
        const second = await mintPhoneAttempt(`https://app.example.org`, `/`);
        expect(second.verifier).not.toBe(attempt.verifier);
    });

    it(`opens /desktop-auth on this page's origin and base, marked as the phone's`, () => {
        const link = new URL(phoneSignInLink(`https://app.example.org`, `/`, `nonce`, `chal`));
        expect(`${link.origin}${link.pathname}`).toBe(`https://app.example.org/desktop-auth`);
        expect(Object.fromEntries(link.searchParams)).toEqual({ state: `nonce`, challenge: `chal`, phone: `1` });

        expect(new URL(phoneSignInLink(`http://demo.localhost:5000`, `/demo/`, `n`, `c`)).pathname).toBe(`/demo/desktop-auth`);
    });

    // The phone's page reads the mark the screen wrote, and nothing else makes it a phone's.
    it(`is known on the phone by its mark alone`, () => {
        const link = new URL(phoneSignInLink(`https://app.example.org`, `/`, `nonce`, `chal`));
        expect(openedOnPhone(Object.fromEntries(link.searchParams))).toBe(true);
        expect(openedOnPhone({ state: `nonce`, challenge: `chal` })).toBe(false);
        expect(openedOnPhone({ phone: `yes` })).toBe(false);
    });
});

describe(`the wait`, () => {
    beforeEach(() => {
        jest.useFakeTimers();
        pending.mockReset().mockResolvedValue({});
    });
    afterEach(() => jest.useRealTimers());

    // The mint awaits WebCrypto, which no fake clock moves: yield until the code is drawn.
    const drawn = async (phone: { readonly attempt: { readonly value: unknown } }): Promise<void> => {
        for (let tries = 0; phone.attempt.value === undefined && tries < 100; tries += 1) {
            await advanceTimersByTimeAsync(0);
        }
    };

    const started = async (active = ref(true)) => {
        const arrive = jest.fn<(handoff: string, verifier: string) => Promise<void>>().mockResolvedValue(undefined);
        const scope = effectScope();
        const phone = scope.run(() => usePhoneSignIn(active, arrive, pending))!;
        await drawn(phone);
        return { phone, arrive, active, stop: () => scope.stop() };
    };

    it(`draws a code, asks the platform by the verifier, and hands over what the phone parked`, async () => {
        const { phone, arrive, stop } = await started();
        const held = phone.attempt.value!;
        expect(phone.code.value).toContain(`<svg`);

        await advanceTimersByTimeAsync(PHONE_POLL_MS);
        expect(pending).toHaveBeenLastCalledWith(held.verifier);
        expect(arrive).not.toHaveBeenCalled();

        pending.mockResolvedValue({ handoff: `row-1` });
        await advanceTimersByTimeAsync(PHONE_POLL_MS);
        expect(arrive).toHaveBeenCalledWith(`row-1`, held.verifier);
        // Spent: the code goes, and nothing asks again.
        expect(phone.attempt.value).toBeUndefined();
        const asked = pending.mock.calls.length;
        await advanceTimersByTimeAsync(PHONE_POLL_MS * 3);
        expect(pending.mock.calls.length).toBe(asked);
        stop();
    });

    it(`drops the code at the end of its life, and a press draws a new one`, async () => {
        const { phone, stop } = await started();
        const first = phone.attempt.value!;

        await advanceTimersByTimeAsync(PHONE_ATTEMPT_MS + PHONE_POLL_MS);
        expect({ expired: phone.expired.value, attempt: phone.attempt.value }).toEqual({ expired: true, attempt: undefined });
        const asked = pending.mock.calls.length;
        await advanceTimersByTimeAsync(PHONE_POLL_MS * 3);
        expect(pending.mock.calls.length).toBe(asked);

        const renewing = phone.renew();
        await drawn(phone);
        await renewing;
        expect(phone.expired.value).toBe(false);
        expect(phone.attempt.value?.verifier).not.toBe(first.verifier);
        stop();
    });

    it(`forgets the attempt when it is put away`, async () => {
        const { phone, active, stop } = await started();

        active.value = false;
        await advanceTimersByTimeAsync(0);
        expect(phone.attempt.value).toBeUndefined();
        const asked = pending.mock.calls.length;
        await advanceTimersByTimeAsync(PHONE_POLL_MS * 3);
        expect(pending.mock.calls.length).toBe(asked);
        stop();
    });
});
