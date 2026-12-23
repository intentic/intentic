import { toolCategoryOf } from "./tool-calls.js";
import { createTurnMetrics, type ToolCallFacts } from "./turn-metrics.js";

// Any absolute root: listings are judged by depth below it, and nothing here touches the disk.
const ROOT = "/repo";

// The four readings are all claims about order (same calls, different sequence, is a different turn), so fixtures are
// sequences and results are computed, not snapshotted.

const call = (name: string, over: { target?: string; paths?: string[] } = {}): ToolCallFacts => ({
    name,
    // Uses the production category mapping, so a call scores here exactly as in a real turn.
    category: toolCategoryOf(name),
    ...(over.target === undefined ? {} : { target: over.target }),
    ...(over.paths === undefined ? {} : { locations: over.paths.map((path) => ({ path })) }),
});

const readingOf = (calls: readonly ToolCallFacts[], edited: readonly string[] = []) => {
    const metrics = createTurnMetrics(ROOT);
    for (const each of calls) {
        metrics.call(each);
    }
    return { ...metrics.reading(edited), calls: metrics.calls() };
};

test("orientation is counted up to the first file, and listings are counted apart from searches", () => {
    const reading = readingOf([
        call("Bash", { target: "ls" }),
        call("Bash", { target: "rg needle" }),
        call("Read", { paths: ["src/a.ts"] }),
        // Past the first file, still a search, but no longer orientation or a listing.
        call("Bash", { target: "rg other" }),
        call("Bash", { target: "ls" }),
    ]);

    expect(reading).toMatchObject({ calls: 5, searchCalls: 4, openingSearches: 2, openingListings: 1 });
});

test("a turn that goes straight to work has no orientation at all", () => {
    expect(readingOf([call("Read", { paths: ["src/a.ts"] }), call("Edit", { paths: ["src/a.ts"] })])).toMatchObject({
        searchCalls: 0,
        openingSearches: 0,
        openingListings: 0,
    });
});

// The edited file is only known at the end, which is why this reading is computed off a ledger rather than tracked in a
// running counter.
test("calls before the target count the walk up to the file the turn went on to edit", () => {
    const calls = [
        call("Bash", { target: "ls" }),
        call("Grep", { target: "needle" }),
        call("Read", { paths: ["src/wrong.ts"] }),
        call("Read", { paths: ["src/right.ts"] }),
        call("Edit", { paths: ["src/right.ts"] }),
    ];

    // Three calls came before the first touch of the file that was edited.
    expect(readingOf(calls, ["src/right.ts"]).callsBeforeTarget).toBe(3);
    // A turn that edited the file it opened first walked two calls, not four.
    expect(readingOf(calls, ["src/wrong.ts"]).callsBeforeTarget).toBe(2);
    // Editing both is one walk, to whichever came first.
    expect(readingOf(calls, ["src/right.ts", "src/wrong.ts"]).callsBeforeTarget).toBe(2);
});

test("a turn that edited nothing has no reading rather than a reading of zero", () => {
    expect(readingOf([call("Bash", { target: "ls" })]).callsBeforeTarget).toBeUndefined();
    // Nor an edit never named by a call's locations: honest degradation for a runtime reporting a bare diff.
    expect(readingOf([call("Read", { paths: ["src/a.ts"] })], ["src/elsewhere.ts"]).callsBeforeTarget).toBeUndefined();
});

// A researcher the turn sent out walks its own path, interleaved with the main agent's and never shown the map or the
// notes: its calls count toward the turn's total and toward no reading, failures included.
test("a subagent's calls are counted but read nothing", () => {
    const metrics = createTurnMetrics(ROOT);
    metrics.call(call("Agent"));
    metrics.call({ ...call("Bash", { target: "ls" }), id: "researcher-ls", subagent: true });
    metrics.call({ ...call("Read", { paths: ["src/right.ts"] }), id: "researcher-read", subagent: true });
    metrics.failed("researcher-ls");
    metrics.call(call("Bash", { target: "rg needle" }));
    metrics.call(call("Read", { paths: ["src/right.ts"] }));
    metrics.call(call("Edit", { paths: ["src/right.ts"] }));

    expect({ ...metrics.reading(["src/right.ts"]), calls: metrics.calls() }).toStrictEqual({
        calls: 6,
        searchCalls: 1,
        openingSearches: 1,
        openingListings: 0,
        failedCalls: 0,
        toolLookups: 0,
        // The main agent's Agent call and its search came first; the researcher's read of the same file is not its touch.
        callsBeforeTarget: 2,
    });
});

test("a failure is counted once per call, however often it is reported", () => {
    const metrics = createTurnMetrics(ROOT);
    metrics.call(call("Bash", { target: "pnpm test" }));
    metrics.call(call("Bash", { target: "pnpm build" }));
    metrics.failed("first");
    metrics.failed("first");
    metrics.failed("second");
    expect(metrics.reading([]).failedCalls).toBe(2);
    expect(metrics.calls()).toBe(2);
});

// The hot set's price: a deferred tool the turn needed after all is looked up first. A subagent's lookup is its own.
test("each ToolSearch call of the turn's own agent counts as one lookup", () => {
    const metrics = createTurnMetrics(ROOT);
    metrics.call(call("ToolSearch", { target: "select:mcp__ui__show_page" }));
    metrics.call({ ...call("ToolSearch", { target: "+browser" }), id: "researcher-lookup", subagent: true });
    metrics.call(call("ToolSearch", { target: "+watch" }));
    metrics.call(call("Bash", { target: "rg ToolSearch" }));
    expect(metrics.reading([]).toolLookups).toBe(2);
});

// The on-demand guidance is judged on what a turn did with a rarely used capability, so each family's calls, failures
// and the lookups it took before one worked are read off the same calls, in order.
describe("capability use", () => {
    const own = (name: string, id: string, over: { target?: string; server?: string } = {}): ToolCallFacts => ({
        name,
        category: toolCategoryOf(name),
        id,
        ...over,
    });
    const PEERS = { devices: ["rog", "omen"], ownBrowsers: ["chrome"] };

    test("lookups count until the family's first call that worked, and a failure counts once", () => {
        const metrics = createTurnMetrics(ROOT);
        metrics.call(own("ToolSearch", "l1", { target: "+browser" }));
        metrics.call(own("Browser navigate", "n1", { server: "web" }));
        metrics.failed("n1");
        metrics.failed("n1");
        metrics.call(own("ToolSearch", "l2", { target: "select:mcp__web__browser_navigate,mcp__web__browser_snapshot" }));
        metrics.call(own("Browser navigate", "n2", { server: "web" }));
        metrics.completed("n2");
        // Past the first success: a lookup now is not what finding the browser cost.
        metrics.call(own("ToolSearch", "l3", { target: "+mcp__web__" }));
        metrics.call(own("Browser snapshot", "s1", { server: "web" }));
        metrics.completed("s1");
        // Attaching to an app goes through the same server and is its own family.
        metrics.call(own("Browser connect", "c1", { server: "web" }));
        metrics.completed("c1");

        expect(metrics.reading([]).capabilityUse).toStrictEqual({
            webBrowser: { calls: 3, failedCalls: 1, lookups: 2 },
            appAttach: { calls: 1, failedCalls: 0, lookups: 0 },
        });
        expect(metrics.reading([]).toolLookups).toBe(3);
    });

    test("the owner's computers through the loader, the devices server, a computer's name and the commands", () => {
        const metrics = createTurnMetrics(ROOT);
        metrics.call(own("mcp__reach__devices", "r1"));
        metrics.completed("r1");
        // The loader mounted the tools; searching for them after it is still the price of finding them.
        metrics.call(own("ToolSearch", "l1", { target: "+mcp__devices__" }));
        // A devices call is spelled under the computer it went to (deviceSpelledName).
        metrics.call(own("mcp__rog__run_command", "d1", { server: "rog", target: "ls" }));
        metrics.completed("d1");
        metrics.call(own("Bash", "b1", { target: "cd /work && devices exec omen -- pnpm test" }));
        metrics.failed("b1");
        metrics.call(own("Bash", "b2", { target: "gpu-run --on rog python train.py" }));
        metrics.call(own("Bash", "b3", { target: "host-audio record rog:output -o out.wav" }));
        metrics.call(own("Bash", "b4", { target: "host-camera snap rog:default -o shot.jpg" }));
        // Searching the tree for a command's name is not a use of it.
        metrics.call(own("Bash", "b5", { target: 'rg "host-audio|devices exec" src' }));
        metrics.call(own("Bash", "b6", { target: 'echo "one \\\ntwo; host-audio record" \'; host-camera snap\'' }));
        metrics.call(own("snapshot", "c1", { server: "camera" }));

        expect(metrics.reading([], PEERS).capabilityUse).toStrictEqual({
            devices: { calls: 4, failedCalls: 1, lookups: 1 },
            audio: { calls: 1, failedCalls: 0, lookups: 0 },
            camera: { calls: 2, failedCalls: 0, lookups: 0 },
        });
    });

    test("a command with a double quote nothing closes is read once, and what it runs still counts", () => {
        const metrics = createTurnMetrics(ROOT);
        // Reading on from each of these escaped quotes took a minute and more, past the test's own deadline.
        metrics.call(own("Bash", "b1", { target: `echo "${'\\"'.repeat(300_000)}\nhost-audio record rog:output` }));

        expect(metrics.reading([], PEERS).capabilityUse).toStrictEqual({ audio: { calls: 1, failedCalls: 0, lookups: 0 } });
    });

    test("a server named by a card is placed only by the turn's peers", () => {
        const metrics = createTurnMetrics(ROOT);
        metrics.call(own("ToolSearch", "l1", { target: "+mcp__chrome__" }));
        metrics.call(own("mcp__chrome__open", "o1", { server: "chrome" }));
        metrics.completed("o1");

        expect(metrics.reading([], PEERS).capabilityUse).toStrictEqual({ ownBrowser: { calls: 1, failedCalls: 0, lookups: 1 } });
        // Without them `chrome` is any server, like a connector's.
        expect(metrics.reading([]).capabilityUse).toBeUndefined();
    });

    test("a turn that reached for no capability carries no reading, and a subagent's use is its own", () => {
        const metrics = createTurnMetrics(ROOT);
        metrics.call(own("ToolSearch", "l1", { target: "select:TaskCreate,TaskUpdate" }));
        metrics.call(own("mcp__subagents__wait", "w1", { server: "subagents" }));
        metrics.call({ ...own("Browser navigate", "sub-nav", { server: "web" }), subagent: true });
        metrics.failed("sub-nav");
        metrics.call(own("Bash", "b1", { target: "pnpm test" }));

        expect(metrics.reading([], PEERS)).not.toHaveProperty("capabilityUse");
    });
});
