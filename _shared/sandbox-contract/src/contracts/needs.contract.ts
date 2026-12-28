import { procedure } from "../protocol/route-meta.js";
import { OkSchema } from "../schemas/shared.js";
import {
    NeedAnswerInputSchema,
    NeedDoneInputSchema,
    NeedIdParamSchema,
    NeedRaisedSchema,
    NeedRaiseSchema,
    NeedReleaseInputSchema,
    NeedSchema,
    NeedSecretInputSchema,
    NeedsListSchema,
    NeedsQuerySchema,
    SecretAnswerInputSchema,
    SecretAnswerSchema,
} from "../schemas/needs.js";
import { GrantRevokeSchema, StandingGrantsSchema } from "../schemas/standing-grants.js";

// Needs: the agent's CLIs raise and withdraw them on the agent token; a person reads and
// answers them from the chat, the board and the Needs you inbox. Answering is the operating tier's, like the capability
// and secret routes an answer ends up writing through.

const agentDoor = procedure.meta({ agent: true, control: "never" });
const answerRoute = procedure.meta({ floor: "maintainer", control: "never" });
// A release is the one need its gate answers rather than the tier: the owner names its approvers from the whole roster
// (secrets.routes.ts `releasableBy`), so any member may reach the route, and the need admits exactly the people it names.
const releaseRoute = procedure.meta({ floor: "viewer", control: "never" });

export const needsContract = {
    ask: agentDoor
        .route({
            method: "POST",
            path: "/needs/ask",
            summary: "Ask a person for something the task needs",
            description:
                "Raises a need in the conversation the calling shell belongs to and holds the call up to `wait` seconds for an answer. Answers `met` when it is usable now (or already was), `open` when it is still waiting, and `refused` when nothing was raised or a person declined. An open need's answer reaches the conversation by itself.",
        })
        // Held open while the person decides, by design.
        .meta({ stream: true })
        .input(NeedRaiseSchema)
        .output(NeedRaisedSchema),
    mine: agentDoor
        .route({
            method: "GET",
            path: "/needs/mine",
            summary: "This conversation's needs",
            description: "Every need the calling shell's conversation raised, newest first, open or answered.",
        })
        .output(NeedsListSchema),
    withdraw: agentDoor
        .route({
            method: "POST",
            path: "/needs/{id}/withdraw",
            summary: "Withdraw a need",
            description: "Closes one of this conversation's open needs because the task no longer needs it. Its card says so.",
        })
        .input(NeedIdParamSchema)
        .output(NeedSchema),
    done: agentDoor
        .route({
            method: "POST",
            path: "/needs/{id}/done",
            summary: "Close a need as met, on the agent's word",
            description:
                "Closes one of this conversation's open needs as met, with what showed the agent it works: only a need no check of the daemon's can see met (a credential reported refused while its connection still probes fine), once a person said in the chat it was fixed. Any other need is refused: the daemon closes those itself.",
        })
        .input(NeedDoneInputSchema)
        .output(NeedSchema),
    list: procedure
        .route({
            method: "GET",
            path: "/needs",
            summary: "What agents are waiting on people for",
            description: "Needs across the sandbox, or one conversation's, newest first. Never a secret's value.",
        })
        .input(NeedsQuerySchema)
        .output(NeedsListSchema),
    answer: answerRoute
        .route({
            method: "POST",
            path: "/needs/{id}/answer",
            summary: "Answer a need",
            description:
                "Declines it, or says yes the way its card offered: accept a connection being set up, apply a change, grant for this conversation or the role, release a gated credential, approve an environment proposal. A release is refused from anyone the gate does not name.",
        })
        // A card's answer is a person's: never an extension's, whatever its manifest declares. The Secrets right opens it
        // below the operating tier for the one need it decides, a stack's secrets (kinds/deploy-need.ts), as the
        // Deployments board's own Grant is open to it; the handler refuses it every other.
        .meta({ extension: false, right: "secrets" })
        .input(NeedAnswerInputSchema)
        .output(NeedSchema),
    release: releaseRoute
        .route({
            method: "POST",
            path: "/needs/{id}/release",
            summary: "Release a gated credential, or decline",
            description:
                "A release need's answer, from one of the approvers its gate names, whatever their tier: release the credential to the conversation that asked, or decline. Any other need is answered through /needs/{id}/answer.",
        })
        .meta({ extension: false })
        .input(NeedReleaseInputSchema)
        .output(NeedSchema),
    provideSecret: answerRoute
        .route({
            method: "POST",
            path: "/needs/{id}/secret",
            summary: "Give a secret a need asked for",
            description:
                "Stores the value under the name the need asked for and meets it. The value goes to the sandbox's secret store and nowhere else: not the answer, not the transcript, not a log.",
        })
        // Puts a credential in motion: withheld from the panel token, and from an extension's as every answer is.
        .meta({ panel: false, extension: false })
        .input(NeedSecretInputSchema)
        .output(NeedSchema),
    keepSecret: answerRoute
        .route({
            method: "POST",
            path: "/needs/secrets",
            summary: "Answer a question with a secret",
            description:
                "Stores a value given as the answer to a question under a name of its own, never over one that is stored, and answers that name: the answer sent carries `{{secret:NAME}}` in the value's place. Its host guard starts on with no hosts, so every use asks a person first. The value goes to the sandbox's secret store and nowhere else.",
        })
        .meta({ panel: false, extension: false })
        .input(SecretAnswerInputSchema)
        .output(SecretAnswerSchema),
    grants: answerRoute
        .route({
            method: "GET",
            path: "/needs/grants",
            summary: "The yeses still standing",
            description:
                "Everything somebody allowed until it is taken back, newest first: what single conversations may do without asking and the gated credentials released to them, and the whole sandbox's command policy lines, approved hook sets, approved workspace extensions and managed stacks let receive secrets. Names only, never a value.",
        })
        .output(StandingGrantsSchema),
    revokeGrant: answerRoute
        .route({
            method: "POST",
            path: "/needs/grants/revoke",
            summary: "Take a yes back",
            description:
                "Takes one of them back, by its id or by what it covers. A conversation's next turn runs without it; a turn already running keeps what it mounted.",
        })
        .input(GrantRevokeSchema)
        .output(OkSchema),
};
