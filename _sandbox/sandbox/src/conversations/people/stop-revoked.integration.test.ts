import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import type { TurnSpeaker } from "@intentic/sandbox-contract/schemas/speaker";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { pino } from "pino";
import type { TurnBase } from "../../agent/providers/agent-request.js";
import { createApp } from "../../app.js";
import { createAuthorizer } from "../../auth/auth.js";
import { createAuthSlice } from "../../auth/auth-slice.js";
import { createAuthConnections } from "../../auth/connections.js";
import { revokeHeld } from "../../auth/members/revoke-held.js";
import { testConfig } from "../../env.config.testing.js";
import { clientFor } from "../../harness/route-client.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { startedRun } from "../../harness/route-turns.testing.js";
import { opt } from "../../opt.js";
import { spokenBy } from "../../seams/turn-speaker.js";
import { liveRunOf } from "../actor/conversation-holdings.js";

// A RUNNING TURN ENDS WITH THE ACCESS IT STARTED ON (stop-revoked.ts): who is off the roster, or lower on it, has no agent
// at work here, and nobody else's stops. Driven through the slice's own roster and the real routes, with every turn held
// open until it is stopped.

const OWNER = "ada@example.com";
const BOB = "bob@example.com";
const CY = "cy@example.com";

const sandbox = async () => {
    const root = mkdtempSync(join(tmpdir(), "stop-revoked-"));
    const config = { ...testConfig, historyRoot: join(root, "history") };
    const slice = createAuthSlice(config, join(root, "work"), pino({ level: "silent" }));
    await slice.members.add(BOB, { tier: "maintainer" });
    await slice.members.add(CY, { tier: "maintainer" });
    const emails: Record<string, string> = { "tok-ada": OWNER, "tok-bob": BOB, "tok-cy": CY };
    const authorizer = createAuthorizer({
        verify: async (bearer) => {
            const email = emails[bearer];
            if (email === undefined) {
                throw new Error("not a test bearer");
            }
            return { email };
        },
        owner: { read: async () => OWNER, write: async () => undefined },
        members: slice.members,
    });
    const gates = new Map<string, () => void>();
    const svc = services({
        config,
        auth: { ...authorizer, connections: createAuthConnections() },
        members: slice.members,
        controlTokens: slice.controlTokens,
        services: slice.services,
        ownerEmail: async () => OWNER,
        async *agent(request: Pick<TurnBase, "spec" | "signal">): AsyncGenerator<AgentEvent> {
            await new Promise<void>((release) => {
                // The words themselves, which come last: what the sandbox puts ahead of them is not the asker's.
                gates.set(request.spec.prompt.split("\n").at(-1) ?? "", release);
                request.signal.addEventListener("abort", () => release(), { once: true });
            });
            yield { kind: "done" };
        },
    });
    const app = createApp(svc);
    const as = (who: "ada" | "bob" | "cy") => clientFor(app, { bearer: `tok-${who}` });
    const running = (...ids: string[]): string[] => ids.filter((id) => liveRunOf(svc.conversations, id) !== undefined);
    // Its runtime is at work, past everything that decides what it may reach.
    const atWork = (prompt: string): Promise<void> => waitFor(() => expect([...gates.keys()]).toContain(prompt), SETTLES);
    return {
        as,
        running,
        svc,
        asks: async (who: "ada" | "bob" | "cy", conversationId: string): Promise<void> => {
            const prompt = `${conversationId}, asked by ${who}`;
            await startedRun(as(who), { prompt, conversationId, isolated: true });
            await atWork(prompt);
        },
        // A turn nobody typed: another agent's, or the sandbox's own.
        spoken: async (speaker: TurnSpeaker, conversationId: string, runAs?: string): Promise<void> => {
            const prompt = `${conversationId}, spoken by ${speaker.kind}`;
            await svc.turns.start({ prompt, conversationId, isolated: true, ...spokenBy(speaker), ...opt("runAs", runAs) });
            await atWork(prompt);
        },
        ends: async (conversationId: string): Promise<void> => {
            const run = liveRunOf(svc.conversations, conversationId);
            for (const [prompt, release] of gates) {
                if (prompt.startsWith(`${conversationId},`)) {
                    release();
                }
            }
            await run?.waitUntilFinished();
        },
        remove: async (email: string) => (await as("ada").members.revoke({ email })).ended,
        grant: async (email: string, tier: MemberTier) => (await as("ada").members.grant({ email, tier })).ended,
        // Every turn still held open, let go so none outlives its test.
        [Symbol.asyncDispose]: async () => {
            for (const release of gates.values()) {
                release();
            }
        },
    };
};

test("removing a person stops the turns running for them, says which, and leaves everybody else's", async () => {
    await using box = await sandbox();
    await box.asks("bob", "bobs");
    await box.asks("cy", "cys");
    await box.asks("ada", "adas");

    expect(await box.remove(BOB)).toEqual({ stopped: ["bobs"] });

    expect(box.running("bobs", "cys", "adas")).toEqual(["cys", "adas"]);
});

test("a person who leaves takes their running turns with them", async () => {
    await using box = await sandbox();
    await box.asks("cy", "cys");
    await box.as("cy").members.leave();
    expect(box.running("cys")).toEqual([]);
});

test("lowering a person stops their running turn, which started on what they held before", async () => {
    await using box = await sandbox();
    await box.asks("bob", "bobs");
    expect(await box.grant(BOB, "collaborator")).toEqual({ stopped: ["bobs"] });
    expect(box.running("bobs")).toEqual([]);
});

test("a change that widens a person's access, or leaves their tier where it was, stops nothing", async () => {
    await using box = await sandbox();
    await box.asks("cy", "cys");
    expect(await box.grant(CY, "maintainer")).toBeUndefined();
    // Raised to where they are now, which is what the roster says by the time it is told.
    expect(await revokeHeld(box.svc, CY, "collaborator")).toEqual({});
    // Nobody can say what they held, and they are still here.
    expect(await revokeHeld(box.svc, CY)).toEqual({});
    expect(box.running("cys")).toEqual(["cys"]);
});

test("in a conversation several people share, only the turn the removed person asked for stops", async () => {
    await using box = await sandbox();
    // Both took their turn in both; the one running is Cy's in the first and Bob's in the second.
    await box.asks("bob", "first");
    await box.ends("first");
    await box.asks("cy", "first");
    await box.asks("cy", "second");
    await box.ends("second");
    await box.asks("bob", "second");

    expect(await box.remove(BOB)).toEqual({ stopped: ["second"] });

    expect(box.running("first", "second")).toEqual(["first"]);
});

test("a subagent goes as the turn that spawned it does, and stands on its people once that turn has ended", async () => {
    await using box = await sandbox();
    await box.asks("bob", "bobs");
    await box.spoken({ kind: "agent", conversationId: "bobs" }, "bobs-child");
    await box.asks("cy", "cys");
    await box.spoken({ kind: "agent", conversationId: "cys" }, "cys-child");
    await box.asks("bob", "over");
    await box.spoken({ kind: "agent", conversationId: "over" }, "overs-child");
    await box.ends("over");

    const ended = await box.remove(BOB);

    expect(ended?.stopped?.toSorted()).toEqual(["bobs", "bobs-child", "overs-child"]);
    expect(box.running("bobs", "bobs-child", "cys", "cys-child", "overs-child")).toEqual(["cys", "cys-child"]);
});

test("a turn the sandbox started on a conversation stops when nobody it acts for is left", async () => {
    await using box = await sandbox();
    await box.asks("bob", "alone");
    await box.ends("alone");
    await box.spoken({ kind: "sandbox", source: "watch" }, "alone");
    await box.asks("bob", "shared");
    await box.ends("shared");
    await box.asks("cy", "shared");
    await box.ends("shared");
    await box.spoken({ kind: "sandbox", source: "watch" }, "shared");
    // Nobody's: an automation's own.
    await box.spoken({ kind: "sandbox", source: "automation" }, "nobodys");

    expect(await box.remove(BOB)).toEqual({ stopped: ["alone"] });

    expect(box.running("alone", "shared", "nobodys")).toEqual(["shared", "nobodys"]);
});

test("a turn an API key or a service set going goes with the person whose authority it carries", async () => {
    await using box = await sandbox();
    await box.svc.controlTokens.mint("bobs-key", "drive", { createdBy: BOB });
    await box.svc.controlTokens.mint("cys-key", "drive", { createdBy: CY });
    await box.svc.services.upsert({ id: "nightly", label: "Nightly", steward: BOB });
    await box.spoken({ kind: "program", token: "bobs-key" }, "bobs-program");
    await box.spoken({ kind: "program", token: "cys-key" }, "cys-program");
    await box.spoken({ kind: "sandbox", source: "automation" }, "bobs-service", "nightly");

    expect((await box.remove(BOB))?.stopped?.toSorted()).toEqual(["bobs-program", "bobs-service"]);

    expect(box.running("bobs-program", "cys-program", "bobs-service")).toEqual(["cys-program"]);
});
