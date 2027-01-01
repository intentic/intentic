import { createVerifications, type VerificationAnswer, type VerifiedAccount } from "./verifications";

const LIN: VerifiedAccount = { provider: `gemini`, name: `lin.json` };
const ADA: VerifiedAccount = { provider: `gemini`, name: `ada.json` };

// Google as each account's owner left it, asked only when the test lets an answer through.
const google = () => {
    const waiting = new Set([LIN.name, ADA.name]);
    const asked: { readonly name: string; readonly answer: (said: VerificationAnswer) => void; readonly fail: () => void }[] = [];
    const renewed: string[] = [];
    const waits: (() => void)[] = [];
    const view = { shown: true };
    const verifications = createVerifications({
        ask: ({ name }) =>
            new Promise((resolve, reject) => {
                asked.push({ name, answer: resolve, fail: () => reject(new Error(`offline`)) });
            }),
        wanted: ({ name }) => waiting.has(name),
        cleared: async ({ name }) => void waiting.delete(name),
        renewed: async ({ name }) => void renewed.push(name),
        shown: () => view.shown,
        wait: (_ms, signal) =>
            new Promise((resolve) => {
                waits.push(resolve);
                signal?.addEventListener(`abort`, () => resolve());
            }),
    });
    return {
        verifications,
        asked,
        renewed,
        view,
        names: () => asked.map(({ name }) => name),
        settled: () => new Promise<void>((resolve) => setTimeout(resolve)),
        // Every wait between two questions is over.
        later: async () => {
            waits.splice(0).forEach((end) => end());
            await new Promise<void>((resolve) => setTimeout(resolve));
        },
    };
};

test("asks about each opened account on a return, on its own, and leaves the others as they stand", async () => {
    const { verifications, asked, renewed, names, settled } = google();
    verifications.returned();
    expect(names()).toEqual([]);

    verifications.opened(LIN);
    verifications.opened(ADA);
    expect(verifications.phaseOf(LIN)).toBe(`opened`);
    verifications.returned();
    // Focus and visibility both announce one return.
    verifications.returned();
    await settled();
    expect(names()).toEqual([LIN.name, ADA.name]);
    expect(verifications.phaseOf(LIN)).toBe(`asking`);

    // One left half done holds nothing up: the other lands while Google is still asked about it.
    asked[1]?.answer(`clear`);
    await settled();
    expect(verifications.phaseOf(LIN)).toBe(`asking`);
    asked[0]?.answer(`wanted`);
    await settled();
    expect(verifications.phaseOf(LIN)).toBe(`wanted`);
    expect(renewed).toEqual([LIN.name]);

    verifications.returned();
    await settled();
    expect(names()).toEqual([LIN.name, ADA.name, LIN.name]);
});

test("goes on asking in view without a word on the row, and stops out of view until the next return", async () => {
    const { verifications, asked, renewed, names, view, settled, later } = google();
    verifications.opened(LIN);
    await later();
    asked[0]?.answer(`wanted`);
    await settled();
    // The reader has not come back yet: the page they were sent to is what the row still names.
    expect({ asked: names(), phase: verifications.phaseOf(LIN), renewed }).toEqual({ asked: [LIN.name], phase: `opened`, renewed: [] });

    view.shown = false;
    await later();
    await later();
    verifications.returned();
    expect(names()).toEqual([LIN.name]);

    view.shown = true;
    verifications.returned();
    await settled();
    asked[1]?.fail();
    await settled();
    expect(verifications.phaseOf(LIN)).toBe(`unanswered`);
    await later();
    asked[2]?.answer(`wanted`);
    await settled();
    expect(verifications.phaseOf(LIN)).toBe(`wanted`);
    expect(renewed).toEqual([LIN.name]);
    await later();
    asked[3]?.answer(`wanted`);
    await settled();
    // Subsequent background polls after one return do not re-fetch the row for each wanted answer.
    expect(renewed).toEqual([LIN.name]);
    await later();
    asked[4]?.answer(`clear`);
    await settled();
    await later();
    expect(names()).toHaveLength(5);
});

test("a page opened again starts over, and an answer to the question before it is not said", async () => {
    const { verifications, asked, settled } = google();
    verifications.opened(LIN);
    verifications.returned();
    await settled();
    verifications.opened(LIN);
    asked[0]?.answer(`wanted`);
    await settled();
    expect(verifications.phaseOf(LIN)).toBe(`opened`);
});

test("a finished account is said until its reader leaves the list, one still waited on past it", async () => {
    const { verifications, asked, settled } = google();
    verifications.opened(LIN);
    verifications.opened(ADA);
    verifications.returned();
    await settled();
    asked[0]?.answer(`clear`);
    await settled();
    // Still held, which is what has its row say it is verified.
    expect(verifications.phaseOf(LIN)).toBe(`asking`);

    verifications.forgetFinished(`gemini`);
    expect({ lin: verifications.phaseOf(LIN), ada: verifications.phaseOf(ADA) }).toEqual({ lin: undefined, ada: `asking` });
});

test("lets go of a page nobody came back from, so its row offers it as at first", async () => {
    const clock = jest.spyOn(Date, `now`);
    try {
        const { verifications, names } = google();
        clock.mockReturnValue(1_000);
        verifications.opened(LIN);
        clock.mockReturnValue(1_000 + 60 * 60_000);
        verifications.returned();
        expect({ phase: verifications.phaseOf(LIN), asked: names() }).toEqual({ phase: undefined, asked: [] });
    } finally {
        clock.mockRestore();
    }
});
