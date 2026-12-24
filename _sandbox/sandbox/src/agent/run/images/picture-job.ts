import { constants } from "node:fs";
import { copyFile, mkdir, open } from "node:fs/promises";
import { extname, join } from "node:path";
import { errnoCode, errorMessage } from "@intentic/base/errors";
import { sizeLabel } from "@intentic/base/format";
import { oneLine } from "@intentic/base/one-line";
import { endpointIdOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import { withAgentExecution } from "../../../workload/agent-execution.js";
import { runSealedPicture, type SealedPicture, type SealedPictureAsk } from "../sealed/sealed-request.js";
import { drawOnConnection } from "./connected-picture.js";
import { type ImageBackend, imageBackends, type LoopBackend } from "./image-backends.js";
import { IMAGEGEN } from "./picture-file.js";

/* ONE PICTURE, DRAWN (2026-12-14): the work behind `make_image` (images-tools.ts), whoever runs it, a background job or
   the call itself. The Images role's models are tried in order (image-backends.ts), each asked once as a sealed picture
   request (run/sealed/sealed-request.ts `runSealedPicture`) on the workspace's own view, or, for an image model on a
   connection, by the daemon itself (connected-picture.ts), and the picture is filed under the workspace root
   (picture-file.ts), so it outlives any worktree. Its end says where each picture is, its size, the model that drew it and how long it took, or why none was
   made, in the provider's own words. */

// What the agent asked for: its words, the images to edit or follow (absolute, checked), and a file-name stem.
export interface PictureAsk {
    readonly prompt: string;
    readonly references: readonly string[];
    readonly name?: string | undefined;
    // The conversation it is for: a provider the owner let read that conversation reads this request about it too.
    readonly conversationId?: string | undefined;
}

// How the work came out: a success or not, in the words its end is read in.
export interface PictureEnd {
    readonly ok: boolean;
    readonly output: string;
}

// What the model is told around the agent's words: one picture with its own tool, nothing else.
export const picturePrompt = (ask: Pick<PictureAsk, "prompt" | "references">): string =>
    [
        "Make exactly one image with your image generation tool. Do not write code, do not describe the image, and do not ask questions: make it.",
        ...(ask.references.length === 0
            ? []
            : [
                  `The ${ask.references.length === 1 ? "attached image is a reference" : `${String(ask.references.length)} attached images are references`}: edit it or follow it as the request says.`,
              ]),
        "",
        "The request:",
        ask.prompt.trim(),
    ].join("\n");

// A stem as a file name may carry it: letters, digits, dash and underscore, at most 80; empty means none.
export const pictureStem = (name: string): string =>
    name
        .trim()
        .replace(/\.(?:png|jpe?g|webp|gif|svg)$/iu, "")
        .replaceAll(/[^A-Za-z0-9_-]+/gu, "-")
        .replaceAll(/^-+|-+$/gu, "")
        .slice(0, 80);

// A copy of `from` as `<stem>` with its own extension in the imagegen folder, numbered past any file already there
// (`<stem>-2.png`): never over one. Answers its workspace-relative path.
const namedCopy = async (root: string, from: string, stem: string): Promise<string> => {
    const dir = join(root, IMAGEGEN);
    await mkdir(dir, { recursive: true });
    for (let index = 1; index < 1_000; index += 1) {
        const file = `${stem}${index === 1 ? "" : `-${String(index)}`}${extname(from)}`;
        try {
            await copyFile(join(root, from), join(dir, file), constants.COPYFILE_EXCL);
            return `${IMAGEGEN}/${file}`;
        } catch (error) {
            if (errnoCode(error) !== "EEXIST") {
                throw error;
            }
        }
    }
    throw new Error(`a thousand pictures named "${stem}" are already there`);
};

// A PNG's width and height off its header, and its size on disk; just the size for anything else.
const pictureSize = async (path: string): Promise<string> => {
    const file = await open(path, "r");
    try {
        const bytes = (await file.stat()).size;
        const head = Buffer.alloc(24);
        const { bytesRead } = await file.read(head, 0, 24, 0);
        const png = bytesRead === 24 && head.toString("latin1", 12, 16) === "IHDR";
        return png ? `${String(head.readUInt32BE(16))}×${String(head.readUInt32BE(20))}, ${sizeLabel(bytes)}` : sizeLabel(bytes);
    } finally {
        await file.close();
    }
};

const seconds = (ms: number): string => `${String(Math.max(1, Math.round(ms / 1_000)))} s`;

// A connection by its card's own id, which is what a person named it.
const backendName = (backend: ImageBackend): string => `${endpointIdOf(backend.provider) ?? backend.provider}/${backend.model}`;

// The end of a picture that was made: each path and size, who drew it and how long it took, and how to look at it. What
// the model said beside it is left out: the picture is the answer, and its words are only quoted where none was made.
const madeWords = async (root: string, drawn: SealedPicture, backend: ImageBackend, ms: number, stem: string | undefined): Promise<string> => {
    const lines: string[] = [];
    for (const picture of drawn.pictures) {
        const path = stem === undefined || stem === "" ? picture : await namedCopy(root, picture, stem);
        lines.push(`- ${path} (${await pictureSize(join(root, path)).catch(() => "size unknown")})`);
    }
    const count = drawn.pictures.length === 1 ? "1 picture" : `${String(drawn.pictures.length)} pictures`;
    return [
        `Made ${count} on ${backendName(backend)} in ${seconds(ms)}:`,
        ...lines,
        "To look at it, Read the file: the Read tool shows an image. The path is the workspace's, the same from every conversation's checkout.",
    ].join("\n");
};

// What a failed run is told to do next, after the provider's own words.
const NEXT =
    "If the model refused what the prompt asks for, change the prompt rather than sending it again as it was. Otherwise try again in a few minutes, or check the account or key in Sandbox ▸ Models.";

const NOTHING_DRAWS =
    "No picture was made: no model this sandbox runs can draw right now. Connect a ChatGPT plan or an OpenAI key in Sandbox ▸ Models, or put a connection's image model on the Images job there.";

// The sealed picture ask on one backend, in the workspace's own view.
const drawOnLoop = async (services: Services, backend: LoopBackend, ask: PictureAsk, signal: AbortSignal): Promise<SealedPicture> =>
    await withAgentExecution(services.agentExecution, { localCwd: services.workspace.root }, async (execution) => {
        const sealed: SealedPictureAsk = {
            execution,
            provider: backend.provider,
            harness: backend.loop,
            model: backend.model,
            ...opt("account", backend.account),
            ...opt("effort", backend.effort),
            prompt: picturePrompt(ask),
            references: ask.references,
            ...opt("conversationId", ask.conversationId),
            signal,
        };
        return await runSealedPicture(services, sealed);
    });

const drawOn = async (services: Services, backend: ImageBackend, ask: PictureAsk, signal: AbortSignal): Promise<SealedPicture> =>
    backend.loop === undefined ? await drawOnConnection(services, backend, ask, signal) : await drawOnLoop(services, backend, ask, signal);

// What drawing needs: the backends to try and the one call on each, faked by a suite.
export interface PictureDeps {
    readonly root: string;
    readonly backends: () => Promise<readonly ImageBackend[]>;
    readonly draw: (backend: ImageBackend, ask: PictureAsk, signal: AbortSignal) => Promise<SealedPicture>;
    readonly now?: () => number;
}

/** One picture on the Images role's models, each tried once in order until one draws; its end in words either way. */
export const drawPictureWith = async (deps: PictureDeps, ask: PictureAsk, signal: AbortSignal, say: (line: string) => void = () => {}): Promise<PictureEnd> => {
    const now = deps.now ?? Date.now;
    const backends = await deps.backends();
    if (backends.length === 0) {
        return { ok: false, output: NOTHING_DRAWS };
    }
    const refused: string[] = [];
    for (const backend of backends) {
        signal.throwIfAborted();
        say(`Drawing on ${backendName(backend)}.`);
        const from = now();
        try {
            const drawn = await deps.draw(backend, ask, signal);
            return { ok: true, output: await madeWords(deps.root, drawn, backend, now() - from, ask.name === undefined ? undefined : pictureStem(ask.name)) };
        } catch (error) {
            if (signal.aborted) {
                throw error;
            }
            refused.push(`${backendName(backend)} (after ${seconds(now() - from)}): ${oneLine(errorMessage(error), 600)}`);
        }
    }
    return { ok: false, output: ["No picture was made.", ...refused.map((line) => `- ${line}`), NEXT].join("\n") };
};

/** The same, on the sandbox's own models and accounts. */
export const drawPicture = (services: Services, ask: PictureAsk, signal: AbortSignal, say?: (line: string) => void): Promise<PictureEnd> =>
    drawPictureWith(
        {
            root: services.workspace.root,
            backends: () => imageBackends(services),
            draw: (backend, asked, stop) => drawOn(services, backend, asked, stop),
        },
        ask,
        signal,
        say,
    );
