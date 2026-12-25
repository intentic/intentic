import { memoryPresentationStore } from "../../system/presentation/presentation-store.testing.js";
import { keepRunnerPresentation, seedRunnerPresentation } from "./runner-presentation.js";

// A runner keeps the name its parent gave it, and whose it is, in the file its machine's `ic sandbox list` reads.

const IDENTITY = { id: "omen", parentUrl: "https://sandbox-x.intentic.dev" };
const AT = () => new Date("2026-11-21T10:00:00.000Z");

test("what the parent says is kept with the parent's address and name, written only when it changed", async () => {
    const store = memoryPresentationStore();
    const say = (parentName: string) => keepRunnerPresentation(store, IDENTITY, { name: "Gaming PC", parentName }, AT);
    await say("intentic");
    await say("intentic");
    expect(await store.read()).toEqual({ name: "Gaming PC", at: "2026-11-21T10:00:00.000Z", runnerOf: { url: IDENTITY.parentUrl, name: "intentic" } });
    expect(store.writes()).toBe(1);
    await say("intentic (old)");
    expect((await store.read())?.runnerOf?.name).toBe("intentic (old)");
});

test("a first boot names the runner by its id, and a later one keeps the name its parent last gave it", async () => {
    const store = memoryPresentationStore();
    await seedRunnerPresentation(store, IDENTITY, AT);
    expect(await store.read()).toEqual({ name: "omen", at: "2026-11-21T10:00:00.000Z", runnerOf: { url: IDENTITY.parentUrl } });
    await keepRunnerPresentation(store, IDENTITY, { name: "Gaming PC", parentName: "intentic" }, AT);
    await seedRunnerPresentation(store, IDENTITY, AT);
    expect((await store.read())?.name).toBe("Gaming PC");
});
