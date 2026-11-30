import type { BrowserViewClientMessage, InspectedElement, PictureRect, PictureSize } from "@intentic/sandbox-contract/browser-wire";
import { z } from "zod";
import type { ScreencastMessage } from "../../../models/browsers/useScreencast";

// Point mode's questions on the live view's socket (useBrowserView), each answered under the id it was asked with: the
// element at a point of the picture (`inspect` → `inspected`) and a still of part of it (`capture` → `captured`). An
// answer that never comes (the socket dropped, a sandbox too old to know the question) settles as undefined after a
// while, so a hover or a pick never waits for good.

const RectSchema = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });
const SizeSchema = z.object({ width: z.number(), height: z.number() });

// Read as the daemon's word rather than trusted, as every message on this socket is.
const InspectedSchema = z.object({
    type: z.literal(`inspected`),
    id: z.number(),
    url: z.string(),
    title: z.string(),
    viewport: SizeSchema,
    element: z
        .object({
            tag: z.string(),
            role: z.string().optional(),
            name: z.string().optional(),
            text: z.string().optional(),
            selector: z.string(),
            locator: z.string(),
            bounds: RectSchema,
            frame: z.string().optional(),
        })
        .optional(),
});
const CapturedSchema = z.object({ type: z.literal(`captured`), id: z.number(), mime: z.string().optional(), data: z.string().optional() });
const AnswerSchema = z.discriminatedUnion(`type`, [InspectedSchema, CapturedSchema]);

export interface Inspection {
    readonly url: string;
    readonly title: string;
    readonly viewport: PictureSize;
    readonly element: InspectedElement | undefined;
}

// How long an answer is waited for: a hover's reading takes milliseconds, a still a few hundred.
const INSPECT_MS = 4_000;
const CAPTURE_MS = 10_000;

// The questions, as the view hands them to its pane.
export interface PointQuestions {
    readonly inspect: (x: number, y: number, picture: PictureSize) => Promise<Inspection | undefined>;
    readonly capture: (rect: PictureRect, picture: PictureSize) => Promise<Blob | undefined>;
}

export interface ViewAsks {
    readonly view: PointQuestions;
    // A message off the socket: whether it was an answer to one of these.
    readonly answer: (message: ScreencastMessage) => boolean;
    // Every question still open settles as unanswered: the socket it was asked on is gone.
    readonly cancel: () => void;
}

// The image a `captured` carries, as bytes the editor can draw.
const blobOf = (mime: string, data: string): Blob => {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
    }
    return new Blob([bytes], { type: mime });
};

export const viewAsks = (send: (message: BrowserViewClientMessage) => void): ViewAsks => {
    let next = 0;
    const waiting = new Map<
        number,
        { readonly settle: (answer: z.infer<typeof AnswerSchema> | undefined) => void; readonly timer: ReturnType<typeof setTimeout> }
    >();
    const ask = (build: (id: number) => BrowserViewClientMessage, ms: number): Promise<z.infer<typeof AnswerSchema> | undefined> =>
        new Promise((resolve) => {
            next += 1;
            const id = next;
            const timer = setTimeout(() => {
                waiting.delete(id);
                resolve(undefined);
            }, ms);
            waiting.set(id, { settle: resolve, timer });
            send(build(id));
        });
    return {
        view: {
            inspect: async (x, y, picture) => {
                const answer = await ask((id) => ({ type: `inspect`, id, x, y, picture }), INSPECT_MS);
                return answer?.type === `inspected`
                    ? { url: answer.url, title: answer.title, viewport: answer.viewport, element: answer.element }
                    : undefined;
            },
            capture: async (rect, picture) => {
                const answer = await ask((id) => ({ type: `capture`, id, rect, picture }), CAPTURE_MS);
                return answer?.type === `captured` && answer.mime !== undefined && answer.data !== undefined
                    ? blobOf(answer.mime, answer.data)
                    : undefined;
            },
        },
        answer: (message) => {
            const parsed = AnswerSchema.safeParse(message);
            const open = parsed.success ? waiting.get(parsed.data.id) : undefined;
            if (!parsed.success || open === undefined) {
                return parsed.success;
            }
            waiting.delete(parsed.data.id);
            clearTimeout(open.timer);
            open.settle(parsed.data);
            return true;
        },
        cancel: () => {
            for (const open of waiting.values()) {
                clearTimeout(open.timer);
                open.settle(undefined);
            }
            waiting.clear();
        },
    };
};
