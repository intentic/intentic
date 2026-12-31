import { realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, join, resolve } from "node:path";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { insideRel } from "@intentic/base/contained";
import { errorMessage } from "@intentic/base/errors";
import { oneLine } from "@intentic/base/one-line";
import { STATE_DIR } from "@intentic/constants";
import { toolAnnotations } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { sdk } from "../../../engines/claude-sdk.js";
import type { BackgroundJob, BackgroundJobSeed } from "../../tools/jobs/background-jobs.js";
import type { DaemonJobSpec } from "../../tools/jobs/daemon/daemon-jobs.js";
import { createJobLanes, type JobLanes } from "../../tools/jobs/daemon/job-lanes.js";
import type { FileRefusal } from "../../../roles/role-scope.js";
import { IMAGEGEN, isChatMedia } from "../../../browser/cast/media-shelf.js";
import type { PictureAsk, PictureEnd } from "./picture-job.js";

/* THE `images` SERVER (2026-12-14): `make_image`, a picture drawn by a model of this sandbox that can (picture-job.ts),
   for any agent turn whatever its own model, without a subagent and without the owner's browser. It does not hold the
   turn: a picture takes 20 to 120 s, so the call files a background job in the calling conversation and answers within
   a second with its id, as `chatgpt_image` came to (2026-11-17, the shinobi-society audit, where four browser images
   averaged 345 s each). `wait` collects the end, a turn ended on it is woken by it, `stop` ends it. A few run at once per
   sandbox and the rest queue in one lane (job-lanes.ts). A call with no conversation to file a job in, or whose job
   could not be filed, draws in the call. Mounted only while something can draw, and never on a turn whose own loop
   draws (harness-servers.ts imagesServerFor). */

const IMAGES_SERVER = "images";
const MAKE_IMAGE = "make_image";

// How many pictures this sandbox draws at once, the rest queued: each is a request on the account that draws it, and
// a set started back to back should not all land on one account's allowance at the same second.
const IMAGES_AT_ONCE = 3;
const LANE = "images";

// One lane for the whole daemon, as the work it orders: in memory, like the jobs themselves.
const SANDBOX_LANES = createJobLanes(IMAGES_AT_ONCE);

// Image files a model takes as a reference.
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const MAX_REFERENCES = 8;

// Where the turn's paths are read: the workspace root as the agent names it, its own tree as the daemon reaches it
// (a worktree for an isolated conversation), and the workspace root, where the state dir lives for every checkout.
export interface ReferenceView {
    readonly agentRoot: string;
    readonly tree: string;
    readonly root: string;
    // Why the turn's role may not read a file; absent where it may read them all.
    readonly refusal?: FileRefusal | undefined;
}

type References = { readonly paths: readonly string[] } | { readonly refusal: string };

// One reference as the daemon reaches it, or why it cannot be one.
const referencePath = async (view: ReferenceView, asked: string): Promise<{ readonly path: string } | { readonly refusal: string }> => {
    const named = asked.trim();
    const rel = isAbsolute(named) ? insideRel(view.agentRoot, named) : named;
    const refuse = (why: string) => ({ refusal: `Reference "${named}" ${why}: give a workspace path of an image (png, jpg, webp or gif).` });
    if (rel === undefined || rel === "") {
        return refuse("is not a file inside the workspace");
    }
    if (!IMAGE_EXTS.has(extname(rel).toLowerCase())) {
        return refuse("is not an image");
    }
    const base = rel.startsWith(`${STATE_DIR}/`) ? view.root : view.tree;
    const target = resolve(base, rel);
    const withheld = await view.refusal?.(join(view.agentRoot, rel));
    if (withheld !== undefined && !(await isChatMedia(view.root, target))) {
        return { refusal: withheld };
    }
    try {
        const [real, realBase] = await Promise.all([realpath(target), realpath(base)]);
        if (insideRel(realBase, real) === undefined || !(await stat(real)).isFile()) {
            return refuse("is not a file inside the workspace");
        }
        return { path: real };
    } catch {
        return refuse("does not exist");
    }
};

/** The references as absolute paths the drawing model is handed, every one an image inside the workspace; or the first refusal. */
const referencePaths = async (view: ReferenceView, asked: readonly string[]): Promise<References> => {
    if (asked.length > MAX_REFERENCES) {
        return { refusal: `At most ${String(MAX_REFERENCES)} references; ${String(asked.length)} were given.` };
    }
    const paths: string[] = [];
    for (const one of asked) {
        const found = await referencePath(view, one);
        if ("refusal" in found) {
            return found;
        }
        paths.push(found.path);
    }
    return { paths };
};

// What a call queued behind others is told of them.
const behind = (ahead: number): string =>
    ahead === 0 ? "" : ahead === 1 ? ", once the picture ahead of it is done" : `, once the ${String(ahead)} pictures ahead of it are done`;
const clock = (): string => `${new Date().toISOString().slice(11, 19)} UTC`;

// The job's output until it ends, and what to do if a restart took it.
const startedWords = (prompt: string): string =>
    [
        `Picture: "${oneLine(prompt, 200)}"`,
        `Waiting for its turn (${String(IMAGES_AT_ONCE)} at once in this sandbox), then drawn by a model of this sandbox that can.`,
        `If this job ends "lost" (the sandbox restarted meanwhile), the picture may already be in ${IMAGEGEN}/.`,
    ].join("\n");

/** The call's answer once its job is filed: the id and how its completion is delivered. */
const startedAnswer = (id: string, ahead: number): string =>
    [
        `Started: job "${id}". A model of this sandbox is drawing this picture${behind(ahead)}, and nothing here waits on it.`,
        `The \`wait\` tool on the \`subagents\` server (mcp__subagents__wait in most tool lists), with target "${id}", answers once the picture is saved, with its path, or with why none was made. With several jobs in \`targets\`, it answers once every one has ended, or early for one that failed.`,
        "The job’s end wakes this conversation if the turn has ended.",
        `Each ${MAKE_IMAGE} call starts a separate picture, even with the same prompt.`,
    ].join("\n");

const DESCRIPTION =
    "Make one picture with a model of this sandbox that can draw, saved as an image file in the workspace. " +
    "Answers at once with a background job id. `wait` on the subagents server returns the saved file path or a failure; the job’s end wakes this conversation if the turn has ended. Every call starts one picture. `references`: workspace " +
    "paths of images to edit or to follow (a sketch, a style, a character to keep).";

export interface ImagesToolDeps {
    // The conversation the call came from; undefined draws in the call, with nobody to wake.
    readonly conversationId: string | undefined;
    readonly seed: (conversationId: string) => BackgroundJobSeed | undefined;
    readonly startJob: (seed: BackgroundJobSeed, spec: DaemonJobSpec) => Promise<BackgroundJob | undefined>;
    readonly draw: (ask: PictureAsk, signal: AbortSignal, say?: (line: string) => void) => Promise<PictureEnd>;
    readonly view: ReferenceView;
    // The turn's own cancel, for a picture drawn in the call.
    readonly signal: AbortSignal;
    // The sandbox's one lane; a suite hands its own.
    readonly lanes?: JobLanes;
}

const answer = (text: string) => ({ content: [{ type: "text" as const, text }] });
const refusal = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

// The job's work: its turn in the lane, then the picture, the lane told whether it went well.
const jobRun =
    (deps: ImagesToolDeps, lanes: JobLanes, ask: PictureAsk): DaemonJobSpec["run"] =>
    async (signal, job) => {
        const release = await lanes.enter(LANE, undefined, signal);
        if (release === undefined) {
            return { ok: false, output: "Ended before its turn came: nothing was drawn." };
        }
        job.say(`Its turn came at ${clock()}.`);
        let ok = false;
        try {
            const end = await deps.draw(ask, signal, job.say);
            ok = end.ok;
            return end;
        } finally {
            release(ok);
        }
    };

// Drawn in the call, its end the call's answer.
const inTheCall = async (deps: ImagesToolDeps, ask: PictureAsk) => {
    try {
        const end = await deps.draw(ask, deps.signal);
        return end.ok ? answer(end.output) : refusal(end.output);
    } catch (error) {
        return refusal(`No picture was made: ${errorMessage(error)}`);
    }
};

const makeImage = (deps: ImagesToolDeps) =>
    sdk().tool(
        MAKE_IMAGE,
        DESCRIPTION,
        {
            prompt: z
                .string()
                .trim()
                .min(1)
                .max(8_000)
                .describe("What to draw, as you would ask an illustrator: subject, style, composition, size or aspect."),
            references: z
                .array(z.string().min(1).max(1_000))
                .max(MAX_REFERENCES)
                .optional()
                .describe("Workspace paths of images to edit or follow, e.g. `art/hero.png`."),
            name: z
                .string()
                .max(120)
                .optional()
                .describe(`A file-name stem: the picture is also saved as \`${IMAGEGEN}/<name>\` with its own extension, numbered rather than overwriting.`),
        },
        async (args) => {
            const references = await referencePaths(deps.view, args.references ?? []);
            if ("refusal" in references) {
                return refusal(references.refusal);
            }
            const ask: PictureAsk = { prompt: args.prompt, references: references.paths, name: args.name, conversationId: deps.conversationId };
            const seed = deps.conversationId === undefined ? undefined : deps.seed(deps.conversationId);
            if (seed === undefined) {
                return await inTheCall(deps, ask);
            }
            const lanes = deps.lanes ?? SANDBOX_LANES;
            const ahead = lanes.held(LANE);
            const job = await deps.startJob(seed, {
                command: `${MAKE_IMAGE} ${JSON.stringify(oneLine(args.prompt, 100))}`,
                description: `Picture: ${oneLine(args.prompt, 80)}`,
                started: startedWords(args.prompt),
                run: jobRun(deps, lanes, ask),
            });
            return job === undefined ? await inTheCall(deps, ask) : answer(startedAnswer(job.id, ahead));
        },
        { annotations: toolAnnotations("write") },
    );

/** The `images` server for one turn. */
export const createImagesServer = (deps: ImagesToolDeps): McpSdkServerConfigWithInstance =>
    sdk().createSdkMcpServer({ name: IMAGES_SERVER, tools: [makeImage(deps)] });
