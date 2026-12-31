import { mkdtempSync, realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import type { BackgroundJob, BackgroundJobSeed } from "../../tools/jobs/background-jobs.js";
import type { DaemonJobEnd, DaemonJobSpec, RunningDaemonJob } from "../../tools/jobs/daemon/daemon-jobs.js";
import { stateRelPath } from "../../../state-paths.js";
import { createJobLanes } from "../../tools/jobs/daemon/job-lanes.js";
import { fileRefusalOf } from "../../../roles/role-scope.js";
import { createImagesServer, type ImagesToolDeps } from "./images-tools.js";
import type { PictureAsk, PictureEnd } from "./picture-job.js";

// `make_image` as a model meets it: called by name through the SDK server's own registry, answered in text. With a
// conversation it files a job and answers at once; the job's run waits its turn in the lane and draws; without one it
// draws in the call. References are checked before anything is filed.

type DoorTransport = Parameters<ReturnType<typeof createImagesServer>["instance"]["connect"]>[0];
type JsonRpc = Parameters<DoorTransport["send"]>[0];

const CallReplySchema = z.object({
    id: z.literal(1),
    result: z.object({ content: z.array(z.object({ text: z.string() })), isError: z.boolean().optional() }),
});

// The tool called as the CLI calls it: `tools/call` over the server's own connect(), as sdk-server.testing.ts lists them.
const call = async (deps: ImagesToolDeps, args: Record<string, unknown>): Promise<{ readonly text: string; readonly error: boolean }> => {
    const server = createImagesServer(deps);
    const { promise, resolve } = Promise.withResolvers<z.infer<typeof CallReplySchema>>();
    const transport: DoorTransport = {
        start: async () => undefined,
        close: async () => undefined,
        send: async (message: JsonRpc) => {
            const reply = CallReplySchema.safeParse(message);
            if (reply.success) {
                resolve(reply.data);
            }
        },
    };
    await server.instance.connect(transport);
    transport.onmessage?.({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "make_image", arguments: args } });
    const { result } = await promise;
    await server.instance.close();
    return { text: result.content.map((part) => part.text).join("\n"), error: result.isError === true };
};

// Where the drawing model files a picture, workspace-relative.
const FILED = `${stateRelPath(".intentic/records/artifacts/", "imagegen")}/ig_1.png`;

// A workspace root, and a conversation's own tree beside it (a worktree), each holding a picture.
const workspace = async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "images-root-")));
    const tree = realpathSync(mkdtempSync(join(tmpdir(), "images-tree-")));
    const put = async (base: string, rel: string) => {
        await mkdir(dirname(join(base, rel)), { recursive: true });
        await writeFile(join(base, rel), "png");
    };
    await put(tree, "art/hero.png");
    await put(tree, "notes.txt");
    await put(root, FILED);
    return { root, tree, view: { agentRoot: "/workspace", tree, root } };
};

const MADE: PictureEnd = { ok: true, output: `Made 1 picture on codex/gpt-5.5 in 27 s:\n- ${FILED} (1024×1024, 1.2 MB)` };

const setup = async (over: Partial<ImagesToolDeps> = {}) => {
    const space = await workspace();
    const filed: DaemonJobSpec[] = [];
    const asked: PictureAsk[] = [];
    const deps: ImagesToolDeps = {
        conversationId: "conv-1",
        seed: (conversationId) => unstubbed<BackgroundJobSeed>("seed", { conversationId }),
        startJob: async (seed, spec) => {
            filed.push(spec);
            return unstubbed<BackgroundJob>("job", { id: `job-${String(filed.length)}`, conversationId: seed.conversationId });
        },
        draw: async (ask) => {
            asked.push(ask);
            return MADE;
        },
        view: space.view,
        signal: new AbortController().signal,
        lanes: createJobLanes(3),
        ...over,
    };
    return { ...space, deps, filed, asked };
};

// A job's run as the daemon runs it, its lines collected.
const runJob = async (
    spec: DaemonJobSpec | undefined,
    signal = new AbortController().signal,
): Promise<{ readonly end: DaemonJobEnd; readonly said: readonly string[] }> => {
    if (spec === undefined) {
        throw new Error("no job was filed");
    }
    const said: string[] = [];
    const running = unstubbed<RunningDaemonJob>("running", { say: (line) => said.push(line) });
    return { end: await spec.run(signal, running), said };
};

test("with a conversation, the call files a job and answers at once with its id; the job waits its turn and draws", async () => {
    const { deps, filed, asked, tree, root } = await setup();
    const answer = await call(deps, { prompt: "a red fox", references: ["art/hero.png", "/workspace/art/hero.png", FILED], name: "fox" });
    expect(answer).toEqual({ text: expect.stringContaining('job "job-1"'), error: false });
    expect(filed).toHaveLength(1);
    // Nothing is drawn until the job runs.
    expect(asked).toEqual([]);
    const { end, said } = await runJob(filed[0]);
    expect(end).toEqual(MADE);
    expect(said).toHaveLength(1);
    // A reference under .intentic/ is read at the workspace root, whatever tree the turn works in.
    const references = [join(tree, "art/hero.png"), join(tree, "art/hero.png"), join(root, FILED)];
    expect(asked).toEqual([{ prompt: "a red fox", references, name: "fox", conversationId: "conv-1" }]);
});

test("without a conversation to file a job in, the picture is drawn in the call and its end is the answer", async () => {
    const { deps, filed } = await setup({ conversationId: undefined });
    expect(await call(deps, { prompt: "a fox" })).toEqual({ text: MADE.output, error: false });
    expect(filed).toEqual([]);
    const refused = await setup({
        conversationId: undefined,
        draw: async () => ({ ok: false, output: "No picture was made.\n- codex/gpt-5.5 (after 3 s): quota" }),
    });
    expect(await call(refused.deps, { prompt: "a fox" })).toEqual({ text: "No picture was made.\n- codex/gpt-5.5 (after 3 s): quota", error: true });
});

test("a job that could not be filed draws in the call instead", async () => {
    const { deps, asked } = await setup({ startJob: async () => undefined });
    expect(await call(deps, { prompt: "a fox" })).toEqual({ text: MADE.output, error: false });
    expect(asked).toHaveLength(1);
});

test("a reference that is not an image inside the workspace is refused before anything is filed", async () => {
    const { deps, filed } = await setup();
    const refusals = await Promise.all(
        ["notes.txt", "art/missing.png", "../outside.png", "/etc/passwd.png"].map(
            async (reference) => await call(deps, { prompt: "a fox", references: [reference] }),
        ),
    );
    expect(refusals.map(({ text, error }) => [error, / (is not an image|does not exist|is not a file inside the workspace):/u.exec(text)?.[1]])).toEqual([
        [true, "is not an image"],
        [true, "does not exist"],
        [true, "does not exist"],
        [true, "is not a file inside the workspace"],
    ]);
    expect(filed).toEqual([]);
});

// 2026-12-29: the drawing model was handed any image of the workspace, whatever folders the turn's role works in.
test("a role kept to its folders draws after a picture in them, or one the chat holds, and after no other", async () => {
    const { deps, asked, tree, root, view } = await setup();
    const scope = { cwd: view.agentRoot, checkout: { root: view.agentRoot, worktree: tree, mirrors: [] }, fence: ["support"], sandbox: true };
    const held = { ...deps, conversationId: undefined, view: { ...view, refusal: fileRefusalOf(scope, "Read") } };
    await mkdir(join(tree, "support"));
    await writeFile(join(tree, "support/logo.png"), "png");
    for (const reference of ["art/hero.png", "/workspace/art/hero.png", "support/../art/hero.png"]) {
        expect(await call(held, { prompt: "a fox", references: [reference] })).toEqual({
            text: expect.stringContaining("This role works inside support"),
            error: true,
        });
    }
    expect(await call(held, { prompt: "a fox", references: ["support/logo.png", FILED] })).toMatchObject({ error: false });
    expect(asked.map((ask) => ask.references)).toEqual([[join(tree, "support/logo.png"), join(root, FILED)]]);
});

test("a job stopped while it waits for its turn ends without drawing", async () => {
    const lanes = createJobLanes(3);
    const release = await lanes.enter("images", undefined, new AbortController().signal);
    const { deps, filed, asked } = await setup({ lanes });
    await call(deps, { prompt: "a fox" });
    const stop = new AbortController();
    const running = runJob(filed[0], stop.signal);
    stop.abort();
    expect((await running).end).toEqual({ ok: false, output: "Ended before its turn came: nothing was drawn." });
    expect(asked).toEqual([]);
    release?.(true);
});
