import { createSignInCodes } from "./sign-in-code.js";

// A code read off the machine's terminal and typed on another device: once, within ten minutes, for the owner it names,
// with every try counted against whoever makes it.
describe("one-time sign-in codes", () => {
    const clockFrom = (start: number) => {
        let clock = start;
        return { now: () => clock, advance: (ms: number) => (clock += ms) };
    };

    it("opens one session for the owner it was made for, however it is typed", () => {
        // Every character a 1 or a 0, so the letters people mistake for them are read back as the digits.
        let at = 0;
        const picked = createSignInCodes(Date.now, () => at++ % 2);
        expect(picked.mint("o@x.dev").code).toBe("01010-10101");
        expect(picked.redeem("oiolo-1oLoI")).toEqual({ kind: "signed-in", email: "o@x.dev" });
        const codes = createSignInCodes();
        const minted = codes.mint("o@x.dev");
        expect(minted.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/u);
        expect(codes.redeem(` ${minted.code.toLowerCase().replace("-", " ")} `)).toEqual({ kind: "signed-in", email: "o@x.dev" });
        expect(codes.redeem(minted.code)).toEqual({ kind: "refused" });
    });

    it("stops working after ten minutes", () => {
        const clock = clockFrom(1_000);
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

    it("lets a caller ten tries at once, then one every six seconds, and holds nobody else to that", () => {
        const clock = clockFrom(0);
        const codes = createSignInCodes(clock.now);
        const minted = codes.mint("o@x.dev");
        for (let n = 0; n < 10; n++) {
            expect(codes.redeem("AAAAA-AAAAA", "203.0.113.7").kind).toBe("refused");
        }
        expect(codes.redeem(minted.code, "203.0.113.7")).toEqual({ kind: "throttled" });
        clock.advance(6_000);
        expect(codes.redeem("AAAAA-AAAAA", "203.0.113.7")).toEqual({ kind: "refused" });
        expect(codes.redeem("AAAAA-AAAAA", "203.0.113.7")).toEqual({ kind: "throttled" });
        expect(codes.redeem(minted.code, "198.51.100.9")).toEqual({ kind: "signed-in", email: "o@x.dev" });
    });

    // Before 2026-12-24 ten wrong tries a minute from anywhere kept the owner's own code from ever being read.
    it("reads the owner's code beside a stranger who never stops guessing, seen or not by address", () => {
        const clock = clockFrom(0);
        const codes = createSignInCodes(clock.now);
        const minted = codes.mint("o@x.dev");
        for (let second = 0; second < 60; second++) {
            for (let n = 0; n < 50; n++) {
                codes.redeem("AAAAA-AAAAA");
            }
            clock.advance(1000);
        }
        expect(codes.redeem(minted.code)).toEqual({ kind: "signed-in", email: "o@x.dev" });
    });

    it("holds everybody together to a rate nobody guesses a code at", () => {
        const codes = createSignInCodes(clockFrom(0).now);
        codes.mint("o@x.dev");
        const kinds = Array.from({ length: 1001 }, (_, n) => codes.redeem("AAAAA-AAAAA", `10.0.${String(n >> 8)}.${String(n & 255)}`).kind);
        expect(kinds.filter((kind) => kind === "refused").length).toBe(1000);
        expect(kinds.at(-1)).toBe("throttled");
    });

    it("counts nothing while no code waits to be typed", () => {
        const codes = createSignInCodes(clockFrom(0).now);
        for (let n = 0; n < 2000; n++) {
            expect(codes.redeem("AAAAA-AAAAA", "203.0.113.7").kind).toBe("refused");
        }
        expect(codes.redeem(codes.mint("o@x.dev").code, "203.0.113.7").kind).toBe("signed-in");
    });
});
