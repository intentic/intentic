import { z } from "zod";
import type { RpcMessage } from "../../../agent/tools/turn-mounts.js";
import type { McpToolSchema } from "../browser-router.js";
import { COVER_CHECKED, coveredMessage, hitTestCall, verdictOf } from "./covered-click.js";
import {
    answeredError,
    answerText,
    inlineYaml,
    type PageHeader,
    pageHeaderOf,
    readBackendFile,
    saveSnapshot,
    sectionOf,
    snapshotLink,
    withInlineYaml,
    withoutBackendChanges,
    withText,
    withTextBlock,
} from "./page-answers.js";
import { changeLines, type PageState } from "./snapshot-changes.js";
import { type ParsedSnapshot, parseSnapshot } from "./snapshot-tree.js";
import { FULL_BUDGET, snapshotView, type SnapshotAsk, withSnapshotFile } from "./snapshot-views.js";

// What the router reads off the page around a call, kept out of browser-router.ts: a browser_snapshot cut to what was
// asked (snapshot-views.ts), an action answered with what it changed (snapshot-changes.ts), and a pointer action on a
// covered element refused at once (covered-click.ts). One per router, so per turn: it holds the last snapshot it saw of
// each owner's tabs, which is what the next action is compared with.

type CallParams = NonNullable<RpcMessage["params"]>;
type Send = (params: CallParams, signal?: AbortSignal) => Promise<RpcMessage>;

// How long the router waits on its own reads before going on without them: a hit test takes ~1 s at most on a page that
// answers, and a page whose main thread is stuck answers neither it nor the action, which keeps its own timeout.
const HIT_TEST_DEADLINE_MS = 4_000;
const OWN_SNAPSHOT_DEADLINE_MS = 10_000;

// Actions whose answer gains a Changes section. Upstream writes a snapshot for most of them; for a plain type, a form
// fill, a key other than Enter and a dialog answer it writes none, and the router takes one.
const CHANGING = new Set([
    "browser_click",
    "browser_type",
    "browser_fill_form",
    "browser_select_option",
    "browser_press_key",
    "browser_hover",
    "browser_navigate",
    "browser_navigate_back",
    "browser_navigate_forward",
    "browser_reload",
    "browser_drag",
    "browser_drop",
    "browser_file_upload",
    "browser_handle_dialog",
    "browser_mouse_click_xy",
    "browser_mouse_drag_xy",
]);

const SNAPSHOT_TOOL = "browser_snapshot";

const SnapshotArgsSchema = z.looseObject({
    mode: z.enum(["full", "interactive"]).optional(),
    query: z.string().min(1).optional(),
    maxChars: z.number().int().positive().optional(),
    target: z.string().optional(),
    depth: z.number().optional(),
    filename: z.string().optional(),
});

interface OwnerPages {
    tabs: number;
    current: number;
    readonly byTab: Map<number, PageState>;
}

interface Remembered {
    readonly before: PageState | undefined;
    readonly after: PageState;
    readonly tabNote: string | undefined;
}

const tabNoteOf = (pages: OwnerPages, header: PageHeader): string | undefined => {
    if (header.tabs > pages.tabs) {
        return `A new tab opened: tab ${header.current} of ${header.tabs} is current.`;
    }
    return header.tabs < pages.tabs ? `A tab closed: tab ${header.current} of ${header.tabs} is current.` : undefined;
};

// The last whole snapshot the router saw of each owner's tabs, by tab index.
const createPageMemory = () => {
    const owners = new Map<string, OwnerPages>();
    return {
        // The tab's new state remembered, answering what it was and what changed in the tab list.
        remember: (owner: string, header: PageHeader, yaml: string, parsed?: ParsedSnapshot): Remembered => {
            const pages = owners.get(owner) ?? { tabs: 1, current: 0, byTab: new Map<number, PageState>() };
            owners.set(owner, pages);
            const tabNote = tabNoteOf(pages, header);
            if (header.tabs !== pages.tabs) {
                // Indices moved: no earlier snapshot is known to belong to the tab now at any index.
                pages.byTab.clear();
                pages.tabs = header.tabs;
            }
            pages.current = header.current;
            const before = pages.byTab.get(header.current);
            const after: PageState = { url: header.url, title: header.title, snapshot: parsed ?? parseSnapshot(yaml) };
            pages.byTab.set(header.current, after);
            return { before, after, tabNote };
        },
        current: (owner: string): PageState | undefined => {
            const pages = owners.get(owner);
            return pages?.byTab.get(pages.current);
        },
        forget: (owner: string): void => {
            owners.delete(owner);
        },
    };
};

interface Feedback {
    readonly memory: ReturnType<typeof createPageMemory>;
    readonly outputDir: string | undefined;
}

export interface PageFeedback {
    /**
     * Sends one call on through `sendOn` (the call as the model meant it) and answers with what the router adds; `backend`
     * reaches the same backend for the router's own reads.
     */
    readonly send: (owner: string, params: CallParams, sendOn: Send, backend: Send) => Promise<RpcMessage>;
}

const refusal = (text: string): RpcMessage => ({ jsonrpc: "2.0", result: { content: [{ type: "text", text: `### Error\n${text}` }], isError: true } });

// A browser_snapshot: the backend takes the whole tree, and the router cuts it as asked.
const snapshotCall = async (feedback: Feedback, owner: string, params: CallParams, sendOn: Send): Promise<RpcMessage> => {
    const parsed = SnapshotArgsSchema.safeParse(params["arguments"] ?? {});
    if (!parsed.success) {
        return refusal(`browser_snapshot: ${parsed.error.issues.map((issue) => `\`${issue.path.join(".")}\` ${issue.message}`).join("; ")}`);
    }
    const { mode, query, maxChars, ...rest } = parsed.data;
    const answer = await sendOn({ ...params, arguments: rest });
    const text = answerText(answer);
    const yaml = text === undefined ? undefined : inlineYaml(text);
    if (text === undefined || yaml === undefined || rest.filename !== undefined) {
        return answer;
    }
    const header = pageHeaderOf(text);
    const ask: SnapshotAsk = { mode, query, maxChars };
    const remembers = header !== undefined && rest.target === undefined && rest.depth === undefined;
    const needsParse =
        remembers ||
        ask.query !== undefined ||
        ask.maxChars !== undefined ||
        ask.mode === "interactive" ||
        (ask.mode === undefined && yaml.length > FULL_BUDGET);
    const snapshot = needsParse ? parseSnapshot(yaml) : undefined;
    // Only the whole page is what the next action is compared with, never a subtree or a shallow cut.
    if (remembers && snapshot !== undefined) {
        feedback.memory.remember(owner, header, yaml, snapshot);
    }
    const view = snapshotView(yaml, ask, undefined, snapshot);
    if (view.note === undefined) {
        return view.yaml === yaml ? answer : withText(answer, withInlineYaml(text, view.yaml, undefined));
    }
    const saved = await saveSnapshot(feedback.outputDir, yaml);
    const note = saved === undefined ? view.note : withSnapshotFile(view.note, saved);
    return withText(answer, withInlineYaml(text, view.yaml, note));
};

interface AfterAction {
    readonly text: string;
    readonly yaml: string;
    readonly file: string | undefined;
}

// The snapshot an action left: the file upstream wrote, or one the router takes when upstream took none.
const afterAction = async (feedback: Feedback, text: string, backend: Send): Promise<AfterAction | undefined> => {
    const link = snapshotLink(text);
    if (link !== undefined) {
        const read = await readBackendFile(link, feedback.outputDir);
        return read === undefined ? undefined : { text, yaml: read.text, file: read.path };
    }
    const own = await backend({ name: SNAPSHOT_TOOL, arguments: {} }, AbortSignal.timeout(OWN_SNAPSHOT_DEADLINE_MS));
    const ownText = answerText(own);
    const yaml = ownText === undefined || answeredError(own) ? undefined : inlineYaml(ownText);
    return ownText === undefined || yaml === undefined ? undefined : { text: ownText, yaml, file: await saveSnapshot(feedback.outputDir, yaml) };
};

const withChanges = async (feedback: Feedback, owner: string, answer: RpcMessage, backend: Send): Promise<RpcMessage> => {
    const text = answerText(answer);
    // A dialog the page opened holds every other call; the answer already says how to handle it.
    if (text === undefined || sectionOf(text, "Modal state") !== undefined) {
        return answer;
    }
    const read = await afterAction(feedback, text, backend);
    const header = read === undefined ? undefined : pageHeaderOf(read.text);
    if (read === undefined || header === undefined) {
        return answer;
    }
    const { before, after, tabNote } = feedback.memory.remember(owner, header, read.yaml);
    return withTextBlock(withoutBackendChanges(answer, text), ["### Changes", ...changeLines({ before, after, tabNote, fullFile: read.file })].join("\n"));
};

// Another call that left a snapshot (a tab opened or picked, a text waited for): remembered, so the next action is
// compared with the page as it stood after it rather than before.
const rememberQuietly = async (feedback: Feedback, owner: string, answer: RpcMessage): Promise<void> => {
    const text = answerText(answer);
    const link = text === undefined ? undefined : snapshotLink(text);
    const header = text === undefined ? undefined : pageHeaderOf(text);
    const read = link === undefined ? undefined : await readBackendFile(link, feedback.outputDir);
    if (read !== undefined && header !== undefined) {
        feedback.memory.remember(owner, header, read.text);
    }
};

const TargetsSchema = z.looseObject({ element: z.string().optional().catch(undefined) });
const TargetSchema = z.string().min(1).optional().catch(undefined);

// A pointer action's targets hit-tested first; the refusal when one is covered.
const coveredRefusal = async (feedback: Feedback, owner: string, params: CallParams, backend: Send): Promise<RpcMessage | undefined> => {
    const args = TargetsSchema.catch({ element: undefined }).parse(params["arguments"] ?? {});
    for (const key of COVER_CHECKED.get(String(params["name"])) ?? []) {
        const target = TargetSchema.parse(args[key]);
        const verdict = target === undefined ? undefined : verdictOf(await backend(hitTestCall(target, args.element), AbortSignal.timeout(HIT_TEST_DEADLINE_MS)));
        if (target !== undefined && verdict?.state === "covered") {
            return refusal(coveredMessage(target, verdict, feedback.memory.current(owner)?.snapshot));
        }
    }
    return undefined;
};

export const createPageFeedback = (outputDir: string | undefined): PageFeedback => {
    const feedback: Feedback = { memory: createPageMemory(), outputDir };
    return {
        send: async (owner, params, sendOn, backend) => {
            const name = String(params["name"]);
            if (name === SNAPSHOT_TOOL) {
                return snapshotCall(feedback, owner, params, sendOn);
            }
            if (name === "browser_close") {
                feedback.memory.forget(owner);
            }
            const covered = COVER_CHECKED.has(name) ? await coveredRefusal(feedback, owner, params, backend) : undefined;
            if (covered !== undefined) {
                return covered;
            }
            const answer = await sendOn(params);
            if (answeredError(answer)) {
                return answer;
            }
            if (CHANGING.has(name)) {
                return withChanges(feedback, owner, answer, backend);
            }
            await rememberQuietly(feedback, owner, answer);
            return answer;
        },
    };
};

// ---- what the model is told ----------------------------------------------------------------------------------------

const SNAPSHOT_PROPERTIES = {
    mode: {
        type: "string",
        enum: ["full", "interactive"],
        description:
            '"interactive": only what can be acted on (controls with refs, names and values), flattened under headings, dialogs, ' +
            'forms and frames. "full": the whole tree, however long. Left out, a snapshot past 30,000 characters comes back in its ' +
            "interactive form with a note.",
    },
    query: {
        type: "string",
        description:
            "Only lines containing this text (case-insensitive; `a|b` for either), each under its ancestors. Cheaper than a whole " +
            "snapshot when you know what you are looking for.",
    },
    maxChars: { type: "number", description: "Cut the answer at about this many characters, with a note saying how to narrow it." },
};

// What every action answers, said once here rather than on each of the sixteen (2026-12-19: ~250 characters on each, on
// both browser servers, before the two became one); the turn's prompt says it too.
const SNAPSHOT_NOTE =
    "Every action (click, type, key, navigation and the rest) answers with a Changes section: what appeared, went or " +
    "changed on the page, by ref, or that nothing did, with the full snapshot in a linked file; so a new snapshot after " +
    "each is rarely needed. A click, hover or drag on an element something covers (a dialog, a cookie banner, an " +
    "overlay) fails within about a second naming the cover.";

const ObjectSchema = z.looseObject({ type: z.string().exactOptional(), properties: z.record(z.string(), z.unknown()).exactOptional() });
const DescribedSchema = z.looseObject({ description: z.string() });

const described = (tool: McpToolSchema, note: string): McpToolSchema => {
    const upstream = DescribedSchema.safeParse(tool).data?.description;
    return { ...tool, description: upstream === undefined || upstream === "" ? note : `${upstream}\n\n${note}` };
};

/** The listed tools as the router serves them: browser_snapshot with its own options and the note on what every action answers. */
export const withPageFeedbackSchemas = (tools: readonly McpToolSchema[]): McpToolSchema[] =>
    tools.map((tool) => {
        if (tool.name !== SNAPSHOT_TOOL) {
            return tool;
        }
        const schema = ObjectSchema.safeParse(tool.inputSchema).data ?? { type: "object" };
        return { ...described(tool, SNAPSHOT_NOTE), inputSchema: { ...schema, properties: { ...schema.properties, ...SNAPSHOT_PROPERTIES } } };
    });
