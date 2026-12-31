import { readFile, writeFile, mkdir } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { isRecord } from "@intentic/base/escape";
import { z } from "zod";
import type { RpcMessage } from "../../../agent/tools/turn-mounts.js";

// What the router reads back out of a @playwright/mcp answer (playwright-core 1.67 Response.serialize): markdown
// sections under `### Title`, the page's address and title under `### Page`, every tab under `### Open tabs` when there is
// more than one, and the snapshot under `### Snapshot r<n>`, either inline in a ```yaml fence or as `- [Snapshot](path)`, a
// file the backend wrote with its path relative to its working directory, which is this daemon's (the backend inherits it).

const TextAnswerSchema = z.looseObject({ content: z.array(z.looseObject({ type: z.string(), text: z.string().exactOptional() })) });

interface ContentBlock {
    readonly type: string;
    readonly text?: string | undefined;
}

const isContentBlock = <T>(block: T): block is Extract<T, ContentBlock> => {
    if (!isRecord(block)) {
        return false;
    }
    return typeof block["type"] === "string" && (block["text"] === undefined || typeof block["text"] === "string");
};

/** The answer's text blocks joined, or undefined for an answer with none (a JSON-RPC error). */
export const answerText = (answer: RpcMessage): string | undefined => {
    const result = answer.result;
    if (!isRecord(result) || !Array.isArray(result["content"])) {
        return undefined;
    }
    const parts: string[] = [];
    for (const block of result["content"]) {
        if (!isContentBlock(block)) {
            return undefined;
        }
        if (block.type === "text") {
            parts.push(block.text ?? "");
        }
    }
    return parts.join("\n");
};

/** Whether the backend answered with a failure. */
export const answeredError = (answer: RpcMessage): boolean =>
    answer.error !== undefined || (isRecord(answer.result) && answer.result["isError"] === true);

/** The text under `### title`, up to the next section, or undefined when the answer has no such section. */
export const sectionOf = (text: string, title: string): string | undefined => {
    const heading = `### ${title}\n`;
    const start = text.startsWith(heading) ? 0 : text.indexOf(`\n${heading}`);
    if (start === -1) {
        return undefined;
    }
    const body = text.slice(start + (start === 0 ? 0 : 1) + heading.length);
    const end = body.search(/\n### /u);
    return end === -1 ? body : body.slice(0, end);
};

// Numbered since 1.67, and plain in an answer that counts no revisions.
const SNAPSHOT_TITLE = /^### (Snapshot(?: r\d+)?)$/mu;
const snapshotSection = (text: string): string => {
    const title = SNAPSHOT_TITLE.exec(text)?.[1];
    return title === undefined ? "" : (sectionOf(text, title) ?? "");
};

const YAML_FENCE = /```yaml\n([\s\S]*?)\n```/u;
const SNAPSHOT_LINK = /^- \[Snapshot\]\(([^)]+)\)/mu;

/** The snapshot printed inline in an answer, if it carries one. */
export const inlineYaml = (text: string): string | undefined => YAML_FENCE.exec(snapshotSection(text))?.[1];

/** The answer's text with its inline snapshot replaced, and `note` said above it. */
export const withInlineYaml = (text: string, yaml: string, note: string | undefined): string =>
    text.replace(YAML_FENCE, () => `${note === undefined ? "" : `${note}\n`}\`\`\`yaml\n${yaml}\n\`\`\``);

/** The file an answer's snapshot was written to, as the backend printed it. */
export const snapshotLink = (text: string): string | undefined => SNAPSHOT_LINK.exec(snapshotSection(text))?.[1];

const BACKEND_CHANGES = /(?:^|\n)### Snapshot changes since r\d+\n[\s\S]*?(?=\n### |$)/u;

/** The answer without the backend's own diff of the page, for one that is told what changed in the router's words. */
export const withoutBackendChanges = (answer: RpcMessage, precomputedText?: string): RpcMessage => {
    const text = precomputedText ?? answerText(answer);
    return text === undefined || !BACKEND_CHANGES.test(text) ? answer : withText(answer, text.replace(BACKEND_CHANGES, ""));
};

/** The absolute path of a file the backend printed, tried against its working directory and then the output directory. */
export const readBackendFile = async (link: string, outputDir: string | undefined): Promise<{ readonly path: string; readonly text: string } | undefined> => {
    const candidates = isAbsolute(link) ? [link] : [resolve(process.cwd(), link), ...(outputDir === undefined ? [] : [join(outputDir, basename(link))])];
    for (const path of candidates) {
        // a candidate that cannot be read is the wrong guess at where the file is; the next is tried.
        const text = await readFile(path, "utf8").catch(() => undefined);
        if (text !== undefined) {
            return { path, text };
        }
    }
    return undefined;
};

/** Writes a snapshot the router holds to the output directory, answering its path; undefined when there is none or it failed. */
export const saveSnapshot = async (outputDir: string | undefined, yaml: string): Promise<string | undefined> => {
    if (outputDir === undefined) {
        return undefined;
    }
    const path = join(outputDir, `page-${new Date().toISOString().replaceAll(":", "-").replace(".", "-")}-${Math.random().toString(36).slice(2, 6)}.yml`);
    return (
        mkdir(outputDir, { recursive: true })
            .then(() => writeFile(path, yaml, "utf8"))
            .then(() => path)
            // a snapshot that could not be saved leaves the note without a path; the answer is in hand.
            .catch(() => undefined)
    );
};

export interface PageHeader {
    readonly url: string;
    readonly title: string;
    // Every tab, by index; one entry when the answer listed none.
    readonly tabs: number;
    readonly current: number;
}

const TAB_LINE = /^- (\d+):( \(current\))? \[/u;

/** The page an answer describes, or undefined when it carries no `### Page` section. */
export const pageHeaderOf = (text: string): PageHeader | undefined => {
    const page = sectionOf(text, "Page");
    if (page === undefined) {
        return undefined;
    }
    const url = /^- Page URL: (.*)$/mu.exec(page)?.[1] ?? "";
    const title = /^- Page Title: (.*)$/mu.exec(page)?.[1] ?? "";
    const tabLines = (sectionOf(text, "Open tabs") ?? "").split("\n").map((line) => TAB_LINE.exec(line));
    const listed = tabLines.filter((match) => match !== null);
    const current = listed.find((match) => match[2] !== undefined)?.[1];
    return { url, title, tabs: Math.max(1, listed.length), current: current === undefined ? 0 : Number(current) };
};

/** The answer with one more text block. */
export const withTextBlock = (answer: RpcMessage, text: string): RpcMessage => {
    const parsed = TextAnswerSchema.safeParse(answer.result);
    return parsed.success ? { ...answer, result: { ...parsed.data, content: [...parsed.data.content, { type: "text", text }] } } : answer;
};

/** The answer with its text blocks replaced by one, images and the rest kept. */
export const withText = (answer: RpcMessage, text: string): RpcMessage => {
    const parsed = TextAnswerSchema.safeParse(answer.result);
    if (!parsed.success) {
        return answer;
    }
    const others = parsed.data.content.filter((block) => block.type !== "text");
    return { ...answer, result: { ...parsed.data, content: [{ type: "text", text }, ...others] } };
};
