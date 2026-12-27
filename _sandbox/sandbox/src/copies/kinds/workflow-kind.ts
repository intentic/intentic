import { WorkflowSchema } from "@intentic/sandbox-contract/schemas/workflows";
import { z } from "zod";
import type { Services } from "../../composition.js";
import { canon } from "../../definition/definition.js";
import { opt, present } from "../../opt.js";
import type { CopyKind } from "../kind.js";
import { type KeptDeps, keptAs } from "./kept.js";

// WORKFLOW DESIGNS. A design does nothing until somebody runs it. Left out: its runs, which are what happened there; the
// address and token of a gate, since the pipelines that know them ask the other sandbox (this one makes its own); which
// account pays for a step, whose id means nothing here.

export type WorkflowKindDeps = KeptDeps & Pick<Services, "workflows" | "doorTokens">;

const nameOf = (id: string): string => id.slice("workflow:".length);

const BeforeSchema = z.object({ workflow: WorkflowSchema.optional() });
const DocumentSchema = z.object({ workflow: WorkflowSchema });

type Workflow = z.infer<typeof WorkflowSchema>;

const travelling = (workflow: Workflow): Workflow => ({ ...workflow, steps: workflow.steps.map(({ account: _account, ...step }) => step) });

export const workflowKind = (deps: WorkflowKindDeps): CopyKind => {
    const kept = keptAs(deps, BeforeSchema);
    const save = async (workflow: Workflow): Promise<void> => {
        // Made or rewritten, whichever this is; removed in between, it is made after all.
        if ((await deps.workflows.save(workflow, true)) === "conflict" && (await deps.workflows.save(workflow, false)) === "missing") {
            await deps.workflows.save(workflow, true);
        }
        await (workflow.gate === undefined ? deps.doorTokens.remove("gate", workflow.id) : deps.doorTokens.ensure("gate", workflow.id));
    };
    return {
        kind: "workflow",
        list: async ({ fingerprint }) =>
            (await deps.workflows.list()).map((workflow) => ({
                id: `workflow:${workflow.id}`,
                label: workflow.name,
                ...opt("detail", workflow.description?.slice(0, 300)),
                credentials: false,
                fingerprint: fingerprint(canon(travelling(workflow))),
            })),
        pack: async (id) => {
            const workflow = await deps.workflows.get(nameOf(id));
            if (workflow === undefined) {
                throw new Error("This workflow is no longer there.");
            }
            return { document: { workflow: travelling(workflow) }, trees: [] };
        },
        place: async (placing) => {
            const { workflow } = DocumentSchema.parse(placing.document);
            const { undo } = await kept.before(placing, async () => present({ workflow: await deps.workflows.get(workflow.id) }));
            await save(workflow);
            return { undo };
        },
        undo: async (id, undo) => {
            const { workflow } = await kept.open(id, undo);
            if (workflow === undefined) {
                await deps.workflows.remove(nameOf(id));
                await deps.doorTokens.remove("gate", nameOf(id));
                return;
            }
            await save(workflow);
        },
    };
};
