import { errorMessage } from "@intentic/base/errors";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type AgentAdapter, attemptProbe, healthReady, healthUnavailable, healthUnknown } from "../../agent/providers/adapter.js";
import type { ContainerCredential } from "../../agent/providers/agent-request.js";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import type { ServiceabilityDeps } from "../../usage/serviceability/serviceability.js";
import { unnamedPlacement } from "../../agent/providers/accounts/placement.js";
import { assertAgentExecutionContext } from "../../workload/agent-execution.js";
import { acpHeld } from "../acp/acp-held.js";
import { doorServed, type DoorToolsDeps } from "../daemon-tools/door-tools.js";
import { CLI_OWN_PICK } from "./vendor-cli-catalog.js";
import { type CliParts, type CliSignIn, signInGone } from "./vendor-cli-slice.js";
import { type CliStore, liveCliAccounts } from "./vendor-cli-store.js";
import { cliAgentId, cliBinary, cliMissing, ensureCli, type VendorCli } from "./vendor-cli.js";

// A turn on a vendor CLI's loop: the account's own warm `acp` process (its home is its sign-in), the turn's model where
// the account's list offers it, and the tools the ACP floor mounts. Beyond an installed ACP agent, the account, its sign-in and its model are the daemon's to choose, as Devin's are.

type CliReadiness =
    { readonly ok: true; readonly binary: string } | { readonly ok: false; readonly detail: string; readonly code?: "subscription-required" };

// One answer to whether the CLI can serve a turn, read by the turn's refusal and the health probe alike, in the order
// that names the right fix: no account (connect), every sign-in refused (connect again), no program (install).
export const cliReadiness = async (
    cli: VendorCli,
    store: Pick<CliStore, "accounts">,
    program: (cli: VendorCli) => Promise<string | undefined> = cliBinary,
): Promise<CliReadiness> => {
    const accounts = await store.accounts();
    if (accounts.length === 0) {
        return { ok: false, code: "subscription-required", detail: `Sign in to ${cli.name} in Sandbox ▸ Models to run it here.` };
    }
    if (!accounts.some((account) => account.refusedAt === undefined)) {
        return { ok: false, detail: `${cli.name} could no longer renew this sandbox's sign-in. Sign in to it again in Sandbox ▸ Models.` };
    }
    try {
        const binary = await program(cli);
        return binary === undefined ? { ok: false, detail: cliMissing(cli) } : { ok: true, binary };
    } catch (error) {
        return { ok: false, detail: `${cliMissing(cli)} (${errorMessage(error)})` };
    }
};

// A turn the CLI refused as signed out: its sign-in could not be renewed, so the row is marked for a new one and the
// turn says where that is, rather than the installed-agent advice to run a login command.
async function* refusedSignIn(signIn: CliSignIn, events: AsyncIterable<AgentEvent>): AsyncGenerator<AgentEvent> {
    for await (const event of events) {
        if (event.kind === "error" && event.code === "acp-auth-required") {
            yield { kind: "error", message: await signIn.refused(), own: true };
            continue;
        }
        yield event;
    }
}

// What a CLI turn is planned from: the ACP runtime that serves it, and what its account is placed by.
export type CliTurnDeps = DoorToolsDeps & ServiceabilityDeps & Pick<Services, "acpAgent">;

export const planCliTurn = <D extends CliTurnDeps>(cli: VendorCli, partsOf: (services: D) => Pick<CliParts, "store" | "models" | "signIn">) =>
    doorServed<D, ContainerCredential>(async (services, input, context) => {
        const parts = partsOf(services);
        // The program comes down with the first turn that has an account and no program: Connect installs it beside the
        // accounts it signs in, and a runner's accounts were signed in at its parent.
        const readiness = await cliReadiness(cli, parts.store, ensureCli);
        if (!readiness.ok) {
            return { ok: false, ...opt("code", readiness.code), message: readiness.detail };
        }
        // The pinned account while it can still serve; a pin naming none of this CLI's accounts names the provider's other
        // credential (the turn moved loops), so it is placed as a turn naming none is: by the sandbox's one rule over this
        // CLI's own accounts (placement.ts unnamedPlacement), never onto a spent first account with others free.
        const accounts = await liveCliAccounts(parts.store);
        const account = accounts.find((entry) => entry.id === input.account) ?? (await unnamedPlacement(services, cli.provider, accounts, input.model));
        if (account === undefined) {
            return { ok: false, message: `That ${cli.name} account is no longer connected. Pick another one, or sign in again in Sandbox ▸ Models.` };
        }
        // The pinned model while the account offers it, else the account's own default. A model picked from the provider's
        // other list that the CLI does not offer runs on its default rather than failing: the init frame names what ran.
        const catalog = await parts.models.models(account.id);
        const model = input.model !== undefined && catalog.models.some((entry) => entry.id === input.model) ? input.model : catalog.default;
        const signIn = await parts.signIn(readiness.binary, account.id);
        if (signIn === undefined) {
            return { ok: false, message: signInGone(cli) };
        }
        const options = model === CLI_OWN_PICK ? {} : { model };
        return {
            ok: true,
            loop: (request) => refusedSignIn(signIn, services.acpAgent(cliAgentId(cli, account.id), signIn.launch, request, options)),
            request: { ...context.base, spec: { ...context.base.spec, model }, credential: { kind: "container" } },
            // The real account id, so usage and refusal frames name the connection that served.
            account: account.id,
            mounts: { warmSession: true },
        };
    });

// The adapter a CLI's loop is served by, under the runtime name its capability record carries.
export const cliAdapter = <R extends VendorCli["runtime"], D extends CliTurnDeps>(
    cli: VendorCli & { readonly runtime: R },
    partsOf: (services: D) => Pick<CliParts, "store" | "models" | "signIn">,
): AgentAdapter<R, D> => ({
    runtime: cli.runtime,
    preflight: planCliTurn(cli, partsOf),
    health: async (services) => {
        const readiness = await attemptProbe(() => cliReadiness(cli, partsOf(services).store));
        if (readiness === undefined) {
            return healthUnknown();
        }
        return readiness.ok ? healthReady() : healthUnavailable(readiness.detail);
    },
    // Always true, as on the ACP floor: a session lives in the CLI's own store under the account's home, which the warm
    // process is asked at resume time (acp-agent.ts); answering "gone" here would retire every session blindly.
    holdsSession: async (_services, _sessionId, execution) => {
        assertAgentExecutionContext(execution);
        return true;
    },
    held: acpHeld(cli.name),
});
