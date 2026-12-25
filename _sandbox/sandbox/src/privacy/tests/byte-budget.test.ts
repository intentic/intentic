import { DEFAULT_PRIVACY_SHIELD } from "@intentic/sandbox-contract/schemas/privacy";
import { byteBudgeted, stringBytes } from "../byte-budget.js";
import { createReadingMemo } from "../gateway/request-shield.js";
import { createSentForms, sentScope } from "../gateway/sent-forms.js";
import { createMasker, createMaskMemo, type MaskMemo } from "../masker.js";
import { maskerOver, privacySliceFake } from "../privacy-slice.testing.js";

describe("byteBudgeted", () => {
    test("drops the least recently used first, and holds what it keeps under the budget in bytes, not characters", () => {
        const kept = byteBudgeted<string>(2_000, stringBytes);
        kept.set("latin", "é".repeat(700));
        kept.set("wide", "→".repeat(300));
        // 160 bytes an entry: 860 and 760 fit, and a read makes the first the newest.
        expect(kept.get("latin")).toBe("é".repeat(700));
        kept.set("next", "x".repeat(500));
        expect([kept.get("latin")?.length, kept.get("wide"), kept.get("next")?.length]).toEqual([700, undefined, 500]);
    });

    test("a value set again is counted once, and entries of no size of their own are still bounded", () => {
        const kept = byteBudgeted<string>(1_600, stringBytes);
        for (let index = 0; index < 50; index += 1) {
            kept.set("same", "x".repeat(1_000));
        }
        expect(kept.get("same")).toHaveLength(1_000);
        for (let index = 0; index < 50; index += 1) {
            kept.set(`empty ${index}`, "");
        }
        expect(Array.from({ length: 50 }, (_, index) => kept.get(`empty ${index}`)).filter((value) => value !== undefined)).toHaveLength(10);
    });
});

// A masked PDF re-sent with every request of a turn must be there each time, and eight of the largest must not be.
test("the shield's masked pictures are kept by their weight: many small ones or a few large ones, and that nothing came of one", () => {
    const { paintedPdfs, painted } = createReadingMemo();
    const large = "A".repeat(24 * 1024 * 1024);
    for (const key of ["one", "two", "three"]) {
        paintedPdfs.set(key, large);
    }
    expect([paintedPdfs.get("one"), paintedPdfs.get("two")?.length, paintedPdfs.get("three")?.length]).toEqual([null, large.length, large.length]);
    for (let index = 0; index < 100; index += 1) {
        painted.set(`small ${index}`, { mediaType: "image/png", data: "A".repeat(100_000) });
    }
    expect(painted.get("small 0")?.data).toHaveLength(100_000);
    painted.set("not an image", undefined);
    expect([painted.get("not an image"), painted.get("never seen")]).toEqual([undefined, null]);
});

/* A STRING NOTHING WAS MASKED IN IS NOT KEPT TWICE, because the shield held a copy of every conversation's whole text. */
describe("what the shield remembers of a string it left as it was", () => {
    test("the memo keeps no copy of it, and answers with the string in hand, a vault's later value masked in it", async () => {
        const { vault } = privacySliceFake().privacyShield;
        const sizes: (number | undefined)[] = [];
        const entries = new Map<string, Parameters<MaskMemo["set"]>[1]>();
        const memo: MaskMemo = {
            get: (key) => entries.get(key),
            set: (key, value) => {
                sizes.push(value.text?.length);
                entries.set(key, value);
            },
        };
        const masker = maskerOver(vault, { classes: ["person-name"] }, memo);
        const plain = "Release the build on Friday and ask Qwertyna Oxendale about the logs.";
        expect((await masker.mask(plain)).text).toBe(plain);
        expect((await masker.mask(plain)).text).toBe(plain);
        expect(sizes).toEqual([undefined]);
        await vault.load();
        vault.tokenFor("Qwertyna Oxendale", "person-name");
        const masked = (await masker.mask(plain)).text;
        expect(masked).toMatch(/^Release the build on Friday and ask ⟦PERSON_\d+⟧ about the logs\.$/u);
        expect((await masker.mask(plain)).text).toBe(masked);
        expect(sizes).toEqual([undefined, masked.length]);
    });

    test("a value the vault gained while a string waited on the name model is still looked for in it", async () => {
        const { vault } = privacySliceFake().privacyShield;
        const reading = Promise.withResolvers<[]>();
        const masker = createMasker({
            vault,
            policy: { ...DEFAULT_PRIVACY_SHIELD, classes: ["person-name"] },
            memo: createMaskMemo(),
            recognizer: { find: () => reading.promise },
        });
        const text = "ask Qwertyna Oxendale about the logs";
        const first = masker.mask(text);
        await vault.load();
        // Another request names her while this one waits.
        await Promise.resolve();
        vault.tokenFor("Qwertyna Oxendale", "person-name");
        reading.resolve([]);
        await first;
        expect((await masker.mask(text)).text).toBe("ask ⟦PERSON_1⟧ about the logs");
    });

    test("a string sent as it came goes out as it came again, under the pass it was sent by alone", () => {
        const forms = createSentForms(1_000);
        const scope = sentScope(forms, "c1", "claude");
        const source = "a long tool output ".repeat(200);
        scope?.keep(source, { kind: "mask", text: source });
        scope?.keep("call Jan", { kind: "own", text: "call ⟦PERSON_1⟧" });
        expect([scope?.text("mask", source), scope?.text("own", source), scope?.text("own", "call Jan")]).toEqual([source, undefined, "call ⟦PERSON_1⟧"]);
    });
});
