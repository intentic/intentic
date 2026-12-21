// Pins how a compat tag is read: live above the floor, dead at or below it, an unknown peer, a malformed body, a tag with
// no why, and the things that are not tags at all (a call with no colon after it); and which branches a comment says serve
// an older daemon with no tag at all.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compatTags, tagFindings, untaggedFallbacks } from "./lib/compat-tags.mjs";

const FLOORS = new Map([["daemon", "1.249.0"]]);
const problems = (text) => tagFindings(text, FLOORS).map(({ line, problem }) => `${line} ${problem.split(":")[0]}`);

test("a tag above the floor is live, in every comment shape", () => {
    assert.deepEqual(
        problems(
            [
                "// compat(daemon<1.260.0): an older daemon has no roster rev",
                "/* compat(daemon<1.300.1): no route */",
                "<!-- compat(daemon<2.0.0): no field -->",
                "# compat(daemon<1.250.0): no flag",
            ].join("\n"),
        ),
        [],
    );
});

test("a tag at or below the floor is dead", () => {
    assert.deepEqual(problems("// compat(daemon<1.249.0): x\n// compat(daemon<1.100.0): y"), ["1 dead", "2 dead"]);
});

test("a peer with no floor, a malformed body and a missing why are each findings", () => {
    assert.deepEqual(problems("// compat(phone<1.300.0): x"), ["1 names no peer with a floor (daemon)"]);
    assert.deepEqual(problems("// compat(daemon<1.300): x\n// compat(daemon 1.300.0): y\n// compat(daemon<1.300.0-rc.1): z"), [
        "1 not a tag",
        "2 not a tag",
        "3 not a tag",
    ]);
    assert.deepEqual(problems("// compat(daemon<1.300.0):\n/* compat(daemon<1.300.0): */"), ["1 says no why", "2 says no why"]);
});

test("the floor planner reads each well-formed tag's peer, release and why, and skips the rest", () => {
    assert.deepEqual(
        compatTags(
            [
                "// compat(daemon<1.260.0): an older daemon has no roster rev",
                "/* compat(daemon<1.300.1): no route */",
                "stream.compat()",
                "// compat(daemon<next): not a release",
            ].join("\n"),
        ),
        [
            { line: 1, peer: "daemon", version: "1.260.0", why: "an older daemon has no roster rev" },
            { line: 2, peer: "daemon", version: "1.300.1", why: "no route" },
        ],
    );
});

test("a call is not a tag", () => {
    assert.deepEqual(problems("let c = Connection::new(io.compat(), config());\nconst x = compat(a<b);"), []);
});

const untagged = (text) => untaggedFallbacks(text).map(({ line }) => line);

test("a branch a comment says serves an older daemon, with no tag, is found", () => {
    assert.deepEqual(
        untagged(
            [
                "const read = () => {",
                "    // An older daemon has no such route: nothing to show.",
                "    if (!supportsRoute(`x.read`)) {",
                "        return undefined;",
                "    }",
                "};",
            ].join("\n"),
        ),
        [3],
    );
    assert.deepEqual(untagged("const loops = listing.loops ?? EVERY_LOOP; // absent from a daemon from before the field"), [1]);
    assert.deepEqual(
        untagged(
            ["// What it says: one line of a longer note,", "// a sandbox older than marks lists none.", "const listed = list.reactions ?? {};"].join(
                "\n",
            ),
        ),
        [3],
    );
    assert.deepEqual(untagged(["<!-- An older sandbox sends no defaults. -->", `<p v-if="served">`].join("\n")), [2]);
});

test("a tagged, excused or merely described fallback, and other uses of the words, are not", () => {
    assert.deepEqual(
        untagged(["// compat(daemon<1.300.0): the x.read route; an older daemon has none", "if (!supportsRoute(`x.read`)) {"].join("\n")),
        [],
    );
    assert.deepEqual(
        untagged(
            ["// allow(compat-untagged): a field every daemon may leave out, not only an older daemon", "if (report.retrying === undefined) {"].join(
                "\n",
            ),
        ),
        [],
    );
    // A doc comment on a declaration describes what an older daemon gets; the branch it speaks of is tagged where it is.
    assert.deepEqual(
        untagged(["/** Empty from a daemon older than the field. */", "export const hostsOf = (reply: Reply): Host[] => reply.hosts;"].join("\n")),
        [],
    );
    // Not just above: a blank line ends the comment's reach.
    assert.deepEqual(untagged(["// An older daemon answers 404 here.", "", "if (status === 404) {"].join("\n")), []);
    // "before" alone is not "from before": the sandbox before this one is no older daemon.
    assert.deepEqual(untagged(["// The home in the sandbox before it painted its transcript.", "if (cached !== undefined) {"].join("\n")), []);
    // Nor is "the old sandbox" a switch left behind, while "an old daemon" is still one from an earlier release.
    assert.deepEqual(
        untagged(["// Every question still out is void: its answer would paint the old sandbox's sessions onto this one.", "if (pending.size > 0) {"].join("\n")),
        [],
    );
    assert.deepEqual(untagged(["// The wait was for a session on the old daemon.", "if (waiting !== undefined) {"].join("\n")), []);
    assert.deepEqual(untagged(["// An old daemon's 404 is a no.", "if (status === 404) {"].join("\n")), [2]);
});
