import { TaskChecklist } from "./task-checklist.js";

// Every result string here is verbatim from a live 2.1.220 turn: the parser has no other contract.
const create = (list: TaskChecklist, toolUseId: string, subject: string, id: string, activeForm?: string) => {
    list.created(toolUseId, { subject, description: subject, ...(activeForm !== undefined ? { activeForm } : {}) });
    return list.resolved(toolUseId, `Task #${id} created successfully: ${subject}`);
};

test("a create renders once its result names the task, in the order asked, and never when no id came back", () => {
    const list = new TaskChecklist();
    list.created("t1", { subject: "Gamma one", description: "Gamma one", activeForm: "Doing gamma" });
    expect(list.resolved("t2", "Task #9 created successfully: other")).toBeUndefined();
    expect(list.resolved("t1", "Task #1 created successfully: Gamma one")).toEqual([{ content: "Gamma one", status: "pending", activeForm: "Doing gamma" }]);
    expect(create(list, "t3", "Second", "2")?.map((task) => task.content)).toEqual(["Gamma one", "Second"]);
    list.created("t4", { subject: "Lost" });
    expect(list.resolved("t4", "Task creation failed")).toBeUndefined();
    expect(list.updated({ taskId: "3", status: "completed" })).toBeUndefined();
});

test("an update patches the task it names in place, drops a deleted one, and ignores one never seen", () => {
    const list = new TaskChecklist();
    create(list, "t1", "Keep", "1", "Keeping");
    create(list, "t2", "Drop", "2");
    expect(list.updated({ taskId: "7", status: "deleted" })).toBeUndefined();
    expect(list.updated({ taskId: "2", status: "deleted" })).toEqual([{ content: "Keep", status: "pending", activeForm: "Keeping" }]);
    expect(list.updated({ taskId: "1", status: "in_progress" })).toEqual([{ content: "Keep", status: "in_progress", activeForm: "Keeping" }]);
    expect(list.updated({ taskId: "1", subject: "Renamed", activeForm: "Renaming" })).toEqual([{ content: "Renamed", status: "in_progress", activeForm: "Renaming" }]);
});

// TaskList omits the spinner label, so a resync carries it forward.
test("TaskList is authoritative: it adopts tasks created before we attached, clears on empty, and is left alone when unreadable", () => {
    const list = new TaskChecklist();
    create(list, "t1", "Gamma one", "1", "Doing gamma");
    expect(list.listed("#1 [completed] Gamma one\n#2 [in_progress] Delta two")).toEqual([
        { content: "Gamma one", status: "completed", activeForm: "Doing gamma" },
        { content: "Delta two", status: "in_progress" },
    ]);
    expect(list.listed("Some other tool's output")).toBeUndefined();
    expect(list.listed("")).toEqual([]);
});

test("a seed adopts the session's rows, so an update naming a task from an earlier turn applies; an empty one is no seed", () => {
    const list = new TaskChecklist();
    expect(list.seed([])).toBeUndefined();
    expect(
        list.seed([
            { id: "1", subject: "Plan", status: "completed" },
            { id: "2", subject: "Build", status: "in_progress", activeForm: "Building" },
        ]),
    ).toEqual([
        { content: "Plan", status: "completed" },
        { content: "Build", status: "in_progress", activeForm: "Building" },
    ]);
    expect(list.updated({ taskId: "2", status: "completed" })?.map((task) => task.status)).toEqual(["completed", "completed"]);
    // And a create in the resumed turn continues the list rather than starting one.
    expect(create(list, "t4", "Ship", "4")?.map((task) => task.content)).toEqual(["Plan", "Build", "Ship"]);
});

// The structured output outranks the text; the text stays the fallback for a CLI that sends none.
test("a create's and a list's structured output is read before their text", () => {
    const list = new TaskChecklist();
    list.created("t1", { subject: "Gamma one" });
    expect(list.resolved("t1", "reworded beyond recognition", { task: { id: "4" } })).toEqual([{ content: "Gamma one", status: "pending" }]);
    expect(list.updated({ taskId: "4", status: "completed" })).toEqual([{ content: "Gamma one", status: "completed" }]);
    expect(list.listed("reworded", { tasks: [] })).toEqual([]);
    expect(list.listed("reworded", { task: { id: "4" } })).toBeUndefined();
});
