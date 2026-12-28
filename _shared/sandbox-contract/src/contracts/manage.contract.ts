import { procedure } from "../protocol/route-meta.js";
import { ManageActionsSchema } from "../schemas/manage.js";

// What an agent may do of what a person does in the editor, and what each waits for: the `manage` command's own list. The
// actions themselves are the routes the editor's buttons call, each saying so beside it (route-meta.ts `AgentPress`).
export const manageContract = {
    actions: procedure
        .meta({ agent: true, floor: "maintainer", control: "never" })
        .route({
            method: "GET",
            path: "/manage/actions",
            summary: "What an agent may do of what you do in the editor",
            description:
                "Every action of the editor's an agent can ask for, with what it takes and what it waits for: the guardrail for managing the sandbox, or a card each time.",
        })
        .output(ManageActionsSchema),
};
