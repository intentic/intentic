import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { beginTurn } from "../../../conversations/actor/conversation-actors.testing.js";
import { messageDaemon } from "../../../conversations/recall/fleet-message.testing.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { MAX_MESSAGE_CHARS } from "../../../conversations/recall/fleet-writes.js";
import { sendElsewhere } from "../send-elsewhere.js";

// `send` to a name that is no subagent of the sender's: a conversation of this sandbox reads it as a peer's words, a
// contact is written to, and a name both could go by is the conversation's.

const PARENT = { conversationId: "writer", cwd: "/work" };
// Where the hourly budget a message to a peer spends is counted.
const historyRoot = mkdtempSync(join(tmpdir(), "send-elsewhere-"));
afterAll(() => rmSync(historyRoot, { recursive: true, force: true }));

const daemon = async () => {
    const fleet = memoryFleet();
    await fleet.agents.init();
    await beginTurn(fleet.conversations, { conversationId: "target", isolated: false, prompt: "earlier", profile: { agent: "claude", harness: "native" } }, 1);
    await fleet.conversations.send("target", { kind: "settle" }, 2).settled;
    const written: { readonly to: string; readonly message: string }[] = [];
    const contactWords: Services["contactWords"] = async (_from, to, message) => {
        if (to !== "ops" && to !== "target") {
            return undefined;
        }
        written.push({ to, message });
        return { ok: true, note: "Delivered." };
    };
    const { services, started } = messageDaemon(fleet, {
        contactWords,
        config: unstubbed<Services["config"]>("config", { historyRoot }),
        ownerEmail: async () => "owner@acme.test",
        members: unstubbed<Services["members"]>("members", { list: async () => [] }),
    });
    return { services, started, written };
};

test("a conversation's handle opens a turn on it as a peer's words, before any contact of that name", async () => {
    const { services, started, written } = await daemon();
    expect(await sendElsewhere(services, PARENT, "target", "The lockfile is mine.")).toMatchObject({ ok: true, note: expect.stringMatching(/^To the conversation `target`\. Opened a turn on it/u) });
    expect(started).toMatchObject([{ conversationId: "target" }]);
    expect(started[0]?.prompt).toContain("The lockfile is mine.");
    expect(written).toEqual([]);
});

test("a contact is written to, and a name nothing goes by is told every place it was looked for", async () => {
    const { services, started, written } = await daemon();
    expect(await sendElsewhere(services, PARENT, "ops", "The build is green.")).toEqual({ ok: true, note: "Delivered." });
    expect(written).toEqual([{ to: "ops", message: "The build is green." }]);
    const no = await sendElsewhere(services, PARENT, "nobody", "hello");
    expect(no).toMatchObject({ ok: false, message: expect.stringContaining("no contact it may write to") });
    expect(started).toEqual([]);
});

test("words too long for a peer, or to the sender itself, are sent nowhere", async () => {
    const { services, started } = await daemon();
    expect(await sendElsewhere(services, PARENT, "target", "x".repeat(MAX_MESSAGE_CHARS + 1))).toMatchObject({ ok: false, message: expect.stringContaining("Nothing was sent") });
    expect(await sendElsewhere(services, { ...PARENT, conversationId: "target" }, "target", "hello")).toMatchObject({ ok: false, message: expect.stringContaining("this conversation") });
    expect(started).toEqual([]);
});
