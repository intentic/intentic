import { procedure } from "../protocol/route-meta.js";
import { SendIdSchema, SendJobSchema, SendJobsSchema, SendStartSchema } from "../schemas/sends.js";
import { OkSchema } from "../schemas/shared.js";

// Files sent elsewhere by the person who presses "Send to…" (schemas/sends.ts). Whoever may read a file may send it, as
// they may download it; what each source and target asks beyond that is the handler's. A person's press alone: an agent
// sends through `contacts`, which the owner's rules weigh.
const send = procedure.meta({ floor: "viewer", panel: false, extension: false, control: "never" });

export const sendsContract = {
    list: send
        .route({
            method: "GET",
            path: "/sends",
            summary: "Files you are sending",
            description: "Each send of yours under way with how far it is, and those that ended in the last half hour.",
        })
        .output(SendJobsSchema),
    start: send
        .route({
            method: "POST",
            path: "/sends",
            summary: "Send files somewhere",
            description:
                "Files of this workspace, of a message, or on a connected computer, to this sandbox's Downloads, to another of your sandboxes, or to a contact as a message. Answers at once; the sandbox carries the bytes, and GET /sends says how far it is.",
        })
        .input(SendStartSchema)
        .output(SendJobSchema),
    stop: send
        .route({
            method: "DELETE",
            path: "/sends/{id}",
            summary: "Stop a send",
            description: "What had not landed yet is dropped. One that already landed stays where it is.",
        })
        .input(SendIdSchema)
        .output(OkSchema),
};
