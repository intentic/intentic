import { procedure } from "../protocol/route-meta.js";
import { FindingLeaveSchema, FindingsSchema, FindingsStartSchema } from "../schemas/findings.js";

// The findings an agent starts on by itself (schemas/findings.ts). A person's to time, to leave one out of and to start
// early; an agent does either as a press it makes for one.
const pressRoute = procedure.meta({ control: "never", panel: false, extension: false });

export const findingsContract = {
    list: procedure
        .meta({ control: "never", agent: true })
        .route({
            method: "GET",
            path: "/findings",
            summary: "What waits for tonight's agents",
            description: "The problems found that an agent will be started on by itself, and when. Whatever is urgent is not among them: it was started on already.",
        })
        .output(FindingsSchema),
    time: pressRoute
        .meta({ agent: "lasting" })
        .route({ method: "POST", path: "/findings/time", summary: "Say when agents start on findings", description: "Every night at a time, together, or each as it is found." })
        .input(FindingsStartSchema)
        .output(FindingsSchema),
    leave: pressRoute
        .meta({ agent: "managed" })
        .route({ method: "POST", path: "/findings/leave", summary: "Leave a finding out, or take it back in", description: "No agent starts on it by itself. It stays in the Inbox, where a person can still put one on it." })
        .input(FindingLeaveSchema)
        .output(FindingsSchema),
    now: pressRoute
        .meta({ agent: "managed" })
        .route({ method: "POST", path: "/findings/now", summary: "Start on what waits now", description: "The findings waiting for tonight start now, a few at a time." })
        .output(FindingsSchema),
};
