import { type Automation, startsAgent, type WatchKind, type WatchSource } from "@intentic/sandbox-contract/schemas/automations";
import type { AutomationFirstCheck, AutomationNeed, Need, NeedAsk, NeedSubject } from "@intentic/sandbox-contract/schemas/needs";
import { accessFolder, accessFolderRefusal } from "@intentic/sandbox-contract/policy/fence-paths";
import { VISITOR_CHAT_ROLE } from "@intentic/sandbox-contract/schemas/roles";
import { ORPCError } from "@orpc/server";
import { opt } from "../../opt.js";
import type { AskContext, Met, NeedKindHandler, Resolved } from "../need-kinds.js";

// An automation an agent proposes: "tell me when Bun 1.4.3 ships", "pick this back up when
// the release lands". Work that runs unattended spends an allowance and acts while nobody watches, so an agent never
// saves one itself: the card shows exactly what would be saved, with what its check sees today, and a person's
// approval is what saves it, held to the same rules the Automations page saves by.

export interface AutomationNeedDeps {
    // Throws the refusal the Automations page would show, as a BAD_REQUEST; resolves when it could be saved as it is.
    readonly refuse: (automation: Automation) => Promise<void>;
    // `conversationId`: the conversation that proposed it, whose people its notices are for. `visitorFolders`: what the
    // Visitor chat's role may read, where saving is what makes that role.
    readonly save: (automation: Automation, conversationId: string, visitorFolders?: readonly string[]) => Promise<void>;
    // Whether an access already holds the Visitor chat's role: then what it reaches is a person's to change, never a proposal's.
    readonly visitorRoleHeld: () => Promise<boolean>;
    // The automation saved under this id now, which the proposal would replace.
    readonly stored: (id: string) => Promise<Automation | undefined>;
    // A ready-made source checked once, for the card; undefined for a guard command, which is never run before approval.
    readonly firstCheck: (automation: Automation) => Promise<AutomationFirstCheck | undefined>;
    // The declaration of the kind a source names, when an extension declares it, so the card says it in the kind's words.
    readonly watchKind?: (source: WatchSource) => Promise<WatchKind | undefined>;
}

// The placeholder the CLI sends for "the conversation asking": resolved here, from the raising turn, rather than trusted
// from the shell's environment.
export const HERE = "here";

const refusalOf = (error: unknown): string | undefined => (error instanceof ORPCError && error.code === "BAD_REQUEST" ? error.message : undefined);

// The proposal as it would be saved: switched on, and a conversation target of "here" named.
const proposed = (automation: Automation, context: AskContext): Automation => {
    const target =
        automation.target?.kind === "conversation" && automation.target.conversationId === HERE
            ? { kind: "conversation" as const, conversationId: context.conversationId }
            : automation.target;
    return { ...automation, enabled: true, ...(target === undefined ? {} : { target }) };
};

// A person's "keep its work separate" outlives an agent's rewrite of the automation, which may be approved with nobody
// reading the card: only a person takes it off, on the automation's page.
const stillSeparate = (automation: Automation, stored: Automation | undefined): Automation =>
    stored?.keepSeparate === true && startsAgent(automation) ? { ...automation, keepSeparate: true } : automation;

const titleOf = (automation: Automation, replaces: boolean): string => {
    const what = automation.note ?? automation.id;
    return replaces ? `Replace the automation ${automation.id}: ${what}` : `Run an automation unattended: ${what}`;
};

// Why a proposal may not name the folders a Visitor chat's agent reads; undefined when it may. It only ever makes the role
// narrower than the daemon would, and only as the role is made.
const foldersRefusal = async (deps: AutomationNeedDeps, automation: Automation, folders: readonly string[]): Promise<string | undefined> => {
    if (automation.actsAs !== VISITOR_CHAT_ROLE) {
        return "the folders are the Visitor chat role's, so the automation has to act as it";
    }
    const refused = folders.map((folder) => accessFolderRefusal(folder)).find((refusal) => refusal !== undefined);
    return (
        refused ??
        ((await deps.visitorRoleHeld())
            ? "the Visitor chat role is there already, and what it may read is a person's to change, under Sandbox ▸ Roles ▸ Visitor chat ▸ Access"
            : undefined)
    );
};

export const automationNeed = (deps: AutomationNeedDeps): NeedKindHandler => {
    const subjectOf = (need: Need): AutomationNeed | undefined => (need.subject.kind === "automation" ? need.subject : undefined);

    const resolve = async (ask: NeedAsk, context: AskContext): Promise<Resolved> => {
        if (ask.kind !== "automation") {
            return { kind: "refused", code: "invalid", message: "Not an automation ask." };
        }
        const stored = await deps.stored(ask.automation.id);
        const automation = stillSeparate(proposed(ask.automation, context), stored);
        try {
            await deps.refuse(automation);
        } catch (error) {
            const refusal = refusalOf(error);
            if (refusal === undefined) {
                throw error;
            }
            return { kind: "refused", code: "invalid_automation", message: `Nothing was proposed: ${refusal}. Fix that and propose it again.` };
        }
        const visitorFolders = ask.visitorFolders?.map(accessFolder);
        const unfenced = visitorFolders === undefined ? undefined : await foldersRefusal(deps, automation, visitorFolders);
        if (unfenced !== undefined) {
            return { kind: "refused", code: "invalid_folders", message: `Nothing was proposed: ${unfenced}.` };
        }
        const replaces = stored !== undefined;
        const firstCheck = await deps.firstCheck(automation);
        const watchKind = automation.source === undefined ? undefined : await deps.watchKind?.(automation.source);
        const subject: AutomationNeed = {
            kind: "automation",
            automation,
            ...(replaces ? { replaces } : {}),
            ...(firstCheck === undefined ? {} : { firstCheck }),
            ...opt("watchKind", watchKind),
            ...opt("visitorFolders", visitorFolders),
        };
        return { kind: "raise", subject, title: titleOf(automation, replaces) };
    };

    return {
        resolve,
        // Met only by a person's approval; nothing else can save it.
        check: async (): Promise<Met | undefined> => undefined,
        answer: async (need, answer) => {
            const subject = subjectOf(need);
            if (subject === undefined || answer.kind !== "approve") {
                return { refused: "An automation proposal is answered by approving it, or declined." };
            }
            try {
                // Checked again: the world moved since it was proposed (a conversation archived, a moment passed).
                await deps.refuse(subject.automation);
                await deps.save(stillSeparate(subject.automation, await deps.stored(subject.automation.id)), need.conversationId, subject.visitorFolders);
            } catch (error) {
                const refusal = refusalOf(error);
                if (refusal === undefined) {
                    throw error;
                }
                return { refused: `It cannot be saved as proposed: ${refusal}.` };
            }
            return {
                status: "met",
                result: `The automation ${subject.automation.id} is saved and switched on.`,
                use: [
                    `\`automations show ${subject.automation.id}\` says what its check saw last and when it next runs.`,
                    "It runs whether or not this conversation does.",
                ],
            };
        },
        nextTurn: () => false,
        key: (subject: NeedSubject) => (subject.kind === "automation" ? subject.automation.id : ""),
    };
};
