import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { Service } from "@intentic/sandbox-contract/schemas/services";
import { withTimeout } from "@intentic/base/async";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { Hono } from "hono";
import { createApp } from "../app.js";
import { actorOfRequest, type AppEnv } from "../app-env.js";
import type { Actor } from "../auth/actor.js";
import type { Member } from "../auth/auth.js";
import { callerFence } from "../auth/caller-fence.js";
import { createAuthConnections } from "../auth/connections.js";
import { visibleTo } from "../auth/fleet-scope.js";
import type { ControlTokens, ResolvedControlToken } from "../auth/tokens/control-tokens.js";
import { clientFor, proven } from "../harness/route-client.testing.js";
import { tempWorkspace } from "../harness/route-fakes.testing.js";
import { services } from "../harness/route-services.testing.js";
import { memoryAccessProfiles, memoryMembersStore, memoryServicesStore } from "../harness/route-stores.testing.js";
import { diskTree } from "../workspace/disk-tree.testing.js";
import { openWorkspaceFile, readWorkspaceFile, statWorkspaceFileSize } from "../workspace/files/workspace-files.js";
import { fenceOpens } from "../workspace/layout/workspace-fence.js";
import { fakeFiles } from "../workspace/workspace-slice.testing.js";

// WHAT A KEY REACHES, over the daemon's own HTTP surface. (2026-12-28) A key minted to act as a bot kept to `support/`
// read `finance/payroll.csv`, where a person kept to the same folder was refused: a request with no signed-in person
// behind it was read as the owner's own tool. And a conversation it started was born with no folders at all.

const OWNER = "ada@example.com";
const STEWARD = "sam@example.com";
const HELPER: Service = { id: "helper", label: "Helper", steward: STEWARD, profile: "desk" };
const DESK: AccessProfile = { id: "desk", areas: ["support/"] };
const DOCS: AccessProfile = { id: "docs", areas: ["docs/"] };
const KEYS: Readonly<Record<string, ResolvedControlToken>> = {
    ict_bot: { id: "ct-bot", label: "desk", scope: "drive", runAs: "helper" },
    ict_plain: { id: "ct-plain", label: "ci", scope: "drive" },
};

const daemon = async (roster: Member[] = [{ email: STEWARD, tier: "collaborator" }]) => {
    const workspace = tempWorkspace([]);
    await diskTree({ "support/notes.md": "how to help", "finance/payroll.csv": "ada,100" }, workspace.root);
    const profiles = memoryAccessProfiles([DESK, DOCS]);
    const composed = services({
        workspace,
        files: fakeFiles({ read: readWorkspaceFile, open: openWorkspaceFile, size: statWorkspaceFileSize }),
        auth: { authorize: async () => proven(OWNER, "owner"), authorizeOwner: async () => {}, connections: createAuthConnections() },
        ownerEmail: async () => OWNER,
        members: memoryMembersStore(roster, profiles),
        services: memoryServicesStore([HELPER]),
        accessProfiles: profiles,
        controlTokens: unstubbed<ControlTokens>("controlTokens", { resolve: async (presented) => KEYS[presented], touch: async () => undefined }),
        async *agent() {
            yield { kind: "delta", text: "Done." };
            yield { kind: "done" };
        },
    });
    const app = createApp(composed);
    const withKey = (key: string) => (path: string, body?: unknown) =>
        app.request(path, {
            headers: { "x-intentic-control": key, "content-type": "application/json" },
            ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
        });
    const starts = async (key: string, conversationId: string) => {
        expect((await withKey(key)("/agent", { conversationId, prompt: "look into it" })).status).toBe(200);
        await waitFor(() => expect(composed.agents.entry(conversationId)?.id).toBe(conversationId), SETTLES);
        await waitFor(() => expect(composed.conversations.running(conversationId)).toBe(false), SETTLES);
        return composed.agents.entry(conversationId)?.identity;
    };
    return { app, composed, starts, bot: withKey("ict_bot"), plain: withKey("ict_plain"), owner: clientFor(app, { bearer: "owner" }) };
};

type Daemon = Awaited<ReturnType<typeof daemon>>;

const FILES = ["/workspace/file?path=", "/workspace/raw?path="];

test("a bot's key reads inside the bot's folders and is refused outside them, however the file is asked for", async () => {
    const { bot } = await daemon();
    for (const file of FILES) {
        expect([file, (await bot(`${file}support/notes.md`)).status]).toEqual([file, 200]);
        const refused = await bot(`${file}finance/payroll.csv`);
        expect([file, refused.status]).toEqual([file, 403]);
        expect(await refused.text()).toContain("support");
    }
});

test("a bot's key gets a playable ticket inside the bot's folders alone, and the ticket opens that file by itself", async () => {
    const { bot, app } = await daemon();
    const minted = await bot("/workspace/media-ticket", { path: "support/notes.md" });
    expect(minted.status).toBe(200);
    // SAFETY: the ticket route's own answer.
    const { ticket } = (await minted.json()) as { readonly ticket: string };
    const opens = async (path: string) => (await app.request(`/workspace/media?path=${path}&ticket=${ticket}`)).status;
    expect([await opens("support/notes.md"), await opens("finance/payroll.csv")]).toEqual([200, 401]);
    expect((await bot("/workspace/media-ticket", { path: "finance/payroll.csv" })).status).toBe(403);
});

test("a key that names no bot acts for the owner, as it always did", async () => {
    const { plain, starts } = await daemon();
    for (const file of FILES) {
        expect([file, (await plain(`${file}finance/payroll.csv`)).status]).toEqual([file, 200]);
    }
    expect(await starts("ict_plain", "conv-plain")).not.toHaveProperty("areas");
});

test("a conversation a bot's key starts is born with the bot's folders, and the key sees that one and no wider one", async () => {
    const { bot, starts } = await daemon();
    await starts("ict_plain", "conv-wide");
    expect(await starts("ict_bot", "conv-desk")).toMatchObject({ areas: ["support/"], services: ["helper"] });
    // SAFETY: the list route's own answer, whose cards all carry an id.
    const listed = (await (await bot("/agents")).json()) as { readonly agents: readonly { readonly id: string }[] };
    expect(listed.agents.map(({ id }) => id)).toEqual(["conv-desk"]);
    expect((await bot("/agents/conv-desk/transcript")).status).toBe(200);
    expect((await bot("/agents/conv-wide/transcript")).status).toBe(403);
    expect((await bot("/agent", { conversationId: "conv-wide", prompt: "go on" })).status).toBe(403);
    const fleet = await (await bot("/fleet")).text();
    expect([fleet.includes("conv-desk"), fleet.includes("conv-wide")]).toEqual([true, false]);
});

test("a bot's key is refused with why once whoever the bot acts for is gone", async () => {
    const { bot, composed } = await daemon();
    expect((await bot("/agents")).status).toBe(200);
    await composed.members.remove(STEWARD);
    const refused = await bot("/agents");
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain(`${STEWARD}, who no longer has access`);
});

test.each([
    [
        "narrowing the shared access a bot holds",
        async ({ owner }: Daemon) => void (await owner.accessProfiles.save({ id: "desk", areas: ["docs/"] })),
    ],
    ["moving a bot to a narrower shared access", async ({ owner }: Daemon) => void (await owner.services.save({ ...HELPER, profile: "docs" }))],
])("%s narrows its key's next request and closes the streams it holds open", async (_way, narrow) => {
    const running = await daemon();
    const { bot } = running;
    const stream = await bot("/events");
    const reader = stream.body!.getReader();
    try {
        const text = new TextDecoder();
        let heard = "";
        // The event after hello comes from the loop, which starts only once the stream is registered.
        while ((heard.match(/^data:/gmu)?.length ?? 0) < 2) {
            const next = await withTimeout(reader.read(), SETTLES.timeout, "the stream did not send an event after hello");
            expect(next.done).toBe(false);
            heard += text.decode(next.value, { stream: true });
        }
        await narrow(running);
        const closed = async (): Promise<true> => ((await reader.read()).done ? true : closed());
        expect(await withTimeout(closed(), SETTLES.timeout, "the stream stayed open")).toBe(true);
    } finally {
        await reader.cancel();
    }
    expect((await bot("/workspace/file?path=support/notes.md")).status).toBe(403);
});

test("a request nothing admitted is nobody's, and reaches nothing", async () => {
    const app = new Hono<AppEnv>().get("/", (c) => c.json(actorOfRequest(c)));
    // SAFETY: the route above answers an actor as JSON.
    const { kind, reach } = (await (await app.request("/")).json()) as Actor;
    expect(kind).toBe("nobody");
    expect(visibleTo(reach, {})).toBe(false);
    expect(fenceOpens(callerFence(reach), "support/notes.md")).toBe(false);
});
