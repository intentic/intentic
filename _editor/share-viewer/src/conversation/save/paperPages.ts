import { PAGE_BRIDGE } from "@intentic/sandbox-contract/text/pages";
import type { ConversationHost } from "../host";
import { FRAMED_DRESS } from "./dress";

// The pages the agent showed, drawn on paper: each in the sealed frame it has on screen, as tall as it says it is.

// How long a page that never says its height is given to draw itself once it has loaded.
const DRAWING_MS = 1200;

const sizeTold = (data: unknown): number | undefined => {
    const { method, params } = (data ?? {}) as { method?: unknown; params?: { height?: unknown } };
    return method === PAGE_BRIDGE.sizeChanged && typeof params?.height === `number` && Number.isFinite(params.height) ? Math.ceil(params.height) : undefined;
};

export const createPaperPages = (host: ConversationHost["page"]) => {
    const drawn: Promise<void>[] = [];
    const frameOf = (path: string, title: string, height: number | undefined): HTMLElement | undefined => {
        const src = host.src(path);
        if (src === undefined) {
            return undefined;
        }
        const frame = document.createElement(`iframe`);
        frame.setAttribute(`sandbox`, `allow-scripts`);
        frame.title = title;
        frame.style.height = `${height ?? 480}px`;
        drawn.push(
            new Promise((resolve) => {
                const onMessage = (event: MessageEvent): void => {
                    // A frame sandboxed without an origin speaks as `null`.
                    const told = event.origin === `null` && event.source !== null && event.source === frame.contentWindow ? sizeTold(event.data) : undefined;
                    if (told !== undefined) {
                        frame.style.height = `${told}px`;
                        done();
                    }
                };
                const done = (): void => {
                    window.removeEventListener(`message`, onMessage);
                    resolve();
                };
                window.addEventListener(`message`, onMessage);
                frame.addEventListener(
                    `load`,
                    () => {
                        host.loaded(frame, path, FRAMED_DRESS);
                        setTimeout(done, DRAWING_MS);
                    },
                    { once: true },
                );
            }),
        );
        frame.src = src;
        return frame;
    };
    return { frameOf, ready: (): Promise<unknown> => Promise.all(drawn) };
};
