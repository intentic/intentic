import { HIDDEN_SKILLS, seededSkillsDenied, type SkillReach, skillOverridesOf, skillsOutOfReach, withheldTools } from "./withheld-tools.js";

test("every turn withholds the dead scheduler tools and the built-ins the sandbox shadows", () => {
    expect(withheldTools()).toEqual(
        expect.arrayContaining(["CronCreate", "ScheduleWakeup", "Monitor", "Workflow", "ListAgents", "EnterWorktree", "ExitWorktree", "RemoteTrigger"]),
    );
});

test("the built-ins the sandbox leans on stay with the model", () => {
    // SendMessage resumes an in-process helper; the plan and checklist tools render as cards.
    for (const kept of ["SendMessage", "Agent", "EnterPlanMode", "ExitPlanMode", "TaskCreate"]) {
        expect(withheldTools()).not.toContain(kept);
        expect(withheldTools([], true)).not.toContain(kept);
    }
});

test("ReportFindings rides only a review turn", () => {
    expect(withheldTools()).toContain("ReportFindings");
    expect(withheldTools([], true)).not.toContain("ReportFindings");
    // The policy still has the last word: a turn whose policy withholds it does not get it back for reviewing.
    expect(withheldTools(["ReportFindings"], true)).toContain("ReportFindings");
});

test("the status line subagent is withheld by type, leaving the Agent tool itself", () => {
    expect(withheldTools()).toContain("Agent(statusline-setup)");
    expect(withheldTools()).not.toContain("Agent");
});

test("the built-in question tool is withheld, since the ui server's ask answers its name", () => {
    expect(withheldTools()).toContain("AskUserQuestion");
    expect(withheldTools()).not.toContain("mcp__ui__ask");
});

test("the turn's own policy adds to the list, each name once", () => {
    const withheld = withheldTools(["Bash", "Monitor"]);
    expect(withheld).toContain("Bash");
    expect(withheld.filter((name) => name === "Monitor")).toHaveLength(1);
});

// (2026-12-01) The seeded skills ride every request's skills list; one whose capability this turn lacks is denied and
// left out, and listed again on the first turn after the capability appears.
const FULL_POWERS: SkillReach["powers"] = { shell: true, files: "write", delegate: true, sandbox: true };
const FRESH: SkillReach = { granted: [], powers: FULL_POWERS, platform: false, guests: false };

test("a fresh sandbox with no account leaves contacts, wallet and fleet out of its skills list", () => {
    const denied = skillsOutOfReach(FRESH);
    expect(denied).toEqual(["Skill(contacts)", "Skill(fleet)", "Skill(wallet)"]);
    const overrides = skillOverridesOf(seededSkillsDenied(denied));
    expect(overrides).toEqual({ ...HIDDEN_SKILLS, contacts: "off", fleet: "off", wallet: "off" });
    // What works in any sandbox stays listed.
    for (const kept of ["capabilities", "environment", "panels", "intentic"]) {
        expect(overrides).not.toHaveProperty(kept);
    }
});

test("a sandbox holding a wallet, a fleet card and a link lists all three again", () => {
    expect(skillsOutOfReach({ ...FRESH, granted: [{ kind: "wallet" }, { kind: "fleet" }, { kind: "link" }] })).toEqual([]);
});

test("an account connection alone brings back contacts and fleet, but not a wallet nobody added", () => {
    expect(skillsOutOfReach({ ...FRESH, platform: true })).toEqual(["Skill(wallet)"]);
});

test("a mounted contact or linked sandbox brings back contacts on its own", () => {
    expect(skillsOutOfReach({ ...FRESH, guests: true })).toEqual(["Skill(fleet)", "Skill(wallet)"]);
});

test("a role's powers take what it cannot use, whatever is connected", () => {
    const connected: SkillReach = { granted: [{ kind: "wallet" }, { kind: "fleet" }, { kind: "link" }], powers: FULL_POWERS, platform: true, guests: true };
    expect(skillsOutOfReach({ ...connected, powers: { ...FULL_POWERS, shell: false } })).toEqual([
        "Skill(capabilities)",
        "Skill(environment)",
        "Skill(fleet)",
        "Skill(wallet)",
    ]);
    expect(skillsOutOfReach({ ...connected, powers: { ...FULL_POWERS, files: "read", delegate: false, sandbox: false } })).toEqual([
        "Skill(panels)",
        "Skill(fleet)",
    ]);
    // Contacts go only with both ways to reach one: no handing work on, and no shell for `contacts send`.
    expect(skillsOutOfReach({ ...connected, powers: { ...FULL_POWERS, shell: false, delegate: false } })).toEqual([
        "Skill(capabilities)",
        "Skill(environment)",
        "Skill(contacts)",
        "Skill(fleet)",
        "Skill(wallet)",
    ]);
});

test("only the seeded skills a denied list names are hidden: an account's skill comes and goes with who is watching", () => {
    expect(seededSkillsDenied(["Skill(reddit)", "Skill(wallet)", "Bash", "Skill(contacts)", "Skill(toString)"])).toEqual(["wallet", "contacts"]);
    expect(seededSkillsDenied()).toEqual([]);
    expect(skillOverridesOf()).toEqual(HIDDEN_SKILLS);
});
