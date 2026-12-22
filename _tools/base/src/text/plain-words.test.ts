import { plainWords } from "./plain-words.js";

test("reads markdown as the words a reader would see", () => {
    expect(plainWords("## Plan\n\n- **one** step\n- a [link](https://x.y)\n\n```ts\nconst code = 1;\n```\nthen `done`")).toBe("Plan one step a link then done");
});
