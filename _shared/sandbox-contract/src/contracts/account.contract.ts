import { procedure } from "../protocol/route-meta.js";
import { DropSendOutcomeSchema, DropSendSchema } from "../schemas/account-routes.js";
import { AccountOutboxSchema, AccountProjectsSchema, AccountSendOutcomeSchema, AccountSendSchema } from "../schemas/issues.js";

// The sending side of account-level report routing, for the `projects` command on the agent's PATH: report a problem to
// whichever sandbox claims a project (delivered now or kept in the outbox), what is still waiting, and the projects this
// sandbox claims. The doors another sandbox delivers at are raw, each on the pass it presents.
const accountRoute = procedure.meta({ agent: true, control: "never" });

export const accountContract = {
    projects: accountRoute
        .route({
            method: "GET",
            path: "/account/projects",
            summary: "The projects this sandbox claims",
            description: "A problem any sandbox on the account reports about one of these comes here.",
        })
        .output(AccountProjectsSchema),
    // For Settings ▸ Projects and `projects suggest`.
    suggestProjects: accountRoute
        .route({
            method: "GET",
            path: "/account/projects/suggest",
            summary: "The projects this workspace could claim",
            description: "Read off its repositories' remotes, whatever is claimed already.",
        })
        .meta({ floor: "maintainer" })
        .output(AccountProjectsSchema),
    outbox: accountRoute
        .route({
            method: "GET",
            path: "/account/outbox",
            summary: "Reports still waiting to be delivered",
            description: "Each with how often it was tried, when it is tried next, and what the last attempt came to.",
        })
        .output(AccountOutboxSchema),
    report: accountRoute
        .route({
            method: "POST",
            path: "/account/outbox",
            summary: "Report a problem to whoever claims a project",
            description:
                "Delivered now if the sandbox that claims the project answers, else kept and tried again for a week. The answer says which, or why it was refused for good.",
        })
        .input(AccountSendSchema)
        .output(AccountSendOutcomeSchema),
    // `contacts send` to a sandbox named as the account names it (2026-11-27): a message over the contact the platform's
    // word finds (schemas/account-routes.ts).
    drop: accountRoute
        .route({
            method: "POST",
            path: "/account/drops",
            summary: "Send a note and files to a sandbox by its account name",
            description:
                "For an agent's turn alone, which proves the conversation it is. It goes as a message from the one person that conversation acts for, and the answer says whether it arrived, waits, or was refused, or that the person was asked first.",
        })
        .input(DropSendSchema)
        .output(DropSendOutcomeSchema),
};
