import { seededSkillsDenied, type SkillReach, skillOverridesOf, skillsOutOfReach, withheldTools } from "./withheld-tools.js";

test("the built-ins the sandbox leans on stay with the model, and ReportFindings rides only a review turn", () => {
    // SendMessage resumes an in-process helper; the plan and checklist tools render as cards; only one subagent type of
    // Agent's is withheld.
    for (const kept of ["SendMessage", "Agent", "EnterPlanMode", "ExitPlanMode", "TaskCreate", "mcp__ui__ask"]) {
        expect(withheldTools()).not.toContain(kept);
    }
    expect(withheldTools()).toContain("ReportFindings");
    expect(withheldTools([], true)).not.toContain("ReportFindings");
    // The policy still has the last word: a turn whose policy withholds it does not get it back for reviewing.
    expect(withheldTools(["Bash", "ReportFindings"], true)).toEqual(expect.arrayContaining(["Bash", "ReportFindings"]));
});

// (2026-12-01) The seeded skills ride every request's skills list; one whose capability this turn lacks is denied and
// left out, and listed again on the first turn after the capability appears.
const FULL_POWERS: SkillReach["powers"] = { shell: true, files: "write", delegate: true, sandbox: true };
const FRESH: SkillReach = { granted: [], powers: FULL_POWERS, platform: false, guests: false };
const CONNECTED: SkillReach = { granted: [{ kind: "wallet" }, { kind: "fleet" }], powers: FULL_POWERS, platform: true, guests: true };

test.each<[string, SkillReach, string[]]>([
    ["a fresh sandbox with no account", FRESH, ["contacts", "fleet", "wallet"]],
    ["one holding a wallet, a fleet card and a contact's server", { ...CONNECTED, platform: false }, []],
    ["an account connection alone, with no wallet anybody added", { ...FRESH, platform: true }, ["wallet"]],
    ["a mounted contact alone", { ...FRESH, guests: true }, ["fleet", "wallet"]],
    ["a role with no shell", { ...CONNECTED, powers: { ...FULL_POWERS, shell: false } }, ["capabilities", "environment", "fleet", "wallet"]],
    [
        "a role that only reads and hands nothing on",
        { ...CONNECTED, powers: { ...FULL_POWERS, files: "read", delegate: false, sandbox: false } },
        ["panels", "fleet"],
    ],
    // Contacts go only with both ways to reach one: no handing work on, and no shell for `contacts send`.
    [
        "a role with neither way to reach a contact",
        { ...CONNECTED, powers: { ...FULL_POWERS, shell: false, delegate: false } },
        ["capabilities", "environment", "contacts", "fleet", "wallet"],
    ],
])("the skills list of %s leaves out what it cannot use", (_case, reach, out) => {
    expect(skillsOutOfReach(reach)).toEqual(out.map((name) => `Skill(${name})`));
});

test("only the seeded skills a denied list names are hidden: an account's skill comes and goes with who is watching", () => {
    const denied = seededSkillsDenied(["Skill(reddit)", "Skill(wallet)", "Bash", "Skill(contacts)", "Skill(toString)"]);
    expect(denied).toEqual(["wallet", "contacts"]);
    expect(skillOverridesOf(denied)).toEqual({ ...skillOverridesOf(), wallet: "off", contacts: "off" });
});
