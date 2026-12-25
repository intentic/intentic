import { deviceSpelledName, displayNameOf, isFileWorkCall, isRootListing, isSearchCall, searchPrecedesFileWork, toolCategoryOf, toolPathsUnder, toolTarget } from "./tool-calls.js";

// The agent's root in these fixtures; the predicates only compare paths against it, nothing here touches the disk.
const CWD = "/repo";

// Category alone can't answer whether a call searched: a search CLI (`rg -n ...`) arrives as Bash, which categorizes as
// `execute`.
test.each([
    [`rg -n "where the floor is enforced"`, true],
    // Past a `cd`, and past a path: the statement that matters is rarely the first word of the command.
    [`cd /work/intentic && fd ignore-scope`, true],
    [`/usr/bin/rg -n "TODO" src`, true],
    [`RG_FLAGS=x grep -rn needle .`, true],
    // A command that greps its OWN output is shell plumbing, not the model looking for code.
    [`git log --oneline | grep fix`, false],
    [`pnpm test`, false],
])("the command %j searches: %p", (target, searches) => {
    expect(isSearchCall({ category: "execute", target })).toBe(searches);
});

// The line is depth: a listing of the root or one level down is orientation; three levels down is looking at something
// already chosen.
test.each([
    ["ls -la", true],
    [`ls ${CWD}`, true],
    [`ls ${CWD}/intentic`, true],
    ["tree intentic/", true],
    // A filter behind a pipe belongs to the filter, not to the listing.
    ["ls | head -30", true],
    // A compound command is read statement by statement, like every predicate here.
    [`cd ${CWD} && ls docs`, true],
    [`ls ${CWD}/intentic/_sandbox/sandbox/src`, false],
    ["ls src/agent", false],
    // A glob is a question about files, which no map answers.
    ["ls intentic/*.json", false],
    // Outside the workspace entirely: a listing of somewhere the map never described.
    ["ls /etc", false],
    ["rg needle", false],
])("the command %j is an orientation listing: %p", (target, orients) => {
    expect(isRootListing({ category: "execute", target }, CWD)).toBe(orients);
});

test("the native listing tool orients by its path, and by standing at the root when it names none", () => {
    const listing = (target?: string) => isRootListing({ name: "LS", category: "search", target }, CWD);
    expect([listing(), listing(CWD), listing(`${CWD}/a/b/c`)]).toEqual([true, true, false]);
});

test.each([
    ["sed -n '1,80p' src/index.ts", true, false],
    ["cd repo && /usr/bin/cat src/index.ts", true, false],
    ["rg needle src | head -20", false, true],
    ["git log | sed -n '1,20p'", false, false],
    // A compound call can both search and reach a file, in either order.
    ["rg needle src; sed -n '1,80p' src/index.ts", true, true],
    ["cat src/index.ts; rg needle src", true, false],
])("the command %j opens a file: %p, and searches before it: %p", (target, opens, searchesFirst) => {
    const call = { category: "execute" as const, target };
    expect([isFileWorkCall(call), searchPrecedesFileWork(call)]).toEqual([opens, searchesFirst]);
});

test("toolCategoryOf categorizes MCP names by their tool segment's trailing verb", () => {
    expect(toolCategoryOf("mcp__hashline__hashline_edit")).toBe("edit");
    expect(toolCategoryOf("mcp__docs__page_read")).toBe("read");
    expect(toolCategoryOf("obs.search")).toBe("search");
    expect(toolCategoryOf("mcp__voice__join_call")).toBe("other");
});

test("toolTarget picks the most specific key across both spelling families", () => {
    expect(toolTarget({ file_path: "/repo/a.ts", command: "ignored" })).toBe("/repo/a.ts");
    expect(toolTarget({ filePath: "/repo/a.ts" })).toBe("/repo/a.ts");
    // What a browser click/type is aimed at, in @playwright/mcp's own words: its `ref` ("e12") says nothing.
    expect(toolTarget({ element: "Submit button", ref: "e12" })).toBe("Submit button");
    expect(toolTarget("nope")).toBeUndefined();
});

test("toolPathsUnder names a file inside the root, relative to it, and nothing outside", () => {
    expect(toolPathsUnder({ file_path: "/repo/src/a.ts" }, CWD)).toEqual([{ path: "src/a.ts" }]);
    expect(toolPathsUnder({ notebook_path: "notes/run.ipynb" }, CWD)).toEqual([{ path: "notes/run.ipynb" }]);
    expect(toolPathsUnder({ file_path: "/etc/hosts" }, CWD)).toBeUndefined();
    expect(toolPathsUnder({ path: "/repo" }, CWD)).toBeUndefined();
    expect(toolPathsUnder({ command: "ls" }, CWD)).toBeUndefined();
});

// One server for every computer; the chat still says which one a call ran on.
test("a devices call is spelled as the computer its `device` names, and anything else passes through", () => {
    expect(deviceSpelledName("mcp__devices__run_command", { device: "rog", command: "ls" })).toBe("mcp__rog__run_command");
    expect(deviceSpelledName("mcp__devices__browser_click", { device: "omen" })).toBe("mcp__omen__browser_click");
    expect(deviceSpelledName("mcp__devices__run_command", { command: "ls" })).toBe("mcp__devices__run_command");
    expect(deviceSpelledName("mcp__devices__run_command", { device: "a b" })).toBe("mcp__devices__run_command");
    expect(deviceSpelledName("mcp__web__browser_navigate", { device: "rog" })).toBe("mcp__web__browser_navigate");
});

test("a browser verb is the text after the last `__browser_`, read without backtracking", () => {
    expect(displayNameOf("mcp__web__browser_take_screenshot")).toBe("Browser screenshot");
    expect(displayNameOf("mcp__a__browser_x__browser_click")).toBe("Browser click");
    // A trailing `__browser_` names no verb, so the one before it does.
    expect(displayNameOf("mcp__a__browser_x__browser_")).toBe("Browser x  browser ");
    expect(displayNameOf("mcp__browser_click")).toBe("mcp__browser_click");
    // Long enough that trying every split would outlast the test's own time limit.
    expect(toolCategoryOf(`mcp__a__browser_${"a__browser_a".repeat(200_000)}\n`)).toBe("other");
});
