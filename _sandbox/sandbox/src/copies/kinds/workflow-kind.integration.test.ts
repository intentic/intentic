import { WorkflowSchema } from "@intentic/sandbox-contract/schemas/workflows";
import { carry, itemOf, removeSandboxes, sandboxAt, stateOf, takeBack, type TestSandbox } from "./kinds.testing.js";
import { workflowKind } from "./workflow-kind.js";

afterEach(removeSandboxes);

const ID = "workflow:ship";

const design = (prompt: string, account: string) =>
    WorkflowSchema.parse({
        id: "ship",
        name: "Ship it",
        maxParallel: 2,
        steps: [
            {
                id: "judge",
                title: "Judge",
                goal: prompt,
                needs: [],
                handoff: "fresh",
                output: { kind: "json", fields: [{ name: "verdict", type: "string", description: "Ship it or not", required: true }] },
                checks: [],
                context: "fresh",
                maxIterations: 3,
                agent: "claude",
                account,
            },
        ],
        gate: { step: "judge", field: "verdict", pass: ["ship"] },
    });

const designed = async (prompt: string): Promise<TestSandbox> => {
    const sandbox = await sandboxAt();
    await sandbox.services.workflows.save(design(prompt, "an-account-there"), true);
    await sandbox.services.doorTokens.ensure("gate", "ship");
    return sandbox;
};

test("a design arrives without the account it ran on there, and its gate gets a token of this sandbox's own", async () => {
    const [from, to] = [await designed("Build it"), await sandboxAt()];
    const [source, target] = [workflowKind(from.services), workflowKind(to.services)];
    const { packed, placed, again } = await carry(source, { kind: target, at: to }, ID);
    const token = await to.services.doorTokens.peek("gate", "ship");
    expect(await again()).toEqual(placed);

    const { account: _there, ...step } = design("Build it", "x").steps[0]!;
    expect((await to.services.workflows.get("ship"))?.steps[0]).toEqual(step);
    expect(token).toBeString();
    expect(await to.services.doorTokens.peek("gate", "ship")).toBe(token);
    expect(JSON.stringify(packed.document)).not.toContain((await from.services.doorTokens.peek("gate", "ship"))!);
    expect(stateOf((await itemOf(source, ID))!, await itemOf(target, ID))).toBe("same");

    await takeBack(target, ID, placed);
    expect(await to.services.workflows.list()).toEqual([]);
    expect(await to.services.doorTokens.peek("gate", "ship")).toBe(undefined);
});

test("one replaced here comes back as it was", async () => {
    const [from, to] = [await designed("Theirs"), await designed("Ours")];
    const [source, target] = [workflowKind(from.services), workflowKind(to.services)];
    const before = await to.services.workflows.get("ship");
    expect(stateOf((await itemOf(source, ID))!, await itemOf(target, ID))).toBe("changed");
    const { placed } = await carry(source, { kind: target, at: to }, ID);
    expect((await to.services.workflows.get("ship"))?.steps[0]?.goal).toBe("Theirs");
    await takeBack(target, ID, placed);
    expect(await to.services.workflows.get("ship")).toEqual(before);
});
