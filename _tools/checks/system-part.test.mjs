import assert from "node:assert/strict";
import { test } from "node:test";
import { instructionsOf, ledgerProblems, revisionsOf, stagesOf, undeclared, withChange, withoutComments } from "./lib/system-part.mjs";

const inputs = { entrypoint: "e", netd: "n", runtime: "r", tools: "t" };
const ledger = { format: 1, inputs, changes: [{ revision: 1, date: "2026-12-31", why: "the first", needed: true, urgent: false }] };
const change = { why: "a newer git", needed: false, date: "2027-01-01" };

test("a moved input is undeclared until a change says so", () => {
    assert.deepEqual(undeclared(ledger, inputs), []);
    const moved = { ...inputs, tools: "t2" };
    assert.deepEqual(undeclared(ledger, moved), ["tools"]);
    const next = withChange(ledger, moved, change);
    assert.deepEqual(undeclared(next, moved), []);
    assert.deepEqual(next.changes.at(-1), { revision: 2, date: "2027-01-01", why: "a newer git", needed: false, urgent: false });
    assert.equal(withChange(next, moved, change), next);
});

test("two branches that each declared one leave the other's input undeclared once merged", () => {
    const merged = { ...withChange(ledger, { ...inputs, tools: "t2" }, change), inputs: { ...inputs, tools: "t2" } };
    assert.deepEqual(undeclared(merged, { ...inputs, tools: "t2", netd: "n2" }), ["netd"]);
});

test("an image says the newest change, the newest its program needs and the newest urgent one", () => {
    const three = {
        ...ledger,
        changes: [...ledger.changes, { revision: 2, why: "x", needed: true, urgent: false }, { revision: 3, why: "y", needed: false, urgent: false }],
    };
    assert.deepEqual(revisionsOf(three), { system: 3, needs: 2, urgent: 0 });
});

test("a ledger out of order, or one that does not say what a change is, is refused", () => {
    assert.deepEqual(ledgerProblems(ledger), []);
    assert.equal(ledgerProblems({ ...ledger, changes: [{ ...ledger.changes[0], revision: 2 }] }).length, 1);
    assert.equal(ledgerProblems({ ...ledger, changes: [{ revision: 1, why: " " }] }).length, 2);
    assert.equal(ledgerProblems({ ...ledger, changes: [] }).length, 1);
});

const DOCKERFILE = `FROM node:26 AS tools
# why curl
RUN apt-get install \\
    # and why this one
    curl
COPY _sandbox/a /usr/local/bin/a
COPY --from=oven/bun /bun /bun
FROM tools AS runtime
COPY --from=trees sandbox /opt/sandbox
RUN chmod +x /opt/sandbox/x
ENV LANG=C
LABEL top='{}'
`;

test("the copies of the runtime stage are the program, and everything else is the system", () => {
    assert.deepEqual(stagesOf(DOCKERFILE), {
        tools: ["FROM node:26 AS tools", "RUN apt-get install \\\ncurl", "COPY _sandbox/a /usr/local/bin/a", "COPY --from=oven/bun /bun /bun"],
        toolsSources: ["_sandbox/a"],
        runtime: ["RUN chmod +x /opt/sandbox/x", "ENV LANG=C"],
    });
    assert.throws(() => stagesOf("FROM x"), /no "FROM tools AS runtime"/u);
});

test("rewording a comment changes nothing", () => {
    assert.equal(instructionsOf(DOCKERFILE).join("\n"), instructionsOf(DOCKERFILE.replace("why curl", "because")).join("\n"));
    assert.equal(withoutComments("// one\nlet a = 1\n\n", "a.blood"), "let a = 1");
    assert.equal(withoutComments("#!/bin/sh\n# one\nset -e\n", "a.sh"), "#!/bin/sh\nset -e");
    assert.equal(withoutComments("# a heading\n", "a.json"), "# a heading\n");
});
