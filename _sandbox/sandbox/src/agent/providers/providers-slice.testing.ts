import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import type { SliceFakeContext } from "../../harness/slice-fake.testing.js";
import { PROVIDER_MODULES, RUNTIME_ADAPTERS } from "../../runtimes/runtime-table.js";
import { providerAccountsOf, providerReadiness } from "./provider-registry.js";
import type { ProvidersSlice } from "./providers-slice.js";

// The providers slice as route suites stand it up (harness/route-services.testing.ts). Not part of the build.

// Never-empty catalog fakes so a native turn always resolves a model; spread this and replace one row to test a single
// provider differently. Enumerated, not derived, since a double is a claim about behaviour, not a derivation.
export const testProviderCatalogs: ProvidersSlice["providerCatalogs"] = {
    claude: { models: async () => ({ models: [{ id: "opus", label: "Opus" }], default: "opus" }) },
    codex: { models: async () => ({ models: [{ id: "gpt-5.1", label: "GPT 5.1" }], default: "gpt-5.1" }) },
    cursor: { models: async () => ({ models: [{ id: "auto", label: "Auto" }], default: "auto" }) },
    devin: { models: async () => ({ models: [{ id: "swe-1-6", label: "SWE-1.6" }], default: "swe-1-6" }) },
    grok: { models: async () => ({ models: [{ id: "grok-4", label: "Grok 4" }], default: "grok-4" }) },
    kimi: { models: async () => ({ models: [{ id: "kimi-k3", label: "Kimi K3" }], default: "kimi-k3" }) },
    gemini: { models: async () => ({ models: [{ id: "gemini-pro-agent", label: "Gemini Pro Agent" }], default: "gemini-pro-agent" }) },
    meta: { models: async () => ({ models: [{ id: "muse-spark-1.2", label: "Muse Spark 1.2" }], default: "muse-spark-1.2" }) },
    zai: { models: async () => ({ models: [{ id: "glm-5.3", label: "GLM-5.3" }], default: "glm-5.3" }) },
};

// `usage` and `cliProxy` are too wide to spell out, so a suite passes the members it means and the rest self-name.
export interface ProvidersFakeOverrides {
    readonly usage?: Partial<ProvidersSlice["usage"]> | undefined;
    readonly cliProxy?: Partial<ProvidersSlice["cliProxy"]> | undefined;
}

// Nothing to sweep: reading one needs a live OAuth endpoint; writes are swallowed like the store's.
const idleHeadroom = () =>
    ({
        refresh: async () => {},
        held: () => [],
        parked: async () => false,
        park: async () => {},
        record: async () => {},
        clear: async () => {},
        contradict: async () => false,
        read: async () => ({}),
        onChange: () => () => {},
        start: () => () => {},
    }) satisfies ProvidersSlice["headroom"];

// Nothing connected in the translator by default; the Codex subscription suite overrides this.
const emptyCliProxy = (overrides: ProvidersFakeOverrides["cliProxy"]) =>
    unstubbed<ProvidersSlice["cliProxy"]>("cliProxy", {
        accounts: async () => ({ codex: [], grok: [], kimi: [], gemini: [] }),
        connect: async () => ({ url: "", code: "", state: "", flow: "device" as const }),
        complete: async () => {},
        disconnect: async () => {},
        models: async () => [],
        contextWindow: async () => undefined,
        headroom: { targets: async () => [] },
        sharedUsageKey: async () => undefined,
        // Nothing connected, so nothing to take out of the rotation; the account list calls this on every read.
        benchUnusable: async () => [],
        // Nor anything to give a prefix, which the same read asks for; so no request is pinned to an account.
        pinAccounts: async () => ({ pinned: [], failed: [] }),
        accountPrefix: () => undefined,
        ...overrides,
    });

// No OpenCode server and no xAI sign-in: nothing connected, no events, every write swallowed.
const idleOpenCode = () =>
    ({
        // SAFETY: an empty client for a server never started. What reads a member off it (Grok's sign-in, an OpenCode
        // turn or sealed request) runs only in suites that pass their own `openCode`, and Grok's boot warm-up asks
        // for it only once xAI is connected, which it never is here.
        client: async () => ({}) as never,
        // SAFETY: like client() above, this idle lease is never executed; helper/turn suites supply their own OpenCode.
        acquire: async () => ({ client: {} as never, listen: () => () => {}, release: () => {} }),
        stop: async () => {},
        connected: async () => false,
        sessionExists: async () => true,
        xaiModels: async () => ({ models: [{ id: "grok-4", label: "Grok 4" }], default: "grok-4" }),
        recordModels: async () => {},
        xaiUsage: async () => ({ groups: [] }),
        disconnect: async () => {},
        mount: async () => async () => {},
        judges: { register: () => {}, release: () => {} },
        shielded: async () => true,
        // No server runs, so no model declares a tier to name.
        variant: () => undefined,
    }) satisfies ProvidersSlice["openCode"];

export const providersSliceFake = (context: SliceFakeContext, { usage, cliProxy }: ProvidersFakeOverrides) =>
    ({
        usage: unstubbed("usage", { record: async () => {}, rollup: async () => [], turns: async () => [], ...usage }),
        // No usage measured by default, as if the window just reset.
        accountUsage: { read: async () => ({}), record: async () => {}, markUnread: async () => undefined, contradict: async () => undefined, clear: async () => {} },
        headroom: idleHeadroom(),
        // Nothing refused yet; both writes sit on the turn path, so any turn-running test touches this store.
        providerRefusals: {
            onFile: async () => ({}),
            offPlan: async () => [],
            record: async () => {},
            settle: async () => {},
            drop: async () => false,
            forgetOffPlan: async () => [],
            flapping: async () => new Set(),
            switchOffs: async () => ({}),
            everySwitchOff: async () => ({}),
            onChange: () => () => {},
        },
        // Nothing ran out yet; written beside every spent allowance's refusal, so any refused turn touches this store.
        runOuts: { read: async () => ({}), record: async () => {} },
        // Nothing learned yet: the fan-out planner projects from its priors.
        burnRates: { ready: async () => {}, tokensPerPoint: () => undefined, modelPace: () => undefined, reading: async () => {}, turnEnded: async () => {} },
        cliProxy: emptyCliProxy(cliProxy),
        providerCatalogs: testProviderCatalogs,
        // The real tables: which runtime a pair reaches and which module answers for a provider are facts about the
        // product, not stand-ins. Readiness is swept through the finished services, so it asks this suite's stores.
        providerModules: PROVIDER_MODULES,
        adapters: RUNTIME_ADAPTERS,
        providerReadiness: () => providerReadiness(context.self()),
        providerAccounts: (provider) => providerAccountsOf(context.self(), provider),
        async *agent() {
            yield { kind: "done" };
        },
        openCode: idleOpenCode(),
        authRoot: `${WORKSPACE_ROOT}/${STATE_DIR}`,
    }) satisfies Partial<ProvidersSlice>;
