import { createSignInCodes, normalizeCode } from "./sign-in-code.js";

// A code read off the machine's terminal and typed on another device: once, within ten minutes, for the owner it names,
// with every try counted against everyone's shared allowance.
describe("one-time sign-in codes", () => {
    const at = (start: number) => {
        let clock = start;
        return { now: () => clock, advance: (ms: number) => (clock += ms) };
    };

    it("opens one session for the owner it was made for, however it is typed", () => {
        const codes = createSignInCodes();
        const minted = codes.mint("o@x.dev");
        expect(minted.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/u);
        expect(codes.redeem(` ${minted.code.toLowerCase().replace("-", " ")} `)).toEqual({ kind: "signed-in", email: "o@x.dev" });
        expect(codes.redeem(minted.code)).toEqual({ kind: "refused" });
    });

    it("reads the letters people mistake for digits as the digits", () => {
        expect(normalizeCode("o1l2i-3abc")).toBe("011213ABC");
    });

    it("stops working after ten minutes", () => {
        const clock = at(1_000);
        const codes = createSignInCodes(clock.now);
        const minted = codes.mint("o@x.dev");
        expect(minted.expiresAt).toBe(1_000 + 10 * 60 * 1000);
        clock.advance(10 * 60 * 1000);
        expect(codes.redeem(minted.code)).toEqual({ kind: "refused" });
    });

    it("keeps at most five waiting, the oldest let go first", () => {
        const codes = createSignInCodes();
        const minted = Array.from({ length: 6 }, () => codes.mint("o@x.dev"));
        expect(codes.redeem(minted[0]!.code)).toEqual({ kind: "refused" });
        expect(codes.redeem(minted[5]!.code)).toEqual({ kind: "signed-in", email: "o@x.dev" });
    });

    it("lets ten tries through at once, then one every six seconds, for everyone", () => {
        const clock = at(0);
        const codes = createSignInCodes(clock.now);
        const minted = codes.mint("o@x.dev");
        for (let n = 0; n < 10; n++) {
            expect(codes.redeem("AAAAA-AAAAA").kind).toBe("refused");
        }
        expect(codes.redeem(minted.code)).toEqual({ kind: "throttled" });
        clock.advance(6_000);
        expect(codes.redeem(minted.code)).toEqual({ kind: "signed-in", email: "o@x.dev" });
        expect(codes.redeem("AAAAA-AAAAA")).toEqual({ kind: "throttled" });
    });
});
