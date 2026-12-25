import { presentationDigest } from "@intentic/api-contract/ingress";
import { memoryPresentationStore } from "./presentation-store.testing.js";
import type { HeldPresentation } from "./presentation-store.js";
import type { PresentationAnswer } from "../platform-client.js";
import { createPresentationMirror } from "./presentation-mirror.js";

/* The sandbox keeps a copy of its name and logo so a client that reaches it while the platform is down still shows them.
 * Only the platform's own answer changes the copy; a platform that is down, refuses or says something unreadable leaves
 * it, and an announce whose digest matches the copy's asks nothing. */

const logo = "data:image/webp;base64,AA==";
const NOW = new Date("2026-11-09T12:00:00.000Z");
const EARLIER = "2026-11-08T09:00:00.000Z";

// The platform as the mirror sees it: each ask takes the next answer off `answers` (undefined is no news: unreachable,
// a refusal, a body that is not one), and every ask is counted.
const platform = (...answers: (PresentationAnswer | undefined)[]) => {
    let asked = 0;
    return {
        ask: async (): Promise<PresentationAnswer | undefined> => {
            asked += 1;
            return answers.shift();
        },
        asked: () => asked,
    };
};

const logger = { warn: jest.fn() };

const mirrorOver = (held: HeldPresentation | undefined, ...answers: (PresentationAnswer | undefined)[]) => {
    const store = memoryPresentationStore(held);
    const fake = platform(...answers);
    const mirror = createPresentationMirror({ store, ask: fake.ask, logger, now: () => NOW });
    return { mirror, store, asked: fake.asked };
};

const heard = { name: "radarsu-intentic", image: logo, digest: "02b432befa9d920e3ee21b6ef5d0a5e6", at: EARLIER };

describe("an announce's digest", () => {
    it("asks the platform when it differs, and keeps the answer with its digest and when it was heard", async () => {
        const { mirror, store, asked } = mirrorOver(heard, { name: "renamed", digest: "aaaa" });
        await mirror.announced("aaaa");
        expect(asked()).toBe(1);
        expect(await store.read()).toEqual({ name: "renamed", digest: "aaaa", at: NOW.toISOString() });
    });

    it("keeps the copy when the platform cannot be reached or refuses", async () => {
        const { mirror, store, asked } = mirrorOver(heard, undefined);
        await mirror.announced("bbbb");
        expect(asked()).toBe(1);
        expect(await store.read()).toEqual(heard);
    });

    it("removes the copy on the platform's own answer that there is no name and no logo", async () => {
        const { mirror, store } = mirrorOver(heard, { name: "", image: "", digest: "cccc" });
        await mirror.announced("cccc");
        expect(await store.read()).toBeUndefined();
    });

});

describe("a refresh", () => {
    it("answers the copy held, unrefreshed, when the platform cannot be reached", async () => {
        const { mirror } = mirrorOver(heard, undefined);
        expect(await mirror.refresh()).toEqual({ presentation: heard, refreshed: false });
    });

});

describe("an adoption the platform took", () => {
    it("keeps the name and logo it sent, digested so the announce after it asks nothing when the row took them", async () => {
        const { mirror, store, asked } = mirrorOver(undefined);
        await mirror.adopted({ name: "radarsu-intentic", image: logo });
        const digest = await presentationDigest("radarsu-intentic", logo);
        expect(await store.read()).toEqual({ name: "radarsu-intentic", image: logo, digest, at: NOW.toISOString() });
        await mirror.announced(digest);
        expect(asked()).toBe(0);
    });
});

