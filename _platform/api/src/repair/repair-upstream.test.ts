import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { callRepairModel, listed } from "./repair-upstream.js";

describe(`a Repair turn's walk over models and keys`, () => {
    it(`leaves a silent model for the next after one timeout, not one per key`, async () => {
        jest.useFakeTimers();
        try {
            const attempts: string[] = [];
            const fetchFn = jest.fn((_url: string | URL | Request, init?: RequestInit) => {
                const { model } = JSON.parse(String(init?.body)) as { model: string };
                attempts.push(model);
                // Silence, not a refusal: a model that hangs hangs on every key.
                return model === `flash` ? new Promise<Response>(() => {}) : Promise.resolve(new Response(`{}`, { status: 200 }));
            });
            const pending = callRepairModel(fetchFn as unknown as typeof fetch, {
                url: `https://upstream.test/chat/completions`,
                keys: [`k1`, `k2`],
                models: [`flash`, `lite`],
                body: (model) => JSON.stringify({ model }),
            });

            await advanceTimersByTimeAsync(20_000);

            expect((await pending)?.status).toBe(200);
            expect(attempts).toEqual([`flash`, `lite`]);
        } finally {
            jest.useRealTimers();
        }
    });

    it(`answers nothing when no model said anything`, async () => {
        jest.useFakeTimers();
        try {
            const pending = callRepairModel(jest.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch, {
                url: `https://upstream.test/chat/completions`,
                keys: [`k1`],
                models: [`flash`],
                body: () => `{}`,
            });

            await advanceTimersByTimeAsync(20_000);

            expect(await pending).toBeUndefined();
        } finally {
            jest.useRealTimers();
        }
    });
});

describe(`a list setting`, () => {
    // A compose or `export` value never passes a dotenv parser, so a pasted note stays on it.
    it(`reads a pasted note as nothing, and keeps the key it was glued to`, () => {
        expect(listed(`# comma-separated keys`)).toEqual([]);
        expect(listed(`k1   # comma-separated keys`)).toEqual([`k1`]);
        expect(listed(` k1, k2 ,,k3`)).toEqual([`k1`, `k2`, `k3`]);
    });
});
