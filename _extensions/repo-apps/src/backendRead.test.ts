import { unstubbed } from "@intentic/testing";
import { type BackendReader, backendRead } from "./backendRead";

// A refusal the daemon answered, as the host throws it: an error carrying the HTTP status.
const answered = (status: number): Error => Object.assign(new Error(`refused`), { status });
const undeclared = new Error(`extension "intentic.repo-apps" called undeclared sandbox route GET /old`);

// Reads through a backend and an older daemon's own route, each answering its value or throwing its error.
const read = async (backend: unknown, old: unknown): Promise<{ answer: unknown; asked: string[] }> => {
    const asked: string[] = [];
    const door = (name: string, outcome: unknown) => ({
        json: async <T>(): Promise<T> => {
            asked.push(name);
            if (outcome instanceof Error) {
                throw outcome;
            }
            // SAFETY: the test's answer stands in for whatever the door would have parsed to.
            return outcome as T;
        },
    });
    const api: BackendReader = {
        backend: unstubbed<BackendReader[`backend`]>(`backend`, door(`backend`, backend)),
        sandbox: unstubbed<BackendReader[`sandbox`]>(`sandbox`, door(`old`, old)),
    };
    return { answer: await backendRead(api, `new`, `/old`).catch((error: unknown) => error), asked };
};

const [missing, fenced, broken] = [answered(404), answered(403), answered(500)];

test.each([
    [`the backend's answer`, `new graph`, undeclared, `new graph`, [`backend`]],
    [`an older daemon's own route where it has no backend`, answered(404), `old graph`, `old graph`, [`backend`, `old`]],
    [`that route where its backend host is down`, answered(503), `old graph`, `old graph`, [`backend`, `old`]],
    [`an older daemon's own refusal`, answered(404), fenced, fenced, [`backend`, `old`]],
    [`the backend's refusal when the old route is no longer granted`, missing, undeclared, missing, [`backend`, `old`]],
    [`a backend failure as it is, with nothing asked around it`, broken, `old graph`, broken, [`backend`]],
])(`it answers with %s`, async (_, backend, old, answer, asked) => {
    const got = await read(backend, old);
    expect(got.answer).toBe(answer);
    expect(got.asked).toEqual(asked);
});
