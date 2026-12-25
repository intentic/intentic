import { APP_GONE, Asks, NO_ANSWER } from "../asks.js";
import type { ControlEvent } from "../control.js";

// The asks this process makes of the app, with the app played by the test: what goes out, and how each ask ends.

const asking = (timeoutMs?: number) => {
    const said: ControlEvent[] = [];
    return { asks: new Asks((event) => said.push(event), timeoutMs), said };
};

// The id the app would answer, read off the line the ask wrote.
const idOf = (event: ControlEvent | undefined): string => (event?.event === `ask` ? event.id : ``);

describe(`Asks`, () => {
    it(`says what it asks, with an id, and settles with what the app answers or its own words when it could not`, async () => {
        const { asks, said } = asking();
        const looked = asks.ask({ verb: `browser`, body: { do: `look` } });
        const moved = asks.ask({ verb: `trash`, path: `/a` });
        expect(said).toEqual([
            { event: `ask`, id: expect.any(String), verb: `browser`, body: { do: `look` } },
            { event: `ask`, id: expect.any(String), verb: `trash`, path: `/a` },
        ]);
        asks.answer({ op: `answer`, id: idOf(said[1]), ok: false, error: `The Trash is on another drive.` });
        asks.answer({ op: `answer`, id: idOf(said[0]), ok: true, body: { tabs: [] } });
        await expect(moved).rejects.toThrow(`The Trash is on another drive.`);
        expect(await looked).toEqual({ tabs: [] });
    });

    // An app from before asks never answers one; the window is told rather than left waiting.
    it(`ends an ask nobody answers, and drops an answer that comes after`, async () => {
        const { asks, said } = asking(10);
        expect(await asks.ask({ verb: `trash`, path: `/a` }).catch((error: Error) => error.message)).toBe(NO_ANSWER.trash);
        expect(asks.answer({ op: `answer`, id: idOf(said[0]), ok: true })).toBe(false);
        expect(asks.answer({ op: `answer`, id: `never-asked`, ok: true })).toBe(false);
    });

    it(`ends every open ask when the app lets go`, async () => {
        const { asks } = asking();
        const open = [asks.ask({ verb: `trash`, path: `/a` }), asks.ask({ verb: `trash`, path: `/b` })].map((ask) =>
            ask.catch((error: Error) => error.message),
        );
        asks.close();
        expect(await Promise.all(open)).toEqual([APP_GONE.trash, APP_GONE.trash]);
    });
});
