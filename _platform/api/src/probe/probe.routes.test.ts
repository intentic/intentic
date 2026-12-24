import { probeRoutes } from "./probe.routes.js";

const ping = async (): Promise<void> => undefined;

// ICO's header: reserved 0, type 1 (icon), then the image count.
test("GET /favicon.ico answers an ICO of three sizes, cacheable, with no session", async () => {
    const res = await probeRoutes({ ping, build: `unreleased` }).request(`/favicon.ico`);
    expect(res.status).toBe(200);
    expect(res.headers.get(`content-type`)).toBe(`image/x-icon`);
    expect(res.headers.get(`cache-control`)).toContain(`public`);
    const bytes = Buffer.from(await res.arrayBuffer());
    expect([bytes.readUInt16LE(0), bytes.readUInt16LE(2), bytes.readUInt16LE(4)]).toEqual([0, 1, 3]);
});

test("GET /health reads the database and says ok with the image's build, or 503 with why when it cannot", async () => {
    expect(await (await probeRoutes({ ping, build: `turbo-0123abcd` }).request(`/health`)).json()).toEqual({ status: `ok`, build: `turbo-0123abcd` });
    const down = async (): Promise<void> => {
        throw new Error(`connection refused`);
    };
    const res = await probeRoutes({ ping: down, build: `turbo-0123abcd` }).request(`/health`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: `error`, message: `connection refused` });
});

test("GET /health asked by many at once reads the database once", async () => {
    let reads = 0;
    const app = probeRoutes({
        ping: async () => {
            reads += 1;
        },
        build: `unreleased`,
    });
    const answers = await Promise.all(Array.from({ length: 200 }, () => app.request(`/health`)));
    expect(answers.every((answer) => answer.status === 200)).toBe(true);
    expect(reads).toBe(1);
});
