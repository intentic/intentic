import { mkdtempSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stateRelPath } from "../../../state-paths.js";
import type { SealedPicture } from "../sealed/sealed-request.js";
import type { ImageBackend } from "./image-backends.js";
import { drawPictureWith, type PictureAsk, type PictureDeps, picturePrompt, pictureStem } from "./picture-job.js";

// One picture through its backends, the sealed run faked: what its end says, where a named copy lands, and what a
// failure is told, in the provider's words.

const CODEX: ImageBackend = { provider: "codex", loop: "codex", model: "gpt-5.5" };
const SPARE: ImageBackend = { provider: "codex", loop: "codex", model: "gpt-5.4", account: "acct-2" };
const IMAGEGEN = stateRelPath(".intentic/records/artifacts/", "imagegen");
const FILED = `${IMAGEGEN}/ig_1.png`;
const signal = new AbortController().signal;
const ask = (over: Partial<PictureAsk> = {}): PictureAsk => ({ prompt: "a red fox in snow", references: [], ...over });

// A PNG as far as its header: the signature, then IHDR's width and height.
const png = (width: number, height: number): Buffer => {
    const head = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
    head.writeUInt32BE(13, 8);
    head.write("IHDR", 12, "latin1");
    head.writeUInt32BE(width, 16);
    head.writeUInt32BE(height, 20);
    return head;
};

const rootWithPicture = async (): Promise<string> => {
    const root = mkdtempSync(join(tmpdir(), "picture-job-"));
    await mkdir(dirname(join(root, FILED)), { recursive: true });
    await writeFile(join(root, FILED), png(1024, 768));
    return root;
};

// A clock that moves 27 s per reading, so every run reads as one that took that long.
const ticking = (): (() => number) => {
    let at = 0;
    return () => {
        at += 27_000;
        return at;
    };
};

const depsOf = (root: string, backends: readonly ImageBackend[], draw: PictureDeps["draw"]): PictureDeps => ({
    root,
    backends: async () => backends,
    draw,
    now: ticking(),
});

const drew = (pictures: readonly string[] = [FILED]): PictureDeps["draw"] => async () => ({ text: "Here is your fox.", pictures }) satisfies SealedPicture;

test("the model is told to make one picture with its own tool, the references named, then the agent's words", () => {
    expect(picturePrompt(ask())).toBe(
        "Make exactly one image with your image generation tool. Do not write code, do not describe the image, and do not ask questions: make it.\n\nThe request:\na red fox in snow",
    );
    expect(picturePrompt(ask({ references: ["/w/a.png"] }))).toContain("The attached image is a reference: edit it or follow it as the request says.");
    expect(picturePrompt(ask({ references: ["/w/a.png", "/w/b.png"] }))).toContain("The 2 attached images are references");
});

test("a picture made: its path, size, the model that drew it and how long, and to Read it; the model's prose left out", async () => {
    const root = await rootWithPicture();
    const said: string[] = [];
    const asked: PictureAsk[] = [];
    const end = await drawPictureWith(
        depsOf(root, [CODEX], async (backend, picture) => {
            asked.push(picture);
            return await drew()(backend, picture, signal);
        }),
        ask({ references: [join(root, "art/hero.png")] }),
        signal,
        (line) => said.push(line),
    );
    expect(end).toEqual({
        ok: true,
        output: [
            "Made 1 picture on codex/gpt-5.5 in 27 s:",
            `- ${FILED} (1024×768, 24 B)`,
            "To look at it, Read the file: the Read tool shows an image. The path is the workspace's, the same from every conversation's checkout.",
        ].join("\n"),
    });
    expect(said).toEqual(["Drawing on codex/gpt-5.5."]);
    expect(asked).toEqual([ask({ references: [join(root, "art/hero.png")] })]);
});

test("a name copies the picture beside the others as <name>.png, numbered rather than over one already there", async () => {
    const root = await rootWithPicture();
    const deps = depsOf(root, [CODEX], drew());
    const first = await drawPictureWith(deps, ask({ name: "Hero Shot.png" }), signal);
    const second = await drawPictureWith(deps, ask({ name: "Hero Shot.png" }), signal);
    expect(pictureStem("Hero Shot.png")).toBe("Hero-Shot");
    expect(first.output).toContain(`- ${IMAGEGEN}/Hero-Shot.png (1024×768, 24 B)`);
    expect(second.output).toContain(`- ${IMAGEGEN}/Hero-Shot-2.png (1024×768, 24 B)`);
    const copied = await readFile(join(root, IMAGEGEN, "Hero-Shot-2.png"));
    expect(copied.equals(png(1024, 768))).toBe(true);
});

test("a connection's picture keeps its own format, under the name asked for, and is said by the card's own id", async () => {
    const root = await rootWithPicture();
    const jpg = `${IMAGEGEN}/flux-2-pro-1a2b3c4d.jpg`;
    await writeFile(join(root, jpg), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    const flux: ImageBackend = { provider: "endpoint/openrouter", model: "black-forest-labs/flux.2-pro" };
    const end = await drawPictureWith(depsOf(root, [flux], drew([jpg])), ask({ name: "hero.png" }), signal);
    expect(end.output).toStartWith("Made 1 picture on openrouter/black-forest-labs/flux.2-pro in 27 s:");
    expect(end.output).toContain(`- ${IMAGEGEN}/hero.jpg (4 B)`);
});

test("a backend that fails is stepped over to the next, and its refusal is not the end", async () => {
    const root = await rootWithPicture();
    const said: string[] = [];
    const end = await drawPictureWith(
        depsOf(root, [CODEX, SPARE], async (backend) => {
            if (backend.model === CODEX.model) {
                throw new Error("You've hit your usage limit.");
            }
            return { text: "", pictures: [FILED] };
        }),
        ask(),
        signal,
        (line) => said.push(line),
    );
    expect(end.ok).toBe(true);
    expect(end.output).toStartWith("Made 1 picture on codex/gpt-5.4 in 27 s:");
    expect(said).toEqual(["Drawing on codex/gpt-5.5.", "Drawing on codex/gpt-5.4."]);
});

test("no backend drew: each one's refusal in its own words, and what to do next", async () => {
    const root = await rootWithPicture();
    const end = await drawPictureWith(
        depsOf(root, [CODEX], async () => {
            throw new Error("no picture was made: I can't make images of real people.");
        }),
        ask(),
        signal,
    );
    expect(end).toEqual({
        ok: false,
        output: [
            "No picture was made.",
            "- codex/gpt-5.5 (after 27 s): no picture was made: I can't make images of real people.",
            "If the model refused what the prompt asks for, change the prompt rather than sending it again as it was. Otherwise try again in a few minutes, or check the account or key in Sandbox ▸ Models.",
        ].join("\n"),
    });
});

test("nothing that draws: no run at all, and where to connect one", async () => {
    const root = await rootWithPicture();
    const end = await drawPictureWith(
        depsOf(root, [], async () => {
            throw new Error("not asked");
        }),
        ask(),
        signal,
    );
    expect(end.ok).toBe(false);
    expect(end.output).toStartWith("No picture was made: no model this sandbox runs can draw right now.");
});

test("a stopped job ends as stopped, not as a refusal stepped over", async () => {
    const root = await rootWithPicture();
    const stop = new AbortController();
    let runs = 0;
    const deps = depsOf(root, [CODEX, SPARE], async () => {
        runs += 1;
        stop.abort(new Error("stopped"));
        throw new Error("aborted");
    });
    await expect(drawPictureWith(deps, ask(), stop.signal)).rejects.toThrow("aborted");
    expect(runs).toBe(1);
});
