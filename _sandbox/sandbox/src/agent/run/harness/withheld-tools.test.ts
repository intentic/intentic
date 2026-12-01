import { withheldTools } from "./withheld-tools.js";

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
