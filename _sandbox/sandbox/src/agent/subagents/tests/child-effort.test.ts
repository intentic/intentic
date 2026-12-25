import type { Services } from "../../../composition.js";
import { withChildEffort } from "../spawn-catalog.js";

// Left to the runtime's default, every child of 2026-11-24 ran at medium while its parent ran at extra-high.

// SAFETY: the proxy answers every provider key withChildEffort may read, with the one method it calls.
const catalogs = (models: () => Promise<unknown>): Pick<Services, "providerCatalogs"> => ({ providerCatalogs: new Proxy({} as Services["providerCatalogs"], { get: () => ({ models }) }) });
const offering = (efforts?: string[]) => async () => ({ models: [{ id: "opus", label: "opus", ...(efforts === undefined ? {} : { efforts }) }] });

test.each([
    ["its model offers extra-high", offering(["low", "xhigh", "max"]), undefined, "xhigh"],
    ["the spawn names one", offering(["low", "xhigh"]), "low", "low"],
    ["its model tops out lower", offering(["low", "medium"]), undefined, undefined],
    ["its model names no levels", offering(), undefined, undefined],
    ["the catalog fails", () => Promise.reject(new Error("down")), undefined, undefined],
])("the effort a child runs at where %s", async (_what, models, effort, runsAt) => {
    const spec = await withChildEffort(catalogs(models), { prompt: "p", provider: "claude", model: "opus", ...(effort === undefined ? {} : { effort }) });
    expect(spec.effort).toBe(runsAt);
});
