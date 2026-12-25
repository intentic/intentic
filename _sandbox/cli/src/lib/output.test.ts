import { createOutput, type OutputMode } from "./output.js";

const printed = (mode: OutputMode): string[] => {
    const chunks: string[] = [];
    const out = createOutput({ write: (chunk) => chunks.push(chunk) }, mode);
    out.text("created empty monorepo shop");
    out.result({ name: "shop" });
    return chunks;
};

test("text prints the lines; json and ndjson print the result alone, for a program to read", () => {
    expect(printed("text")).toEqual(["created empty monorepo shop\n"]);
    expect(printed("json").map((chunk) => JSON.parse(chunk))).toEqual([{ name: "shop" }]);
    expect(printed("ndjson").map((chunk) => JSON.parse(chunk))).toEqual([{ t: expect.any(Number), kind: "result", name: "shop" }]);
});
