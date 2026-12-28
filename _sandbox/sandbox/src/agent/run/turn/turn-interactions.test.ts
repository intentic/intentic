import type { AskQuestion } from "@intentic/sandbox-contract/events/requests";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { type LiveRun, RUNS } from "../../../conversations/actor/conversation-holdings.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import type { SecretAnswer } from "../../../needs/secret-answer.js";
import { withSecretsKept } from "./turn-interactions.js";

// A Codex question can ask for a secret, and an editor from before that knew it answers in plain words. A card's answers are
// kept in the transcript, so the value is stored and its reference put in its place before the card settles.
const KEY: AskQuestion = { question: "Paste the key", header: "Key", multiSelect: false, options: [{ label: "Skip it", description: "" }], secret: true };
const PLAIN: AskQuestion = { question: "Which region?", header: "Region", multiSelect: false, options: [] };

const servicesWith = (questions: readonly AskQuestion[]) => {
    const kept: SecretAnswer[] = [];
    const { conversations } = memoryFleet();
    const row: TranscriptRow = { role: "assistant", text: "", question: { requestId: "r1", status: "pending", questions: [...questions] } };
    conversations.holdings(RUNS).hold("c1", "c1", unstubbed<LiveRun>("run", { rows: [row], expired: () => false }));
    const services: Pick<Services, "conversations" | "secretAnswer"> = {
        conversations,
        secretAnswer: async (given) => {
            kept.push(given);
            return "KEY";
        },
    };
    return { services, kept };
};
const reply = (answers: Record<string, string[]>): AgentReply => ({ kind: "question", requestId: "r1", answers });

describe("withSecretsKept", () => {
    test("stores a secret written out and answers with its reference; the other answers stay as given", async () => {
        const { services, kept } = servicesWith([PLAIN, KEY]);
        expect(await withSecretsKept(services, "c1", reply({ "Which region?": ["eu-west"], "Paste the key": ["sk-123"] }))).toEqual(
            reply({ "Which region?": ["eu-west"], "Paste the key": ["{{secret:KEY}}"] }),
        );
        expect(kept).toEqual([{ conversationId: "c1", asked: "Paste the key", value: "sk-123" }]);
    });

    test("takes a secret typed to the whole card out of every answer, stored once", async () => {
        const { services, kept } = servicesWith([PLAIN, KEY]);
        const answered = await withSecretsKept(services, "c1", reply({ "Which region?": ["sk-123"], "Paste the key": ["sk-123"] }));
        expect(JSON.stringify(answered)).not.toContain("sk-123");
        expect(kept).toHaveLength(1);
    });

    test.each([["a reference", "{{secret:OTHER}}"], ["one of its options", "Skip it"], ["nothing", ""]])("%s is no value to store", async (_what, words) => {
        const { services, kept } = servicesWith([KEY]);
        expect(await withSecretsKept(services, "c1", reply({ "Paste the key": [words] }))).toEqual(reply({ "Paste the key": [words] }));
        expect(kept).toEqual([]);
    });
});
