import { sandboxRouteFingerprints } from "@intentic/sandbox-contract";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { contractUncompiled, readContractFreshness, resetContractFreshness, uncompiledRoutes } from "./contractFreshness";

// The dev server hands over the contract as the sandbox loads it — compiled — and this app is the source side by
// construction, so the diff here is the same one the sandbox's drift check runs, with the cause attached.

// Answers the freshness endpoint with a given compiled shape map, or a status for the failure cases.
const serve = (body: unknown, ok = true): void => {
    stubGlobal(
        `fetch`,
        jest.fn(() => Promise.resolve({ ok, json: () => Promise.resolve(body) } as Response)),
    );
};

const someRoute = Object.keys(sandboxRouteFingerprints())[0]!;

beforeEach(() => resetContractFreshness());

afterEach(() => unstubAllGlobals());

it(`names a route the compiled contract shapes differently`, async () => {
    serve({ compiled: { ...sandboxRouteFingerprints(), [someRoute]: `stale` } });
    await readContractFreshness();
    expect(uncompiledRoutes.value).toEqual([someRoute]);
    expect(contractUncompiled.value).toBe(true);
});

it(`counts a route the compiled contract does not have yet`, async () => {
    const { [someRoute]: _dropped, ...withoutIt } = sandboxRouteFingerprints();
    serve({ compiled: withoutIt });
    await readContractFreshness();
    expect(uncompiledRoutes.value).toEqual([someRoute]);
});
