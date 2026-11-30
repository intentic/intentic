// The browser and computer-use calls agents really made, read back off Claude Code transcripts: what each tool was
// asked, whether it failed and why, and how much it answered. Kept apart from printing (browser-corpus-stats.ts) so a
// test can import it. Claude Code transcripts only: the daemon's own records (`/history/conversations`) keep a display
// name and a bounded copy of each call, not the input, the error flag or the image blocks this reads.

import { readFileSync } from "node:fs";
import { z } from "zod";
import { estimateTokens } from "@intentic/base/format";
import { parseJsonOr } from "@intentic/base/json";
import { classifyFailure, FAILURE_CLASSES, FAILURE_MEANING, type FailureClass } from "./browser-failures.js";
import { transcriptFiles } from "./transcripts.js";

/* ---- which calls ------------------------------------------------------------------------------------------- */

// Every server whose tools drive a page or a screen: the sandbox's two browsers, its desktop, the owner's own browser,
// and the connected computers.
export const COMPUTER_USE_SERVERS = ["web", "browser", "desktop", "chrome", "devices"] as const;
export type ComputerUseServer = (typeof COMPUTER_USE_SERVERS)[number];

// `devices` also runs commands and moves files; only its screen, element and browser tools are computer use.
const DEVICE_SCREEN_TOOLS = new Set(["screenshot", "device", "ui_elements", "ui_act", "list_windows", "focus_window", "open", "android_screenshot", "android_ui_elements", "android_act"]);

const ServerSchema = z.enum(COMPUTER_USE_SERVERS);
const TOOL_NAME = /^mcp__([a-z]+)__(.+)$/;

/** The server and tool a call's full name names, or undefined when it is not a computer-use call. */
export const computerUseTool = (name: string): { readonly server: ComputerUseServer; readonly tool: string } | undefined => {
    const match = TOOL_NAME.exec(name);
    const server = ServerSchema.safeParse(match?.[1]);
    const tool = match?.[2];
    if (!server.success || tool === undefined) {
        return undefined;
    }
    if (server.data === "devices" && !DEVICE_SCREEN_TOOLS.has(tool) && !tool.startsWith("browser_")) {
        return undefined;
    }
    return { server: server.data, tool };
};

/* ---- one call, as the transcript recorded it ---------------------------------------------------------------- */

const JsonInputSchema = z.record(z.string(), z.json());
export type ToolInput = z.infer<typeof JsonInputSchema>;

export interface RecordedCall {
    readonly id: string;
    readonly server: ComputerUseServer;
    readonly tool: string;
    readonly input: ToolInput;
    readonly failed: boolean;
    // The answer's text when it failed, whole: the classifier reads past the first line.
    readonly error: string | undefined;
    // Characters of text the answer carried, and its estimated tokens; an image block counts in `images`, not here.
    readonly chars: number;
    readonly textTokens: number;
    readonly images: number;
    // Estimated tokens the images cost the model (imageTokensOf), 0 for an image whose size its header does not give.
    readonly imageTokens: number;
    readonly at: number | undefined;
    readonly file: string;
}

// A transcript is somebody else's file: every field is optional, and a block that does not match is skipped.
const ToolUseSchema = z.object({ type: z.literal("tool_use"), id: z.string(), name: z.string(), input: JsonInputSchema.catch({}) });
const ToolResultSchema = z.object({
    type: z.literal("tool_result"),
    tool_use_id: z.string(),
    content: z.union([z.string(), z.array(z.unknown())]).optional(),
    is_error: z.boolean().optional(),
});
const TextBlockSchema = z.object({ type: z.literal("text"), text: z.string() });
const ImageBlockSchema = z.object({ type: z.literal("image"), source: z.object({ data: z.string().optional() }).optional() });
const LineSchema = z.object({
    type: z.string().optional(),
    timestamp: z.string().optional(),
    message: z.object({ content: z.union([z.string(), z.array(z.unknown())]).optional() }).optional(),
});
type Line = z.infer<typeof LineSchema>;
type ToolResult = z.infer<typeof ToolResultSchema>;

// The API downscales an image whose long edge passes 1568 px or whose area passes ~1.15 MP before it is tokenized.
const MAX_EDGE = 1568;
const MAX_PIXELS = 1_150_000;
const PIXELS_PER_TOKEN = 750;

/** Estimated tokens for an image of this size, as the API bills it. */
export const imageTokensOf = (width: number, height: number): number => {
    const edge = Math.min(1, MAX_EDGE / Math.max(width, height));
    const area = Math.min(1, Math.sqrt(MAX_PIXELS / (width * height)));
    const scale = Math.min(edge, area);
    return Math.ceil((width * scale * (height * scale)) / PIXELS_PER_TOKEN);
};

const PNG_MAGIC = 0x89_50_4e_47;
const isJpegFrame = (marker: number): boolean => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

// JPEG keeps its size in its first SOFn segment, after however many segments come first.
const jpegSize = (head: Buffer): { readonly width: number; readonly height: number } | undefined => {
    for (let at = 2; at + 9 < head.length && head[at] === 0xff; at += 2 + head.readUInt16BE(at + 2)) {
        if (isJpegFrame(head[at + 1] ?? 0)) {
            return { width: head.readUInt16BE(at + 7), height: head.readUInt16BE(at + 5) };
        }
    }
    return undefined;
};

/** An image's size off its header (PNG's IHDR, JPEG's SOFn), or undefined for anything else. */
export const imageSize = (base64: string): { readonly width: number; readonly height: number } | undefined => {
    const head = Buffer.from(base64.slice(0, 48_000), "base64");
    if (head.length > 24 && head.readUInt32BE(0) === PNG_MAGIC) {
        return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
    }
    return head[0] === 0xff && head[1] === 0xd8 ? jpegSize(head) : undefined;
};

interface Answer {
    readonly text: string;
    readonly images: number;
    readonly imageTokens: number;
}

const answerOf = (content: ToolResult["content"]): Answer => {
    if (!Array.isArray(content)) {
        return { text: content ?? "", images: 0, imageTokens: 0 };
    }
    const texts: string[] = [];
    let images = 0;
    let imageTokens = 0;
    for (const block of content) {
        const text = TextBlockSchema.safeParse(block);
        const image = text.success ? undefined : ImageBlockSchema.safeParse(block);
        if (text.success) {
            texts.push(text.data.text);
        } else if (image?.success === true) {
            images += 1;
            const size = image.data.source?.data === undefined ? undefined : imageSize(image.data.source.data);
            imageTokens += size === undefined ? 0 : imageTokensOf(size.width, size.height);
        }
    }
    return { text: texts.join("\n"), images, imageTokens };
};

// Playwright answers a failed action with `### Error` and the error flag; an older CLI, or a server that only wrote the
// heading, lost the flag on the way, so the heading counts too.
const PLAYWRIGHT_ERROR = /^### Error\b/;

const stampOf = (line: Line): number | undefined => {
    const at = line.timestamp === undefined ? Number.NaN : Date.parse(line.timestamp);
    return Number.isNaN(at) ? undefined : at;
};

const blocksOf = (line: Line): readonly unknown[] => (Array.isArray(line.message?.content) ? line.message.content : []);

type Asked = Omit<RecordedCall, "failed" | "error" | "chars" | "textTokens" | "images" | "imageTokens">;

// The computer-use calls an assistant line asked for.
const askedIn = (line: Line, file: string): Asked[] =>
    blocksOf(line).flatMap((block) => {
        const use = ToolUseSchema.safeParse(block);
        const named = use.success ? computerUseTool(use.data.name) : undefined;
        return use.success && named !== undefined ? [{ id: use.data.id, ...named, input: use.data.input, at: stampOf(line), file }] : [];
    });

// The call a result answers, completed with what it answered.
const answered = (call: Asked, result: ToolResult): RecordedCall => {
    const answer = answerOf(result.content);
    const failed = result.is_error === true || PLAYWRIGHT_ERROR.test(answer.text);
    return {
        ...call,
        failed,
        error: failed ? answer.text : undefined,
        chars: answer.text.length,
        textTokens: estimateTokens(answer.text),
        images: answer.images,
        imageTokens: answer.imageTokens,
    };
};

const ASKS = /"name":"mcp__(?:web|browser|desktop|chrome|devices)__/;

// A line parsed only when it could hold one of these calls or the answer to one: most of a transcript is neither.
const lineOf = (raw: string, waiting: boolean): Line | undefined => {
    const asks = raw.includes(`"type":"assistant"`) && ASKS.test(raw);
    const answers = waiting && raw.includes(`"type":"user"`) && raw.includes(`"tool_result"`);
    const line = asks || answers ? LineSchema.safeParse(parseJsonOr(raw, undefined)) : undefined;
    return line?.success === true ? line.data : undefined;
};

// The asked calls a user line answers, each taken off `asked` as it is answered.
const answersIn = (line: Line, asked: Map<string, Asked>): RecordedCall[] =>
    blocksOf(line).flatMap((block) => {
        const result = ToolResultSchema.safeParse(block);
        const call = result.success ? asked.get(result.data.tool_use_id) : undefined;
        if (!result.success || call === undefined) {
            return [];
        }
        asked.delete(call.id);
        return [answered(call, result.data)];
    });

/** Every computer-use call one transcript's text holds whose answer arrived, in answer order. */
export const readComputerUseCalls = (text: string, file: string): RecordedCall[] => {
    const asked = new Map<string, Asked>();
    const calls: RecordedCall[] = [];
    for (const raw of text.split("\n")) {
        const line = lineOf(raw, asked.size > 0);
        if (line?.type === "assistant") {
            for (const call of askedIn(line, file)) {
                asked.set(call.id, call);
            }
        } else if (line !== undefined) {
            calls.push(...answersIn(line, asked));
        }
    }
    return calls;
};

/** Every computer-use call under a corpus root (a `~/.claude/projects` tree; subagents' files included). */
export const readCorpus = (root: string): RecordedCall[] =>
    transcriptFiles(root).flatMap((file) => {
        let text: string;
        try {
            text = readFileSync(file, "utf8");
        } catch {
            // allow(silent-catch): a transcript removed between the walk and the read is one session fewer, not a failed run.
            return [];
        }
        return readComputerUseCalls(text, file);
    });

/* ---- what the corpus says ----------------------------------------------------------------------------------- */

export interface Distribution {
    readonly p50: number;
    readonly p90: number;
    readonly max: number;
    readonly mean: number;
}

// How many failures of each class; a class with none is absent.
export type ClassCounts = Partial<Record<FailureClass, number>>;

export interface ToolStats {
    // `server.tool`, e.g. `web.browser_click`.
    readonly tool: string;
    readonly calls: number;
    readonly failed: number;
    readonly failRate: number;
    // Characters of text per answer.
    readonly chars: Distribution;
    // Estimated tokens per answer, its text and its images together.
    readonly tokens: Distribution;
    readonly images: number;
    readonly classes: ClassCounts;
}

export interface ClassStats {
    readonly failure: FailureClass;
    readonly count: number;
    readonly share: number;
    readonly meaning: string;
}

export interface CorpusStats {
    readonly sessions: number;
    readonly calls: number;
    readonly failed: number;
    readonly failRate: number;
    readonly from: string | undefined;
    readonly to: string | undefined;
    readonly perTool: readonly ToolStats[];
    readonly classes: readonly ClassStats[];
}

/** Nearest-rank percentiles, mean and max of a list; all 0 for an empty one. */
export const distributionOf = (values: readonly number[]): Distribution => {
    if (values.length === 0) {
        return { p50: 0, p90: 0, max: 0, mean: 0 };
    }
    const sorted = values.toSorted((a, b) => a - b);
    const rank = (share: number): number => sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)] ?? 0;
    return { p50: rank(0.5), p90: rank(0.9), max: sorted.at(-1) ?? 0, mean: Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) };
};

const rate = (part: number, whole: number): number => (whole === 0 ? 0 : Math.round((part / whole) * 1000) / 1000);

const countClasses = (calls: readonly RecordedCall[]) => {
    const failures = calls.flatMap((call) => (call.error === undefined ? [] : [classifyFailure(call.error)]));
    return Object.fromEntries(
        FAILURE_CLASSES.flatMap((failure) => {
            const count = failures.filter((each) => each === failure).length;
            return count === 0 ? [] : [[failure, count]];
        }),
    ) satisfies ClassCounts;
};

const toolStatsOf = (tool: string, calls: readonly RecordedCall[]): ToolStats => {
    const failed = calls.filter((call) => call.failed).length;
    return {
        tool,
        calls: calls.length,
        failed,
        failRate: rate(failed, calls.length),
        chars: distributionOf(calls.map((call) => call.chars)),
        tokens: distributionOf(calls.map((call) => call.textTokens + call.imageTokens)),
        images: calls.reduce((sum, call) => sum + call.images, 0),
        classes: countClasses(calls),
    };
};

const utcDayOf = (at: number | undefined): string | undefined => (at === undefined ? undefined : new Date(at).toISOString().slice(0, 10));

/** Counts, failure rates, failure classes and answer sizes, per tool and over the whole corpus. */
export const corpusStats = (calls: readonly RecordedCall[]): CorpusStats => {
    const byTool = Map.groupBy(calls, (call) => `${call.server}.${call.tool}`);
    const failed = calls.filter((call) => call.failed).length;
    const classes = countClasses(calls);
    const stamps = calls.flatMap((call) => (call.at === undefined ? [] : [call.at]));
    return {
        sessions: new Set(calls.map((call) => call.file)).size,
        calls: calls.length,
        failed,
        failRate: rate(failed, calls.length),
        from: utcDayOf(stamps.length === 0 ? undefined : Math.min(...stamps)),
        to: utcDayOf(stamps.length === 0 ? undefined : Math.max(...stamps)),
        perTool: [...byTool].map(([tool, group]) => toolStatsOf(tool, group)).toSorted((a, b) => b.calls - a.calls),
        classes: FAILURE_CLASSES.flatMap((failure) => {
            const count = classes[failure] ?? 0;
            return count === 0 ? [] : [{ failure, count, share: rate(count, failed), meaning: FAILURE_MEANING[failure] }];
        }).toSorted((a, b) => b.count - a.count),
    };
};
