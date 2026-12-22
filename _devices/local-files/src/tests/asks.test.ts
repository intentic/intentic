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
    it(`says what it asks, with an id, and settles when the app answers yes`, async () => {
        const { asks, said } = asking();
        const done = asks.ask({ verb: `trash`, path: `/home/me/project/old.txt` });
        expect(said).toEqual([{ event: `ask`, id: expect.any(String), verb: `trash`, path: `/home/me/project/old.txt` }]);
        expect(asks.answer({ op: `answer`, id: idOf(said[0]), ok: true })).toBe(true);
        expect(await done).toBeUndefined();
    });

    it(`settles with what it asked for, where the app has something to say`, async () => {
        const { asks, said } = asking();
        const looked = asks.ask({ verb: `browser`, body: { do: `look` } });
        expect(said).toEqual([{ event: `ask`, id: expect.any(String), verb: `browser`, body: { do: `look` } }]);
        asks.answer({ op: `answer`, id: idOf(said[0]), ok: true, body: { tabs: [] } });
        expect(await looked).toEqual({ tabs: [] });
    });

    it(`rejects with the app's own words when it could not`, async () => {
        const { asks, said } = asking();
        const done = asks.ask({ verb: `trash`, path: `/home/me/project/old.txt` });
        asks.answer({ op: `answer`, id: idOf(said[0]), ok: false, error: `The Trash is on another drive.` });
        expect(await done.catch((error: Error) => error.message)).toBe(`The Trash is on another drive.`);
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

    it(`gives each ask its own id`, () => {
        const { asks, said } = asking();
        void asks.ask({ verb: `trash`, path: `/a` }).catch(() => undefined);
        void asks.ask({ verb: `trash`, path: `/b` }).catch(() => undefined);
        asks.close();
        expect(new Set(said.map(idOf)).size).toBe(2);
    });
});
