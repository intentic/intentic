import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { sharp } from "../../../seams/picture-library.js";
import { z } from "zod";
import { errorMessage } from "@intentic/base/errors";
import { isRecord } from "@intentic/base/escape";
import type { RpcMessage } from "../../../agent/tools/turn-mounts.js";
import { SCREENSHOT_VERB } from "../../cast/browser-artifacts.js";
import { screenshotFileOf } from "../../cast/screenshot-provenance.js";
import { evaluated, sectionsOf, ToolAnswerSchema } from "../evaluate-answer.js";
import type { McpToolSchema } from "../browser-router.js";
import { inlineYaml } from "../page/page-answers.js";
import { type Box, labelsOf, parseSnapshot, refsToMeasure, type ScreenLabel } from "./screenshot-labels.js";
import { paintLabels } from "./label-painter.js";

// browser_take_screenshot with `annotate: true`: the picture with a number on each visible interactive element and a
// legend tying each number to its role, name, ref and centre, so a model that sees a control on the picture can act on
// it by ref, or at the centre where no ref reaches (agent-browser's `screenshot --annotate`, refs/agent-browser).
// Taken by the router from the backend's own tools, never by changing the page: the snapshot's `[box=…]` says where
// each element is, the screenshot is taken as it stands, and the labels are painted onto its pixels here. So nothing is
// left in the page when a call fails midway, a page's CSP or top-layer dialog cannot hide them, and iframes are
// labelled from the same snapshot that gives them refs.

type CallParams = NonNullable<RpcMessage["params"]>;
type Send = (params: CallParams, signal?: AbortSignal) => Promise<RpcMessage>;

const ANNOTATE_PROPERTY = {
    type: "boolean",
    description:
        "Number every visible interactive element on the picture and answer with a legend, one line per number: " +
        '`[n] role "name" ref=eN @x,y`. Act on one by its ref (browser_click), or at its centre x,y with ' +
        "browser_mouse_click_xy where a ref will not do. The viewport only, at CSS scale: not with fullPage or a target.",
};

/** The listed tools, browser_take_screenshot taking `annotate` as well. */
export const withAnnotateParameter = (tools: readonly McpToolSchema[]): McpToolSchema[] =>
    tools.map((tool) => {
        if (tool.name !== SCREENSHOT_VERB) {
            return tool;
        }
        const schema: NonNullable<McpToolSchema["inputSchema"]> = tool.inputSchema ?? { type: "object", properties: {} };
        return { ...tool, inputSchema: { ...schema, properties: { ...schema.properties, annotate: ANNOTATE_PROPERTY } } };
    });

const ShotCallSchema = z.looseObject({ name: z.literal(SCREENSHOT_VERB), arguments: z.looseObject({ annotate: z.boolean().optional() }).optional() });

/** Whether a call asks for a numbered screenshot: castd's picture of the window is not one, so it is left to this. */
export const wantsAnnotation = (params: CallParams): boolean =>
    params["name"] === SCREENSHOT_VERB && ShotCallSchema.safeParse(params).data?.arguments?.annotate === true;

const ShotArgsSchema = z.looseObject({
    fullPage: z.boolean().optional(),
    target: z.unknown().optional(),
    filename: z.string().optional(),
    type: z.enum(["png", "jpeg", "webp"]).optional(),
    scale: z.enum(["css", "device"]).optional(),
});

interface ImageBlock {
    readonly type: "image";
    readonly data: string;
    readonly mimeType: string;
}

const isImageBlock = <T>(block: T): block is Extract<T, ImageBlock> =>
    isRecord(block) && block["type"] === "image" && typeof block["data"] === "string" && block["data"].length > 0 && typeof block["mimeType"] === "string";

const imageOf = (answer: RpcMessage): ImageBlock | undefined => {
    const result = answer.result;
    if (!isRecord(result) || !Array.isArray(result["content"])) {
        return undefined;
    }
    for (const block of result["content"]) {
        if (isImageBlock(block)) {
            return block;
        }
    }
    return undefined;
};

const pngDimensions = (bytes: Buffer): { readonly width: number; readonly height: number } | undefined => {
    if (
        bytes.length >= 24 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
    ) {
        return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    }
    return undefined;
};

// A viewport shot's size, said beside it: the picture often reaches a model scaled down (a browser window on a large
// screen is over 2000 pixels tall), and a point read off the smaller picture lands short unless it is scaled back up.
const withPictureSize = async (params: CallParams, answer: RpcMessage): Promise<RpcMessage> => {
    const rawArgs = params["arguments"];
    if (rawArgs !== undefined && !isRecord(rawArgs)) {
        return answer;
    }
    if (rawArgs?.["fullPage"] === true || rawArgs?.["target"] !== undefined || rawArgs?.["scale"] === "device") {
        return answer;
    }
    const image = imageOf(answer);
    const result = answer.result;
    if (image === undefined || !isRecord(result) || !Array.isArray(result["content"])) {
        return answer;
    }
    // PNG IHDR is in the first 24 bytes (32 base64 chars); avoids decoding megabytes of base64 + libvips metadata.
    const fast = image.mimeType === "image/png" && image.data.length >= 32 ? pngDimensions(Buffer.from(image.data.slice(0, 32), "base64")) : undefined;
    const { width, height } = fast ?? (await sharp(Buffer.from(image.data, "base64")).metadata());
    const said =
        `The picture is ${width}×${height}, the viewport in CSS pixels: a point on it is that point for browser_mouse_click_xy ` +
        "(if the image reached you smaller, scale the point up to this size).";
    return { ...answer, result: { ...result, content: [...result["content"], { type: "text", text: said }] } };
};

const refusal = (text: string): RpcMessage => ({ jsonrpc: "2.0", result: { content: [{ type: "text", text }], isError: true } });

// The snapshot the backend answered, as YAML lines; or why there is none (a dialog is up, no page is open).
const snapshotYaml = (answer: RpcMessage): { readonly yaml: string } | { readonly failure: string } => {
    const read = ToolAnswerSchema.safeParse(answer.result);
    const text = read.success ? read.data.content.map((block) => block.text ?? "").join("\n") : "";
    const yaml = inlineYaml(text);
    if (read.success && read.data.isError !== true && yaml !== undefined) {
        return { yaml };
    }
    const error = sectionsOf(text).find((section) => section.title === "Error")?.body ?? text;
    return { failure: error.split("\n").find((line) => line.trim() !== "")?.slice(0, 200) ?? "the browser answered no snapshot" };
};

// Upstream's snapshot gives an element inside an iframe its box in that frame's own viewport; Playwright's boundingBox
// is in the page's, through every frame's offset, border and transform. One call for all of them; refs it cannot place
// keep the box the frame offsets gave them (screenshot-labels.ts).
const FRAME_BOXES = (refs: readonly string[]): string =>
    `async (page) => Promise.all(${JSON.stringify(refs)}.map(async (ref) => {` +
    // runs in Playwright's process, where an element it cannot measure (detached, hidden) answers
    // null, which keeps the box the frame offsets gave it; nothing is lost but a few pixels of precision.
    "const box = await page.locator(`aria-ref=${ref}`).boundingBox({ timeout: 2000 }).catch(() => null);" +
    "return box && [box.x, box.y, box.width, box.height]; }))";

const FrameBoxesSchema = z.array(z.tuple([z.number(), z.number(), z.number(), z.number()]).nullable());

const frameBoxes = async (refs: readonly string[], send: Send, signal: AbortSignal | undefined): Promise<ReadonlyMap<string, Box>> => {
    if (refs.length === 0) {
        return new Map();
    }
    const answer = evaluated(await send({ name: "browser_run_code_unsafe", arguments: { code: FRAME_BOXES(refs) } }, signal));
    const boxes = "value" in answer ? FrameBoxesSchema.safeParse(answer.value).data : undefined;
    return new Map(
        (boxes ?? []).flatMap((box, index) => {
            const ref = refs[index];
            return box === null || ref === undefined ? [] : [[ref, { x: box[0], y: box[1], width: box[2], height: box[3] }] as const];
        }),
    );
};

// Past this many, a page is a list the snapshot reads better than a picture; the rest are counted, not numbered.
const MAX_LABELS = 300;
const NAME_CHARS = 80;

const legendLine = (label: ScreenLabel): string => {
    const name = label.name.length > NAME_CHARS ? `${label.name.slice(0, NAME_CHARS - 1)}…` : label.name;
    return `[${label.number}] ${label.role}${name === "" ? "" : ` ${JSON.stringify(name)}`} ref=${label.ref} @${label.centre.x},${label.centre.y}${label.disabled ? " disabled" : ""}`;
};

const legendOf = (labels: readonly ScreenLabel[], dropped: number, viewport: { readonly width: number; readonly height: number }): string =>
    labels.length === 0
        ? `### Labels\nNo interactive element the snapshot names is visible in this ${viewport.width}×${viewport.height} viewport: ` +
          "act at coordinates read off the picture (browser_mouse_click_xy), which are its CSS pixels."
        : `### Labels\n${labels.length} interactive element${labels.length === 1 ? "" : "s"} numbered on the ${viewport.width}×${viewport.height} ` +
          `screenshot. Act on one by its ref (browser_click target=eN), or at its visible centre @x,y with browser_mouse_click_xy ` +
          `(viewport CSS pixels). The refs are current until the page changes.\n${labels.map(legendLine).join("\n")}${ 
          dropped > 0 ? `\n… ${dropped} more not numbered: browser_snapshot lists every one.` : ""}`;

// The answer's link, re-pointed at the file the numbered picture was written to when that is not the one the backend
// named; every other section of the backend's text stays out, since its recorded code took no labels.
const resultText = (answer: RpcMessage, written: string | undefined): string => {
    const read = ToolAnswerSchema.safeParse(answer.result);
    const text = read.success ? read.data.content.map((block) => block.text ?? "").join("\n") : "";
    const result = sectionsOf(text).find((section) => section.title === "Result")?.body ?? "";
    return written === undefined ? `### Result\n${result}` : `### Result\n- [Screenshot of viewport, numbered](${written})`;
};

// The labels a snapshot gives the picture, elements inside iframes measured in the page first.
const labelled = async (yaml: string, viewport: { readonly width: number; readonly height: number }, send: Send, signal: AbortSignal | undefined): Promise<ScreenLabel[]> => {
    const nodes = parseSnapshot(yaml);
    return labelsOf(nodes, viewport, await frameBoxes(refsToMeasure(nodes, viewport), send, signal));
};

// The screenshot as the backend took it, with why nothing was numbered on it.
const unnumbered = (shot: RpcMessage, image: ImageBlock, why: string): RpcMessage => ({
    ...shot,
    result: { content: [{ type: "text", text: `${resultText(shot, undefined)}\n### Labels\nNothing was numbered: ${why}` }, image] },
});

// Where the numbered picture goes on disk: over the backend's plain one, so the chat's chip and the shot's provenance
// show what the model saw, or to the name the model asked for, the backend's plain copy then removed. What went wrong
// writing it is said, never thrown: the picture is in hand either way.
const written = async (painted: Buffer, asked: string | undefined, shot: RpcMessage, outputDir: string | undefined): Promise<string> => {
    const plain = outputDir === undefined ? undefined : screenshotFileOf(shot, outputDir);
    const file = asked ?? plain;
    if (file === undefined) {
        return "";
    }
    try {
        await writeFile(file, painted);
        if (asked !== undefined && plain !== undefined && plain !== asked) {
            await rm(plain, { force: true });
        }
        return "";
    } catch (error) {
        return `\nThe numbered picture could not be written to ${file}: ${errorMessage(error)}`;
    }
};

/**
 * Takes the numbered screenshot `params` asks for (its `annotate` already read), through `send` to its backend: the
 * snapshot with boxes, the viewport at CSS scale, the frames' boxes where any element sits in an iframe, the labels
 * painted on, written where the shot was asked to go. A snapshot that cannot be had, or a picture that cannot be
 * painted, leaves it unnumbered and says why; it never fails the screenshot.
 */
const annotatedScreenshot = async (params: CallParams, send: Send, signal: AbortSignal | undefined, outputDir: string | undefined): Promise<RpcMessage> => {
    const args = ShotArgsSchema.safeParse(params["arguments"] ?? {});
    // Arguments upstream would refuse are sent as they are, for it to say what is wrong with them.
    if (!args.success) {
        return send(params, signal);
    }
    const { filename, ...shotArgs } = args.data;
    if (shotArgs.fullPage === true || shotArgs.target !== undefined) {
        return refusal("### Error\n`annotate` numbers what the viewport shows: take it without fullPage or a target (scroll the page to what you want first).");
    }
    const snapshot = snapshotYaml(await send({ name: "browser_snapshot", arguments: { boxes: true } }, signal));
    const shot = await send({ ...params, arguments: { ...shotArgs, scale: "css" } }, signal);
    const image = imageOf(shot);
    if (image === undefined || shot.error !== undefined) {
        return shot;
    }
    if ("failure" in snapshot) {
        return unnumbered(shot, image, snapshot.failure);
    }
    try {
        const png = Buffer.from(image.data, "base64");
        const header = pngDimensions(png);
        const { width = 0, height = 0 } = header ?? (await sharp(png).metadata());
        const viewport = { width, height };
        const all = await labelled(snapshot.yaml, viewport, send, signal);
        const labels = all.slice(0, MAX_LABELS);
        const painted = await paintLabels(png, labels, shotArgs.type ?? "png");
        const asked = filename === undefined ? undefined : resolve(filename);
        const trouble = await written(painted, asked, shot, outputDir);
        const text = `${resultText(shot, asked)}\n${legendOf(labels, all.length - labels.length, viewport)}${trouble}`;
        return { ...shot, result: { content: [{ type: "text", text }, { ...image, data: painted.toString("base64") }] } };
    } catch (error) {
        return unnumbered(shot, image, `the picture could not be labelled (${errorMessage(error)})`);
    }
};

/**
 * `send` with browser_take_screenshot's `annotate` taken off before any backend sees it: a call that asks for it is
 * answered as a numbered screenshot made of several backend calls, any other viewport shot with its size said beside
 * it; every other call goes through as it came.
 */
export const withAnnotatedScreenshots =
    (send: Send, outputDir: string | undefined): Send =>
    async (params, signal) => {
        if (params["name"] !== SCREENSHOT_VERB) {
            return send(params, signal);
        }
        const call = ShotCallSchema.safeParse(params);
        if (!call.success) {
            return send(params, signal);
        }
        const { annotate, ...rest } = call.data.arguments ?? {};
        const stripped = { ...params, arguments: rest };
        return annotate === true ? annotatedScreenshot(stripped, send, signal, outputDir) : withPictureSize(stripped, await send(stripped, signal));
    };
