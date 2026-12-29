/// <reference lib="webworker" />
import { bergamot, type Parts, type Translate, type Words } from "./bergamot";

/* What translates, in a thread of its own: it takes a second at a time and hundreds of megabytes, and ending the worker is how
   the memory comes back. It is begun with what it runs on, and then given words. */

export type Told = { readonly parts: Parts } | { readonly texts: readonly Words[] };
export type Said = { readonly made: readonly string[] } | { readonly failed: string };

declare const self: DedicatedWorkerGlobalScope;

let translate: Promise<Translate> | undefined;
self.addEventListener(`message`, async ({ data }: MessageEvent<Told>) => {
    if (`parts` in data) {
        translate = bergamot(data.parts);
        // Said with the first words that wait for it.
        translate.catch(() => undefined);
        return;
    }
    try {
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's own, which takes no origin
        self.postMessage({ made: (await translate)?.(data.texts) ?? [] } satisfies Said);
    } catch (error) {
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's own, which takes no origin
        self.postMessage({ failed: String(error) } satisfies Said);
    }
});
