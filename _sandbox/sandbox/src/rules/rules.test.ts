import type { Rule, RuleCondition } from "@intentic/sandbox-contract/schemas/settings";
import { conditionHolds, landingVerdict, matching, reposOf, type RuleFacts } from "./rules.js";

const rule = (over: Partial<Rule> & Pick<Rule, "id" | "moment" | "action">): Rule => ({ label: over.id, enabled: true, ...over });

const command = (id: string, over: Partial<Rule> = {}): Rule =>
    rule({ id, moment: "file.edited", action: { kind: "command", command: `run ${id}`, timeoutMs: 900_000 }, ...over });

const verdict = (id: string, v: "allow" | "hold", over: Partial<Rule> = {}): Rule =>
    rule({ id, moment: "agent.finished", action: { kind: "verdict", verdict: v }, ...over });

test.each<[RuleCondition | undefined, RuleFacts, boolean]>([
    [undefined, {}, true],
    [{}, { repos: ["root"], paths: ["a.ts"], outcome: "clean" }, true],
    // A fact the moment does not carry never matches: a rule written to narrow must not widen to "always".
    [{ repo: "api" }, {}, false],
    [{ outcome: ["error"] }, { repos: ["api"] }, false],
    [{ paths: ["docs/**"] }, {}, false],
    // One touched path or repository is enough, and every named fact must hold.
    [{ paths: ["**/*.sql"] }, { paths: ["README.md", "db/0001.sql"] }, true],
    [{ paths: ["docs/**"] }, { paths: ["src/docs.ts"] }, false],
    [{ paths: ["*.sql"] }, { paths: ["db/0001.sql"] }, true],
    [{ paths: ["./docs/"] }, { paths: ["docs/guide/intro.md"] }, true],
    [{ repo: "api", outcome: ["error", "conflict"] }, { repos: ["web", "api"], outcome: "error" }, true],
    [{ repo: "api", outcome: ["clean"] }, { repos: ["web", "api"], outcome: "error" }, false],
    // Sampled by the occasion's draw; a moment that draws none always fires.
    [{ sample: 0.25 }, { draw: 0.1 }, true],
    [{ sample: 0.25 }, { draw: 0.25 }, false],
    [{ sample: 0.25 }, {}, true],
])("a condition of %j on %j holds: %p", (when, facts, holds) => {
    expect(conditionHolds(when, facts)).toBe(holds);
});

test("a path is in the longest repository whose folder contains it, else the workspace's own", () => {
    expect(reposOf(["extensions/logs/src/index.ts", "extensions/logs/a.ts", "extensions/b.ts", "extensions-site/a.ts", "README.md"], ["extensions", "extensions/logs"])).toEqual([
        "extensions/logs",
        "extensions",
        "root",
    ]);
});

test("a moment that does things runs every standing match in the owner's order; one that decides stops at the first", () => {
    const blank = command("blank", { action: { kind: "command", command: "   ", timeoutMs: 900_000 } });
    expect(matching([command("off", { enabled: false }), verdict("elsewhere", "allow"), command("lint"), blank, command("test")], "file.edited").map(({ id }) => id)).toEqual(["lint", "test"]);
    const deciding = [verdict("docs", "allow", { when: { paths: ["docs/**"] } }), verdict("everything-else", "hold")];
    expect(matching(deciding, "agent.finished", { paths: ["docs/x.md"] }).map(({ id }) => id)).toEqual(["docs"]);
});

test("work lands only where the first matching rule allows it, and the agent's own setting beats the table", () => {
    const migrationsWait = verdict("hold-migrations", "hold", { when: { paths: ["**/migrations/**"] } });
    const rest = verdict("land-rest", "allow");
    expect(landingVerdict([], {}, undefined)).toEqual({ land: false });
    expect(landingVerdict([migrationsWait, rest], { paths: ["db/migrations/0001.sql"] }, undefined)).toEqual({ land: false, rule: migrationsWait });
    expect(landingVerdict([migrationsWait, rest], { paths: ["docs/intro.md"] }, undefined)).toEqual({ land: true, rule: rest });
    expect(landingVerdict([rest], {}, false)).toEqual({ land: false });
    expect(landingVerdict([migrationsWait], { paths: ["db/migrations/0001.sql"] }, true)).toEqual({ land: true });
    // A stored rule may still name the retired `checks-failed` outcome, which no finished turn has now.
    expect(landingVerdict([verdict("hold-failing", "hold", { when: { outcome: ["checks-failed"] } }), rest], { outcome: "clean" }, undefined)).toEqual({ land: true, rule: rest });
});
