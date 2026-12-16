import { forgetRemoteRequest, noteRemoteRequest } from "../../runners/runner-requests.js";
import { parkedCards } from "../actor/parked-cards.js";
import { memoryFleet } from "../registry/agents-registry.testing.js";
import { questionDrafts } from "./question-drafts.js";

const draft = { selections: { 0: ["Postgres"] }, otherTexts: { 1: "Start small" } };

test("a second device reads its person's answer, a stale save cannot overwrite it and settlement drops every copy", async () => {
    const { conversations } = memoryFleet();
    const drafts = questionDrafts(conversations);
    const cards = parkedCards(conversations);
    const { id, wait } = cards.create("question", { kind: "question", requestId: "", cancelled: true });
    const answered = wait(new AbortController().signal);
    const saved = drafts.write(id, "a", 0, draft);
    expect(saved).toEqual({ pending: true, revision: 1, draft });
    expect(drafts.read(id, "a")).toEqual(saved);
    expect(drafts.read(id, "b")).toEqual({ pending: true, revision: 0 });
    expect(drafts.write(id, "a", 0, { selections: {}, otherTexts: {} })).toEqual({ ...saved, conflict: true });
    drafts.write(id, "b", 0, draft);
    cards.resolve({ kind: "question", requestId: id, answers: { Which: ["Postgres"] } });
    await answered;
    expect(drafts.read(id, "a")).toEqual({ pending: false, revision: 0 });
    expect(drafts.write(id, "b", 1, draft)).toEqual({ pending: false, revision: 0 });
});

test("aborting a turn and releasing a runner request both drop drafts without a mounted card", async () => {
    const { conversations } = memoryFleet();
    const drafts = questionDrafts(conversations);
    const { id, wait } = parkedCards(conversations).create("question", { kind: "question", requestId: "", cancelled: true });
    const controller = new AbortController();
    const aborted = wait(controller.signal);
    drafts.write(id, "a", 0, draft);
    controller.abort();
    await aborted;
    expect(drafts.read(id, "a").pending).toBe(false);
    noteRemoteRequest(id, { runnerId: "rog", conversationId: "elsewhere", question: true });
    expect(drafts.read(id, "a")).toEqual({ pending: true, revision: 0 });
    expect(drafts.write(id, "a", 0, draft).draft).toEqual(draft);
    forgetRemoteRequest(id);
    expect(drafts.read(id, "a").pending).toBe(false);
});
