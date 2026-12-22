import type { SuiteCheck } from "@intentic/network-protocol";
import { rememberingVerifier } from "./suite-verify.js";

/* THE NODE'S SIGNATURE CHECKS, REMEMBERED: a check that passed is not run again, whatever asks it, while one that failed
   is, and a check that differs in any part is a check of its own. */

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);
const check = (message: Uint8Array): SuiteCheck => ({ suite: `hsig/1`, domain: `s2s/2:ext`, message, signature: bytes(9, 9), publicKey: bytes(7, 7) });

describe(`the node's signature checks`, () => {
    it(`runs a check that passed once, asks one that failed again, and tells checks apart by every part`, () => {
        const asked: string[] = [];
        const verify = rememberingVerifier((each) => {
            asked.push([...each.message].join(`.`));
            return each.message[0] === 1;
        });
        expect([verify(check(bytes(1, 2))), verify(check(bytes(1, 2))), verify(check(bytes(1, 2)))]).toEqual([true, true, true]);
        expect([verify(check(bytes(0))), verify(check(bytes(0)))]).toEqual([false, false]);
        // The same bytes split another way between key, signature and message are another check.
        expect(verify({ ...check(bytes(1, 2)), publicKey: bytes(7, 7, 9), signature: bytes(9) })).toBe(true);
        expect(asked).toEqual([`1.2`, `0`, `0`, `1.2`]);
    });

    it(`keeps only the latest checks that passed`, () => {
        let runs = 0;
        const verify = rememberingVerifier(() => {
            runs += 1;
            return true;
        }, 2);
        for (const first of [1, 2, 3, 1]) {
            verify(check(bytes(first)));
        }
        expect(runs).toBe(4);
    });
});
