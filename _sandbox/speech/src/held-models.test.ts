import { type ListedModel, removeListed } from "./held-models.js";
import type { ModelState, ModelStore } from "./model-store.js";

interface Named {
    readonly id: string;
}
const LISTED: readonly ListedModel<Named>[] = [
    { model: { id: "main" }, bytes: 100, use: "voice", name: "Main", languages: ["en", "fr"], always: true },
    { model: { id: "polish" }, bytes: 10, use: "voice", name: "Gosia", languages: ["pl"] },
    { model: { id: "german" }, bytes: 10, use: "voice", name: "Thorsten", languages: ["de"] },
];

const storeOf = (states: Readonly<Record<string, ModelState>>, removed: string[] = []): ModelStore<Named> => ({
    state: async ({ id }) => states[id] ?? { state: "absent" },
    ensure: async () => "",
    remove: async ({ id }) => {
        removed.push(id);
    },
});

test("one is removed unless it is unknown, came with the image, or is in use", async () => {
    const removed: string[] = [];
    const store = storeOf({ main: { state: "ready", dir: "/baked", baked: true }, polish: { state: "ready", dir: "/cache" }, german: { state: "ready", dir: "/cache" } }, removed);
    const remove = (id: string) => removeListed(store, LISTED, id, (model) => model.id === "german");
    expect(await Promise.all(["nothing", "main", "german", "polish"].map(remove))).toEqual(["unknown", "built-in", "in-use", undefined]);
    expect(removed).toEqual(["polish"]);
});
