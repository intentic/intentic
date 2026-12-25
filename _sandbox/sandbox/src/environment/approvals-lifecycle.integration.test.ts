// The overlay approval lifecycle end to end, over real files in a throwaway workspace: an agent asks for a tool in the
// chat, the owner answers on that card or on the Environment card, the sandbox is rebuilt, and the card has to end up
// where the image actually is. Each test is one path a person really takes, including the ones that used to strand a
// card ("approved" forever after a rebuild that carried it) or bring a file back nobody asked for (a draft thrown away
// in the Changes panel, rewritten ten minutes later).
//
// "A rebuild" here is what the runner does: build whatever overlay is on disk, stamp its hash on the new container,
// and start a daemon whose boot composes again. Nothing is mocked below the daemon's own modules: the composer, the
// needs service and kind, the drift sweep and the ledger are the real ones.
import { join } from "node:path";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { EnvironmentDrift } from "@intentic/sandbox-contract/schemas/environment";
import type { Need, NeedAsk, NeedTold } from "@intentic/sandbox-contract/schemas/needs";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import { environmentNeed } from "../needs/kinds/environment-need.js";
import type { NeedKinds } from "../needs/need-kinds.js";
import { createNeeds, type Needs } from "../needs/needs.js";
import { memoryNeedsStore } from "../needs/needs-store.testing.js";
import { readWorkspaceFile, writeWorkspaceFile } from "../workspace/files/workspace-files.js";
import { APP_MARKER, appDeclaration, appSteps, declareApp, removeApp } from "./apps/apps.js";
import { createDriftSweep } from "./drift-sweep.js";
import { environmentServices } from "./environment-services.testing.js";
import { approvedBlock, declaredNix, readNixCoverage } from "./nix/nix-coverage.js";
import { approveDraft, approveEnvironment, decideRuntimeInstall, draftsDir, proposalPath, proposeDraft, readEnvironment, rejectDraft, rejectEnvironment, removeFromEnvironment, toolStanding } from "./environment.js";
import { approvedPath, composeEnvironment, customPath } from "./overlay.js";
import { runtimeInstallsDocument } from "./runtime-installs.js";

const FFMPEG = `# ffmpeg, for screen recordings.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \\
    apt-get update && apt-get install -y --no-install-recommends ffmpeg`;
const RUST = `# Rust, for the desktop app.
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --no-modify-path --default-toolchain 1.99.0`;
const BUN = `# Bun, pinned.
RUN curl -fsSL https://example.invalid/bun-1.4.2.zip -o /tmp/bun.zip && echo ok`;

const vpn: Capability = { id: "office", kind: "vpn", config: { provider: "wireguard", config: "[Interface]\nPrivateKey = P\n", autoConnect: "on" } };

interface World {
    readonly services: Services;
    // What the sandbox's owner has connected, and the overlay the runner stamped, both changed as a test goes.
    readonly capabilities: Capability[];
    readonly needs: Needs;
    readonly told: { conversationId: string; prompt: string }[];
}

const world = (): World => {
    const capabilities: Capability[] = [];
    const services: Services = {
        ...environmentServices(),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => capabilities }),
    };
    // Wired exactly as needs-slice.ts wires it.
    const kind = environmentNeed({
        propose: (tool, steps) => proposeDraft(services, tool, steps),
        approve: (tool) => approveDraft(services, tool),
        reject: (tool) => rejectDraft(services, tool),
        standing: (subject) => toolStanding(services, subject),
        composedHash: async () => (await composeEnvironment(services))?.hash,
        declareApp: (manager, name, conversationId) => declareApp(services, manager, name, conversationId),
        appDeclaration: (name) => appDeclaration(services, name),
        removeApp: (name) => removeApp(services, name),
        approvedBlock: (name) => approvedBlock(services, name),
        coverage: () => readNixCoverage(services),
        declaredNix: () => declaredNix(services),
        retire: async (block) => {
            await removeFromEnvironment(services, block);
        },
    });
    const told: World["told"] = [];
    let next = 0;
    const needs = createNeeds({
        store: memoryNeedsStore(),
        kinds: { environment: kind } as unknown as NeedKinds,
        logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
        raisingConversation: (named) => named ?? "conv-1",
        standingOf: () => undefined,
        isLive: () => false,
        draw: () => undefined,
        show: () => undefined,
        notify: () => undefined,
        settled: () => undefined,
        steer: async (conversationId, prompt) => {
            told.push({ conversationId, prompt });
            return true;
        },
        wake: async (conversationId, prompt): Promise<NeedTold> => {
            told.push({ conversationId, prompt });
            return "queued";
        },
        continueWhenMet: async () => true,
        provideSecret: async () => ({ result: "", use: [] }),
        onTurnEnded: () => () => undefined,
        pollMs: 60_000,
        newId: () => `need-${(next += 1)}`,
    });
    return { services, capabilities, needs, told };
};

// An agent's `environment propose <tool>`: the draft on the main tree and a card in its chat.
const ask = async (w: World, tool: string, steps: string, conversationId = "conv-1"): Promise<Need> => {
    const raised = await w.needs.ask({ raise: { ask: { kind: "environment", tool, steps }, wait: 0 }, conversationId, signal: new AbortController().signal });
    const need = "need" in raised ? raised.need : undefined;
    if (need === undefined) {
        throw new Error(`the ask for ${tool} raised nothing: ${JSON.stringify(raised)}`);
    }
    return need;
};

// The daemon's own look at what the container was installed at runtime, corroborating `apt`; never under a live turn here.
const sweep = async (w: World, apt: string): Promise<void> => {
    const drift: EnvironmentDrift = { bornAt: 0, at: 0, apt: [apt], paths: [] };
    const { workspace, runtimeInstalls, logger } = w.services;
    await createDriftSweep({ workspace, runtimeInstalls, logger, conversations: { liveSessionIds: () => [] }, probe: async () => drift }).refresh();
};

const draftPath = (w: World, tool: string): string => join(draftsDir(w.services), `${tool}.Dockerfile`);
const approveAll = async (w: World): Promise<void> => {
    expect(await approveEnvironment(w.services, (await readEnvironment(w.services)).proposal?.hash ?? "")).toBeUndefined();
};

const approveCard = (w: World, need: Need): Promise<Need> => w.needs.answer(need.id, { kind: "approve" }, { email: "owner@acme.dev" });

// What the runner does: builds the overlay on disk (or the one handed in), stamps its hash, and the new daemon's boot
// composes again.
const rebuild = async (w: World, built?: string): Promise<void> => {
    const overlay = built ?? (await w.services.files.read(approvedPath(w.services)));
    if (overlay === undefined) {
        throw new Error("nothing to build");
    }
    (w.services.config.sandbox as { environmentHash: string }).environmentHash = sha256Hex(overlay);
    await w.services.files.write(approvedPath(w.services), overlay);
    await composeEnvironment(w.services);
};

// The needs service's own periodic check, run now and waited on: every card's status as it then stands. Awaited rather
// than polled for a quiet moment: a pass the asks started is still reading on a busy runner, and two looks agreeing
// while it reads is not the check having run.
const statuses = async (w: World, ids: readonly string[]): Promise<string[]> => {
    await w.needs.recheck();
    return Promise.all(ids.map(async (id) => (await w.needs.get(id))?.status ?? "missing"));
};

describe("a tool asked for in the chat ends where the image is", () => {
    // The failure the owner hit: three cards approved, one rebuild, and only the last one ever met, because each was
    // compared with the overlay composed by its own approval while the rebuild built the final one.
    test("three tools approved one after another and then one rebuild: every card is met", async () => {
        const w = world();
        const cards = [await ask(w, "ffmpeg", FFMPEG), await ask(w, "rust-tauri", RUST), await ask(w, "bun", BUN)];
        for (const card of cards) {
            expect((await approveCard(w, card)).status).toBe("working");
        }
        expect(await statuses(w, cards.map((card) => card.id))).toEqual(["working", "working", "working"]);
        await rebuild(w);
        expect(await statuses(w, cards.map((card) => card.id))).toEqual(["met", "met", "met"]);
        expect(w.told.map((entry) => entry.prompt).filter((prompt) => prompt.includes("is in the sandbox image now"))).toHaveLength(3);
    });

    test("a rebuild from an overlay composed before the approval does not meet it; the next one does", async () => {
        const w = world();
        const early = await ask(w, "ffmpeg", FFMPEG);
        await approveCard(w, early);
        const beforeBun = await w.services.files.read(approvedPath(w.services));
        const late = await ask(w, "bun", BUN);
        await approveCard(w, late);
        await rebuild(w, beforeBun);
        expect(await statuses(w, [early.id, late.id])).toEqual(["met", "working"]);
        await rebuild(w);
        expect(await statuses(w, [early.id, late.id])).toEqual(["met", "met"]);
    });

    // Every capability change and every daemon update composes again; the rebuild builds whatever is newest.
    test("a capability and a revision of the tool changing the overlay before the rebuild still meet the card", async () => {
        const w = world();
        const card = await ask(w, "ffmpeg", FFMPEG);
        await approveCard(w, card);
        w.capabilities.push(vpn);
        expect(await proposeDraft(w.services, "ffmpeg", `${FFMPEG} libavcodec-extra`)).toEqual({ file: "ffmpeg.Dockerfile" });
        expect(await approveDraft(w.services, "ffmpeg")).toHaveProperty("hash");
        await rebuild(w);
        expect(await statuses(w, [card.id])).toEqual(["met"]);
    });

    // A container built by a daemon that kept no record of what it composed (every sandbox, the first time this ships):
    // the overlay it was built from is still on disk at the first boot, and is read there.
    test("a container built from an overlay nobody recorded is read at its first boot, and meets its cards", async () => {
        const w = world();
        const cards = [await ask(w, "ffmpeg", FFMPEG), await ask(w, "bun", BUN)];
        for (const card of cards) {
            await approveCard(w, card);
        }
        const path = join(w.services.workspace.root, runtimeInstallsDocument.path);
        const { compositions: _dropped, ...ledger } = JSON.parse((await readWorkspaceFile(path)) ?? "{}") as Record<string, unknown>;
        await writeWorkspaceFile(path, JSON.stringify(ledger));
        await rebuild(w);
        expect(await statuses(w, cards.map((card) => card.id))).toEqual(["met", "met"]);
    });
});

describe("a card answered somewhere else follows the answer", () => {
    test("Approve all on the Environment card: the chat's Approve catches up instead of refusing, and the rebuild meets it", async () => {
        const w = world();
        const cards = [await ask(w, "ffmpeg", FFMPEG), await ask(w, "bun", BUN)];
        await approveAll(w);
        // Nothing is left in the owner's Changes as a copy of what was just approved.
        expect(await readWorkspaceFile(proposalPath(w.services))).toBeUndefined();
        expect(await readWorkspaceFile(draftPath(w, "ffmpeg"))).toBeUndefined();
        expect(await statuses(w, cards.map((card) => card.id))).toEqual(["open", "open"]);
        // Pressed afterwards: there is no draft left to approve, and that is not an error.
        expect((await approveCard(w, cards[0]!)).status).toBe("working");
        await rebuild(w);
        expect(await statuses(w, cards.map((card) => card.id))).toEqual(["met", "met"]);
    });

    const noes: readonly (readonly [string, (w: World, card: Need) => Promise<unknown>])[] = [
        ["rejected on its own", (w) => rejectDraft(w.services, "ffmpeg")],
        ["taken out while pending", (w) => removeFromEnvironment(w.services, "ffmpeg")],
        ["thrown away by hand (the Changes panel's discard)", (w) => w.services.files.remove(draftPath(w, "ffmpeg"))],
        ["approved, then taken out before the rebuild", async (w, card) => {
            await approveCard(w, card);
            await removeFromEnvironment(w.services, "ffmpeg");
        }],
    ];
    test.each(noes)("a tool %s: its chat card is declined and says so, the other stays", async (_how, answer) => {
        const w = world();
        const [ffmpeg, bun] = [await ask(w, "ffmpeg", FFMPEG), await ask(w, "bun", BUN)];
        await answer(w, ffmpeg);
        expect(await statuses(w, [ffmpeg.id, bun.id])).toEqual(["declined", "open"]);
        expect(w.told.some((entry) => entry.prompt.includes("ffmpeg was turned down or taken out"))).toBe(true);
    });

    test("Reject all on the Environment card declines every card it answered", async () => {
        const w = world();
        const cards = [await ask(w, "ffmpeg", FFMPEG), await ask(w, "bun", BUN)];
        await rejectEnvironment(w.services);
        expect(await statuses(w, cards.map((card) => card.id))).toEqual(["declined", "declined"]);
    });

    test("a tool already built when its card is first answered is met at once", async () => {
        const w = world();
        const card = await ask(w, "ffmpeg", FFMPEG);
        await approveAll(w);
        await rebuild(w);
        // Raced with the check: whichever reaches the card first, it ends met.
        const answered = await approveCard(w, card).catch(async () => (await w.needs.get(card.id))!);
        expect(answered.status).toBe("met");
    });
});

describe("approving leaves nothing behind in the owner's Changes", () => {
    test("every card approved one at a time: no drafts and no proposal file", async () => {
        const w = world();
        for (const card of [await ask(w, "ffmpeg", FFMPEG), await ask(w, "bun", BUN)]) {
            await approveCard(w, card);
        }
        expect(await readWorkspaceFile(proposalPath(w.services))).toBeUndefined();
        expect(await readWorkspaceFile(draftPath(w, "ffmpeg"))).toBeUndefined();
        expect((await readEnvironment(w.services)).proposal).toBeUndefined();
    });

    // What an approval made before this fix left on disk, or a land brought back: read once, and gone.
    test("a leftover proposal identical to the approved section is cleared the next time the card is read", async () => {
        const w = world();
        await w.services.files.write(customPath(w.services), `# ---- ffmpeg ----\n${FFMPEG}\n`);
        await w.services.files.write(proposalPath(w.services), `# ---- ffmpeg ----\n${FFMPEG}\n`);
        expect((await readEnvironment(w.services)).proposal).toBeUndefined();
        expect(await readWorkspaceFile(proposalPath(w.services))).toBeUndefined();
    });
});

// The daemon's own drafts: a recurring runtime install (the sweep corroborates apt installs against the drift
// snapshot), and a cache-rule revision of an approved block.
describe("a draft the daemon wrote and the owner threw away stays thrown away", () => {
    // Two sessions installing it at runtime is what earns an auto-draft.
    const recurring = async (w: World): Promise<void> => {
        for (const session of ["s1", "s2"]) {
            await w.services.runtimeInstalls.record([{ kind: "apt", tool: "p7zip-full" }], "apt-get install -y p7zip-full", session, 1_000);
        }
    };
    const draftOnDisk = (w: World): Promise<string | undefined> => readWorkspaceFile(draftPath(w, "p7zip-full"));

    test("an auto-draft discarded with its proposal is read as a no: declined, and neither file comes back", async () => {
        const w = world();
        await recurring(w);
        await sweep(w, "p7zip-full");
        expect(await draftOnDisk(w)).toContain("p7zip-full");
        expect((await readEnvironment(w.services)).proposal?.content).toContain("p7zip-full");
        // The Changes panel's discard: both files gone, nothing on any card.
        await w.services.files.remove(draftPath(w, "p7zip-full"));
        await w.services.files.remove(proposalPath(w.services));
        await sweep(w, "p7zip-full");
        await sweep(w, "p7zip-full");
        expect(await draftOnDisk(w)).toBeUndefined();
        expect((await readEnvironment(w.services)).proposal).toBeUndefined();
        const ledger = await w.services.runtimeInstalls.read();
        expect(ledger.installs.find((entry) => entry.tool === "p7zip-full")?.declinedAt).toEqual(expect.any(Number));
        expect(ledger.offered ?? []).toEqual([]);
    });

    test("discarding only the draft takes its block out of the proposal still standing", async () => {
        const w = world();
        await recurring(w);
        await proposeDraft(w.services, "bun", BUN);
        await sweep(w, "p7zip-full");
        await readEnvironment(w.services);
        await w.services.files.remove(draftPath(w, "p7zip-full"));
        await sweep(w, "p7zip-full");
        const { proposal } = await readEnvironment(w.services);
        expect(proposal?.content).toContain("# ---- bun ----");
        expect(proposal?.content).not.toContain("p7zip-full");
    });

    // Rejecting it one at a time used to only settle it: the sweep wrote it again, the next read deleted it as
    // answered, and the file flickered in the owner's Changes every ten minutes.
    test("an auto-draft rejected from its own Reject is not drafted again", async () => {
        const w = world();
        await recurring(w);
        await sweep(w, "p7zip-full");
        await rejectDraft(w.services, "p7zip-full");
        await sweep(w, "p7zip-full");
        expect(await draftOnDisk(w)).toBeUndefined();
        expect((await w.services.runtimeInstalls.read()).installs[0]?.declinedAt).toEqual(expect.any(Number));
    });

    test("an approved auto-draft is forgotten as an offer, never declined", async () => {
        const w = world();
        await recurring(w);
        await sweep(w, "p7zip-full");
        await approveDraft(w.services, "p7zip-full");
        await sweep(w, "p7zip-full");
        const ledger = await w.services.runtimeInstalls.read();
        expect(ledger.offered ?? []).toEqual([]);
        expect(ledger.installs[0]?.declinedAt).toBeUndefined();
        expect(await readWorkspaceFile(customPath(w.services))).toContain("# ---- p7zip-full ----");
    });

    test("an offered draft somebody rewrote is theirs: kept as written, forgotten as an offer, not declined", async () => {
        const w = world();
        await recurring(w);
        await sweep(w, "p7zip-full");
        await w.services.files.write(draftPath(w, "p7zip-full"), "RUN apt-get install -y p7zip-full p7zip-rar\n");
        await sweep(w, "p7zip-full");
        expect(await draftOnDisk(w)).toBe("RUN apt-get install -y p7zip-full p7zip-rar\n");
        const ledger = await w.services.runtimeInstalls.read();
        expect(ledger.offered ?? []).toEqual([]);
        expect(ledger.installs[0]?.declinedAt).toBeUndefined();
    });

    test("dismissed then restored on the card: the sweep may draft it again, and it is not deleted as answered", async () => {
        const w = world();
        await recurring(w);
        await sweep(w, "p7zip-full");
        await decideRuntimeInstall(w.services, { tool: "p7zip-full", decision: "dismiss" });
        await sweep(w, "p7zip-full");
        expect(await draftOnDisk(w)).toBeUndefined();
        await decideRuntimeInstall(w.services, { tool: "p7zip-full", decision: "restore" });
        await sweep(w, "p7zip-full");
        expect((await readEnvironment(w.services)).proposal?.content).toContain("p7zip-full");
        expect(await draftOnDisk(w)).toContain("p7zip-full");
    });

    test("a draft adopted on the owner's say-so and then thrown away is read as a no too", async () => {
        const w = world();
        await w.services.runtimeInstalls.record([{ kind: "apt", tool: "p7zip-full" }], "apt-get install -y p7zip-full", "s1", 1_000);
        expect(await decideRuntimeInstall(w.services, { tool: "p7zip-full", decision: "adopt" })).toBeUndefined();
        await w.services.files.remove(draftPath(w, "p7zip-full"));
        await sweep(w, "p7zip-full");
        expect((await w.services.runtimeInstalls.read()).installs[0]?.declinedAt).toEqual(expect.any(Number));
    });

    // Blocks approved before the apt cache rule (apt-cache-rule.ts) download everything again on every rebuild. The daemon
    // drafts the corrected copy of each, and of no other block, as an ordinary draft the owner answers once.
    test("a cache-rule revision is drafted for the block that breaks it, once: not over a waiting draft, nor after a no or a yes", async () => {
        const legacy = "# ---- ffmpeg ----\n# ffmpeg, for recordings.\nRUN apt-get update \\\n    && apt-get install -y ffmpeg \\\n    && rm -rf /var/lib/apt/lists/*\n";
        const revisable = async (): Promise<World> => {
            const w = world();
            await w.services.files.write(customPath(w.services), `${legacy}\n# ---- gimp ----\n${appSteps("apt", "gimp")}\n# ---- bun ----\n${BUN}\n`);
            return w;
        };
        const thrown = await revisable();
        await sweep(thrown, "none");
        const revision = await readWorkspaceFile(draftPath(thrown, "ffmpeg"));
        expect(revision).toStartWith("# ffmpeg, for recordings.\n");
        expect(revision).toContain("--mount=type=cache,target=/var/lib/apt/lists");
        expect(revision).not.toContain("rm -rf");
        expect(await readWorkspaceFile(draftPath(thrown, "gimp"))).toBeUndefined();
        await thrown.services.files.remove(draftPath(thrown, "ffmpeg"));
        await sweep(thrown, "none");
        await sweep(thrown, "none");
        expect(await readWorkspaceFile(draftPath(thrown, "ffmpeg"))).toBeUndefined();

        const taken = await revisable();
        await sweep(taken, "none");
        expect(await approveDraft(taken.services, "ffmpeg")).toHaveProperty("hash");
        await sweep(taken, "none");
        expect(await readWorkspaceFile(draftPath(taken, "ffmpeg"))).toBeUndefined();
        expect(await readWorkspaceFile(customPath(taken.services))).not.toContain("rm -rf /var/lib/apt/lists");

        const waiting = await revisable();
        await waiting.services.files.write(draftPath(waiting, "ffmpeg"), "RUN echo an agent's own revision\n");
        await sweep(waiting, "none");
        expect(await readWorkspaceFile(draftPath(waiting, "ffmpeg"))).toBe("RUN echo an agent's own revision\n");
    });
});

// `environment install gimp` once the CLI has installed it live: the daemon writes the steps, files them through the
// same card, and the ledger marks it asked for by name, so the sweep's recurrence drafting leaves it alone. `environment
// remove gimp` takes approved steps out on a card of its own, and withdraws a proposal nobody approved on the spot.
describe("an app installed by name is declared like any tool, and comes back out the same way", () => {
    const app = async (w: World, remove = false): Promise<Awaited<ReturnType<Needs["ask"]>>> => {
        const asked: NeedAsk = remove ? { kind: "environment", tool: "gimp", app: "apt", remove: true } : { kind: "environment", tool: "gimp", app: "apt" };
        return w.needs.ask({ raise: { ask: asked, wait: 0 }, conversationId: "conv-1", signal: new AbortController().signal });
    };
    test("installed, approved and rebuilt: met, with no second draft from the sweep; removed: out of the overlay", async () => {
        const w = world();
        const raised = await app(w);
        const card = "need" in raised ? raised.need : undefined;
        expect(card?.title).toBe("Add gimp to the sandbox image");
        expect(await readWorkspaceFile(draftPath(w, "gimp"))).toBe(appSteps("apt", "gimp"));
        expect((await w.services.runtimeInstalls.read()).installs).toEqual([
            expect.objectContaining({ tool: "gimp", kind: "apt", sessions: ["conv-1"], explicitAt: expect.any(Number) }),
        ]);
        // A second session installing it too would earn an auto-draft for any other tool; this one already has its own.
        await w.services.runtimeInstalls.record([{ kind: "apt", tool: "gimp" }], "apt-get install -y gimp", "conv-2", 2_000);
        await sweep(w, "gimp");
        expect(await readWorkspaceFile(draftPath(w, "gimp"))).toBe(appSteps("apt", "gimp"));
        expect((await readEnvironment(w.services)).recurring).toBeUndefined();

        await approveCard(w, card!);
        await rebuild(w);
        expect(await statuses(w, [card!.id])).toEqual(["met"]);
        expect(await readWorkspaceFile(customPath(w.services))).toContain(`${APP_MARKER} apt gimp`);

        const removal = await app(w, true);
        const removeCard = "need" in removal ? removal.need : undefined;
        expect(removeCard?.title).toBe("Take gimp out of the sandbox image");
        expect(removeCard?.subject).toMatchObject({ kind: "environment", tool: "gimp", app: "apt", remove: true });
        expect((await approveCard(w, removeCard!)).status).toBe("met");
        expect(await readWorkspaceFile(customPath(w.services))).not.toContain("gimp");
        expect((await w.services.runtimeInstalls.read()).installs[0]?.explicitAt).toBeUndefined();
        // Asked again, there is nothing left to take out.
        expect(await app(w, true)).toMatchObject({ state: "met" });
    });

    test("a proposal nobody approved is withdrawn on the spot, and its copy coming back with a land asks nothing", async () => {
        const w = world();
        await app(w);
        expect(await app(w, true)).toMatchObject({ state: "met", message: expect.stringContaining("proposal is withdrawn") });
        expect(await readWorkspaceFile(draftPath(w, "gimp"))).toBeUndefined();
        expect((await readEnvironment(w.services)).proposal).toBeUndefined();
        await writeWorkspaceFile(draftPath(w, "gimp"), appSteps("apt", "gimp"));
        expect((await readEnvironment(w.services)).proposal).toBeUndefined();
    });
});
