import { appProbe, landingFor } from "./open-in-app.js";

/* A person who opens the sandbox's own address lands in the app on it, or on the copy this image carries when the app does
   not answer (2026-12-18); an API client keeps its 401. */

const config = { webOrigin: " https://app.intentic.dev , https://localhost:47145", sandbox: { publicUrl: "https://sandbox-82789f4106b4.sbx.intentic.dev" } } as const;
const unaddressed = { ...config, sandbox: { publicUrl: "" } };
const navigation = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const open = "https://app.intentic.dev/open?url=https%3A%2F%2Fsandbox-82789f4106b4.sbx.intentic.dev";

test.each([
    ["the app answers", config, navigation, { copy: true, app: true }, open],
    ["the app is down and there is a copy", config, navigation, { copy: true, app: false }, "/editor/"],
    ["the app is down and there is no copy", config, navigation, { copy: false, app: false }, open],
    ["no address to hand the app, with a copy", unaddressed, navigation, { copy: true, app: true }, "/editor/"],
    ["no address and no copy", unaddressed, navigation, { copy: false, app: true }, undefined],
    ["an API client, app down", config, "application/json", { copy: true, app: false }, undefined],
    ["no accept header", config, undefined, { copy: false, app: true }, undefined],
])("%s", async (_case, reads, accept, { copy, app }, expected) => {
    expect(await landingFor(reads, accept, { copyReady: async () => copy, probe: { answers: async () => app } })).toBe(expected);
});

test("the app is asked once for every navigation waiting, and again once its answer is old", async () => {
    let clock = 0;
    let asks = 0;
    const probe = appProbe(
        async () => {
            asks += 1;
            return false;
        },
        () => clock,
    );
    await Promise.all([probe.answers("https://app.intentic.dev"), probe.answers("https://app.intentic.dev")]);
    clock = 29_000;
    expect(await probe.answers("https://app.intentic.dev")).toBe(false);
    expect(asks).toBe(1);
    clock = 30_000;
    await probe.answers("https://app.intentic.dev");
    expect(asks).toBe(2);
});
