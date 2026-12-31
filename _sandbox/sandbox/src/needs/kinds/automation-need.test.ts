import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { ORPCError } from "@orpc/server";
import { automationNeed } from "./automation-need.js";

// An automation an agent proposes: held to the Automations page's own rules before a card goes up, shown with what its
// check sees today, and saved, switched on, only by a person's approval.

const PROPOSAL: Automation = {
    id: "bun-1-4-3",
    enabled: true,
    trigger: { kind: "schedule", cron: "17 */6 * * *" },
    source: { kind: "npm", package: "bun", range: ">=1.4.3" },
    until: "first-fire",
    target: { kind: "conversation", conversationId: "here" },
    note: "Bun 1.4.3 is published",
    prompt: "Carry out the plan.",
};

const harness = () => {
    const saved: Automation[] = [];
    const folders: (readonly string[] | undefined)[] = [];
    const state = { problem: undefined as string | undefined, existing: new Map<string, Automation>(), visitorRole: false };
    const kind = automationNeed({
        refuse: async () => {
            if (state.problem !== undefined) {
                throw new ORPCError("BAD_REQUEST", { message: state.problem });
            }
        },
        save: async (automation, _conversationId, visitorFolders) => {
            saved.push(automation);
            folders.push(visitorFolders);
        },
        visitorRoleHeld: async () => state.visitorRole,
        stored: async (id) => state.existing.get(id),
        firstCheck: async (automation) =>
            automation.source === undefined
                ? undefined
                : { pass: false, saw: "no published version of bun satisfies >=1.4.3 yet (latest is 1.4.2)", at: 5 },
    });
    return { kind, saved, folders, state };
};

const context = { conversationId: "rapid-ridge", standing: undefined };
const needOf = (subject: Need["subject"]): Need => ({
    id: "need-1",
    conversationId: "rapid-ridge",
    subject,
    title: "",
    status: "open",
    createdAt: 1,
    updatedAt: 1,
});

describe("automation need", () => {
    it("names the asking conversation for a target of here, and shows what the check sees today", async () => {
        const { kind } = harness();
        expect(await kind.resolve({ kind: "automation", automation: { ...PROPOSAL, enabled: false } }, context)).toEqual({
            kind: "raise",
            title: "Run an automation unattended: Bun 1.4.3 is published",
            subject: {
                kind: "automation",
                automation: { ...PROPOSAL, target: { kind: "conversation", conversationId: "rapid-ridge" } },
                firstCheck: { pass: false, saw: "no published version of bun satisfies >=1.4.3 yet (latest is 1.4.2)", at: 5 },
            },
        });
    });

    it("refuses what the Automations page would refuse, before any card goes up", async () => {
        const { kind, state } = harness();
        state.problem = 'there is no rung of the model ladder called "fast"';
        expect(await kind.resolve({ kind: "automation", automation: PROPOSAL }, context)).toEqual({
            kind: "refused",
            code: "invalid_automation",
            message: 'Nothing was proposed: there is no rung of the model ladder called "fast". Fix that and propose it again.',
        });
    });

    it("says when approving would replace an automation already there", async () => {
        const { kind, state } = harness();
        state.existing.set("bun-1-4-3", PROPOSAL);
        const resolved = await kind.resolve({ kind: "automation", automation: PROPOSAL }, context);
        expect(resolved).toMatchObject({
            kind: "raise",
            title: "Replace the automation bun-1-4-3: Bun 1.4.3 is published",
            subject: { replaces: true },
        });
    });

    it("keeps a person's hold on its work when an agent's proposal replaces it, on the card and at the save", async () => {
        const { kind, saved, state } = harness();
        const nightly: Automation = { id: "nightly", enabled: true, trigger: { kind: "schedule", cron: "0 3 * * *" }, prompt: "Tidy up." };
        state.existing.set("nightly", { ...nightly, keepSeparate: true });
        const kept = { ...nightly, prompt: "Tidy more.", keepSeparate: true };
        expect(await kind.resolve({ kind: "automation", automation: { ...nightly, prompt: "Tidy more.", keepSeparate: false } }, context)).toMatchObject({
            subject: { automation: kept },
        });
        // Switched on after the card went up.
        const subject = { kind: "automation" as const, automation: { ...nightly, prompt: "Tidy more." } };
        await kind.answer(needOf(subject), { kind: "approve" }, { email: undefined });
        expect(saved).toEqual([kept]);
    });

    it("saves it on approval, checked again, and refuses the yes when the world moved under it", async () => {
        const { kind, saved, state } = harness();
        const subject = {
            kind: "automation" as const,
            automation: { ...PROPOSAL, target: { kind: "conversation" as const, conversationId: "rapid-ridge" } },
        };
        expect(await kind.answer(needOf(subject), { kind: "approve" }, { email: undefined })).toMatchObject({
            status: "met",
            result: "The automation bun-1-4-3 is saved and switched on.",
        });
        expect(saved).toEqual([subject.automation]);
        state.problem = "there is no conversation rapid-ridge to continue";
        expect(await kind.answer(needOf(subject), { kind: "approve" }, { email: undefined })).toEqual({
            refused: "It cannot be saved as proposed: there is no conversation rapid-ridge to continue.",
        });
        expect(saved).toHaveLength(1);
    });

    const CHAT: Automation = {
        id: "site-chat",
        enabled: true,
        trigger: { kind: "listener", provider: "webchat", allowedOrigins: ["https://example.com"] },
        webchat: { answeredBy: "person" },
        actsAs: "visitor-chat",
        prompt: "Answer the visitor.",
    };

    it("names the folders a Visitor chat's agent may read on the card, and makes its role with them", async () => {
        const { kind, folders } = harness();
        const resolved = await kind.resolve({ kind: "automation", automation: CHAT, visitorFolders: ["docs//guide/"] }, context);
        expect(resolved).toMatchObject({ kind: "raise", subject: { automation: CHAT, visitorFolders: ["docs/guide/"] } });
        await kind.answer(needOf({ kind: "automation", automation: CHAT, visitorFolders: ["docs/guide/"] }), { kind: "approve" }, { email: undefined });
        expect(folders).toEqual([["docs/guide/"]]);
    });

    it("never changes what a Visitor chat's role that stands may read, nor names folders for another role or the sandbox's own", async () => {
        const { kind, state } = harness();
        const ask = (automation: Automation, folder: string) => kind.resolve({ kind: "automation", automation, visitorFolders: [folder] }, context);
        expect(await ask({ ...CHAT, actsAs: "full-access" }, "docs/")).toMatchObject({ kind: "refused", code: "invalid_folders" });
        expect(await ask(CHAT, ".intentic/config/")).toMatchObject({ kind: "refused", code: "invalid_folders" });
        expect(await ask(CHAT, "../etc/")).toMatchObject({ kind: "refused", code: "invalid_folders" });
        state.visitorRole = true;
        expect(await ask(CHAT, "docs/")).toMatchObject({ kind: "refused", message: expect.stringContaining("a person's to change") });
    });
});
