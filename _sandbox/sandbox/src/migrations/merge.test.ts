import { mergeFenced } from "./merge.js";

const ID = "intentic:imported-hermes:soul";
const block = (body: string, id = ID): string => `<!-- ${id}:start -->\n${body}\n<!-- ${id}:end -->`;

test.each([
    ["an empty file gets just the block", "", `${block("new")}\n`],
    ["text without one keeps its own and gets the block after it", "# My notes\n", `# My notes\n\n${block("new")}\n`],
    ["a block already there is replaced in place, hand-written text around it kept", `before\n\n${block("old")}\n\nafter\n`, `before\n\n${block("new")}\n\nafter\n`],
    ["another fence's block is not touched", `${block("theirs", "other")}\n\n${block("old")}\n`, `${block("theirs", "other")}\n\n${block("new")}\n`],
    ["an unterminated block is replaced to the end rather than duplicated", `notes\n\n<!-- ${ID}:start -->\ndangling`, `notes\n\n${block("new")}`],
])("%s", (_what, existing, merged) => {
    expect(mergeFenced(existing, ID, "new\n")).toBe(merged);
});
