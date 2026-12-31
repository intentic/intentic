import { REBUILT_PARTS, rebuilt } from "./rebuilt-parts.js";

describe("rebuilt", () => {
    it("keeps every part off that neither this build nor the environment names", () => {
        expect(REBUILT_PARTS.filter((part) => rebuilt(part, undefined, []))).toEqual([]);
        expect(rebuilt("filesd", "", [])).toBe(false);
    });

    it("switches on what is named, and everything for `all`", () => {
        expect(rebuilt("filesd", " store-thread , filesd ", [])).toBe(true);
        expect(rebuilt("boot-areas", "store-thread,filesd", [])).toBe(false);
        expect(REBUILT_PARTS.every((part) => rebuilt(part, "all", []))).toBe(true);
    });

    it("lets one part be kept off, whoever switched it on", () => {
        expect(rebuilt("filesd", "all,-filesd", [])).toBe(false);
        expect(rebuilt("filesd", "-filesd", ["filesd"])).toBe(false);
        expect(rebuilt("store-thread", "-filesd", ["store-thread"])).toBe(true);
    });
});
