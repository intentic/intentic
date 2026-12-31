import type { IntenticLine } from "@intentic/sandbox-contract/events/system-events";
import { CAPABILITY_KIND_TRAITS } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import type {
    Capability,
    CapabilityProbe,
    CapabilityRecommendation,
    CapabilityStatus,
    CapabilitySummary,
    SshKey,
} from "@intentic/sandbox-contract/schemas/capabilities";
import type { RemoteRefs } from "@intentic/sandbox-contract/schemas/git/remote-refs";
import { Frames, refuse } from "@intentic/contract-serve";
import { endpointProvider } from "@intentic/sandbox-contract/models/agent-catalog";
import { keyProviderFor } from "@intentic/sandbox-contract/models/key-providers";
import { isVaulted } from "@intentic/sandbox-contract/policy/capability-secrets";
import { LOCAL_DECISION_WINDOW, localDecisionModel } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import { derivedModelId } from "@intentic/sandbox-contract/models/endpoints/window-rungs";
import type { SandboxHandlerOutput } from "@intentic/sandbox-contract/protocol/procedure-types";
import { demoCapabilities } from "../../fixture/sandbox";
import { demoMode } from "../../mode";
import { demoState } from "../../states";
import { demoDownloadBegun, demoLocalModels, watchDemoDownload } from "./localModels";
import { forgetConnection, vaultConnection } from "./secrets";
import { pushRuntime } from "../runtimePush";

// The capability manifest as a store: connecting, editing, renaming and removing a connection change what the next list
// says, for this page load. An add streams its apply the way the daemon's handlers word it (capabilities/handlers/), so
// the form's log fills at a watchable pace, and every write pushes the `capabilities` domain to the other windows.

// The whole recording also has a model server connected: the office's GPU box, serving open-weights models over vLLM.
const OFFICE_GPU: CapabilitySummary = {
    id: `office-gpu`,
    kind: `endpoint`,
    status: { state: `active` },
    config: { baseUrl: `http://gpu.acme.internal:8000/v1`, protocol: `openai` },
    secrets: [`apiKey`],
};

// Not of the recording, whose Connections page offers it: only where the Problems board is asked for with what it reads.
const POSTHOG: CapabilitySummary = { id: `posthog`, kind: `cli`, status: { state: `active` }, config: { provider: `posthog`, host: `https://eu.posthog.com` }, secrets: [`apiKey`] };

let held: CapabilitySummary[] | undefined;
const connections = (): CapabilitySummary[] =>
    (held ??= [...demoCapabilities(), ...demoLocalModels(), ...(demoMode.id === `full` ? [OFFICE_GPU] : []), ...(demoState(`problems`) === `posthog` ? [POSTHOG] : [])]);

// What the workspace asks for, from what is checked out: the shop's web app ships PostHog and deploys to Cloudflare.
const RECOMMENDED: CapabilityRecommendation[] = [
    {
        entry: `posthog`,
        evidence: `web/package.json: "posthog-js": "^1.180.0"`,
        reason: `The web app sends product analytics to PostHog, and no connection lets an agent read them back.`,
        prefill: { host: `https://eu.posthog.com` },
    },
    {
        entry: `cloudflare`,
        evidence: `web/wrangler.toml`,
        reason: `The web app deploys with Wrangler, so an agent needs a Cloudflare token to ship or roll it back.`,
        prefill: {},
    },
];
const dismissed = new Set<string>();

// Which settings hold a credential: the catalog marks them `secret`, and every one it marks is named like one of these.
const SECRET_FIELD = /token|secret|password|apikey|privatekey|^key$|seed|totp/iu;

// An endpoint's extra headers as the daemon tells of them (endpoint.handler.ts): that it has some, and their names.
const toldHeaders = (headers: string | undefined, before: CapabilitySummary | undefined): CapabilitySummary[`config`] => {
    if (headers === undefined || headers.trim() === ``) {
        return {};
    }
    const names = isVaulted(headers)
        ? before?.config[`headerNames`]
        : headers
              .split(`\n`)
              .flatMap((line) => /^\s*([a-z-]+)\s*:/iu.exec(line)?.[1] ?? [])
              .join(`, `);
    return { hasHeaders: true, ...(names === undefined || names === `` ? {} : { headerNames: names }) };
};

// The daemon never echoes a credential: it strips them from `config` and names them in `secrets`.
const summarize = (capability: Capability, status: CapabilityStatus, before?: CapabilitySummary) => {
    const config: CapabilitySummary[`config`] = {};
    const secrets: string[] = [];
    let credential: string | undefined;
    for (const [key, value] of Object.entries(capability.config)) {
        if (key === `headers`) {
            continue;
        }
        if (SECRET_FIELD.test(key)) {
            secrets.push(key);
            // A VAULTED marker keeps what is stored; anything else is the new credential.
            if (typeof value === `string` && !value.startsWith(`VAULTED`)) {
                credential ??= value;
            }
        } else if (typeof value === `string` || typeof value === `number` || typeof value === `boolean`) {
            config[key] = value;
        }
    }
    // An endpoint's key is named by its last four characters where it is long enough to spare them, as the daemon's
    // endpoint handler echoes it (endpoint.handler.ts `keyHintOf`).
    if (capability.kind === `endpoint` && credential !== undefined && credential.trim().length >= 20) {
        config[`keyHint`] = credential.trim().slice(-4);
    }
    const told = capability.kind === `endpoint` ? toldHeaders(capability.config.headers, before) : {};
    if (told[`hasHeaders`] === true) {
        Object.assign(config, told);
        secrets.push(`headers`);
    }
    const summary: CapabilitySummary = { id: capability.id, kind: capability.kind, status, config, secrets };
    return { summary, credential };
};

// The kinds that wait on a person after the apply: a machine or phone to pair, a sandbox browser profile (a site account
// or an identity, as the daemon's browser and identity handlers report) to sign in once.
const statusAfterApply = (capability: Capability): CapabilityStatus => {
    if (CAPABILITY_KIND_TRAITS[capability.kind].sandboxBrowser) {
        return { state: `pending`, detail: `sign in once in its browser` };
    }
    switch (capability.kind) {
        case `device`:
            return { state: `pending`, detail: `run the pairing command on that computer` };
        case `phone`:
            return { state: `pending`, detail: `click Connect and scan the code with that phone's camera` };
        case `webext`:
            return { state: `pending`, detail: `click Connect and install the extension in that browser` };
        case `localmodel`:
            return demoDownloadBegun(capability.config.model);
        default:
            return { state: `active` };
    }
};

// The handler's own lines for each kind, as the real apply prints them.
const kindLines = (kind: Capability[`kind`], id: string): string[] => {
    switch (kind) {
        case `cli`:
            return [`Writing ${id}'s skill and environment…`, `Checking the credential against the service…`, `Connected ${id}. The agent can use it next turn via its skill + the credential in its env.`];
        case `mcp`:
            return [`Registered MCP server ${id}, the agent can call it next turn.`];
        case `ssh`:
            return [`Writing the ssh config entry ${id}…`, `Trying ${id} once with the key…`, `Connected ${id}. The agent can reach it next turn via \`ssh ${id}\`.`];
        case `plugin`:
            return [`Cloning the plugin…`, `Loaded the plugin's skills and commands.`];
        case `extension`:
            return [`Cloning the extension…`, `Checked its manifest and permissions.`, `Started its backend.`];
        case `device`:
            return [`Minted a pairing command for ${id}.`, `Waiting for ${id} to dial in.`];
        case `browser`:
            return [`Created a browser profile for ${id}.`];
        default:
            return [`Applying ${kind} connection ${id}…`, `Connected ${id}.`];
    }
};
const applyLines = (capability: Capability, editing: boolean): string[] => {
    const lines = kindLines(capability.kind, capability.id);
    return editing ? [`Updating ${capability.id}…`, ...lines] : lines;
};

const APPLY_STEP_MS = 500;

// Puts a row in the manifest, replacing one with the same id.
const write = (row: CapabilitySummary, replacing: boolean): void => {
    held = replacing ? connections().map((candidate) => (candidate.id === row.id ? row : candidate)) : [...connections(), row];
    if (row.kind === `localmodel` && row.status.settling === true) {
        watchDemoDownload(String(row.config[`model`]), (status) => tellStatus(row.id, status));
    }
};

// A row's status moved by itself; false once the row is gone.
const tellStatus = (id: string, status: CapabilityStatus): boolean => {
    if (!connections().some((row) => row.id === id)) {
        return false;
    }
    held = connections().map((row): CapabilitySummary => (row.id === id ? { ...row, status } : row));
    pushRuntime(`capabilities`);
    return true;
};

/** POST /capabilities: streams the apply a line at a time, stores the connection once it succeeded, and answers a step
 *  later, after what follows a store (the image's recompose, the listeners), as the daemon's add does
 *  (hub/connection-install.ts): between the two, the list holds a connection whose add has not ended. */
export const addCapability = (capability: Capability): Frames<IntenticLine> => {
    const before = connections().find((row) => row.id === capability.id);
    // An edited account stays signed in: no setting touches its browser profile.
    const signedIn = before !== undefined && CAPABILITY_KIND_TRAITS[capability.kind].sandboxBrowser;
    const { summary, credential } = summarize(capability, signedIn ? before.status : statusAfterApply(capability), before);
    // An edit leaving a credential alone keeps the names it already held; headers it took away are gone.
    summary.secrets = [...new Set([...(before?.secrets ?? []).filter((key) => key !== `headers`), ...summary.secrets])];
    const lines = applyLines(capability, before !== undefined);
    return new Frames((sink) => {
        let step = 0;
        const timer = setInterval(() => {
            const line = lines[step];
            step += 1;
            if (line !== undefined) {
                sink.emit({ kind: `log`, message: line });
                return;
            }
            if (step === lines.length + 1) {
                write(summary, connections().some((row) => row.id === summary.id));
                if (summary.secrets.length > 0) {
                    vaultConnection(summary.id, credential);
                }
                pushRuntime(`capabilities`);
                return;
            }
            sink.emit({ kind: `result`, ok: true });
            sink.close();
        }, APPLY_STEP_MS);
        return () => clearInterval(timer);
    });
};

/** A connection made whole at once, with no apply to watch: the connections hub making one from an entry the owner's
 *  computer shared here (hub.handler.ts). */
export const fileCapability = (capability: Capability): void => {
    const { summary, credential } = summarize(capability, statusAfterApply(capability));
    write(summary, connections().some((row) => row.id === summary.id));
    if (summary.secrets.length > 0) {
        vaultConnection(summary.id, credential);
    }
    pushRuntime(`capabilities`);
};

const existing = (id: string): CapabilitySummary => connections().find((row) => row.id === id) ?? refuse(`no capability with that id`, 404);

// Docker is part of the sandbox and has no remove; every other kind tears down as a connection.
export const removeCapability = (id: string): void => {
    const capability = existing(id);
    if (capability.kind === `docker`) {
        refuse(`the docker capability can't be removed`, 409);
    }
    held = connections().filter((row) => row.id !== id);
    forgetConnection(id);
    pushRuntime(`capabilities`);
};

const renameRefusal = (kind: CapabilitySummary[`kind`]): string | undefined => {
    switch (kind) {
        case `docker`:
            return `Docker is part of the sandbox itself, not a connection you name.`;
        case `fleet`:
            return `there is one account connection per sandbox, so its name is not a handle anything uses`;
        default:
            return undefined;
    }
};

export const renameCapability = (id: string, to: string): void => {
    const capability = existing(id);
    const refused = renameRefusal(capability.kind);
    if (refused !== undefined) {
        refuse(refused, 409);
    }
    if (connections().some((row) => row.id === to)) {
        refuse(`"${to}" is already the name of another connection`, 409);
    }
    held = connections().map((row) => (row.id === id ? { ...row, id: to } : row));
    pushRuntime(`capabilities`);
};

export const setCapabilitySecret = (id: string, value: string): void => {
    const capability = existing(id);
    if (capability.secrets.length === 0) {
        refuse(`the ${capability.kind} capability holds no secret`, 409);
    }
    vaultConnection(id, value);
    held = connections().map((row) => (row.id === id ? { ...row, status: { state: `active` } } : row));
    pushRuntime(`capabilities`);
};

/** GET /capabilities/{id}/status: the row's own state, as the apply left it (a link answers at once in the demo). */
export const capabilityStatus = (id: string): CapabilityStatus => existing(id).status;

/** The browser accounts a role can act through now, as the daemon names them beside the roles (`roles.list`). */
export const signedInAccounts = (): string[] =>
    connections()
        .filter((row) => row.kind === `browser` && row.status.state === `active`)
        .map((row) => row.id);

/** An account signed into by hand in its own window (profileView.ts): its card and every role naming it follow. */
export const accountSignedIn = (id: string): void => {
    held = connections().map((row): CapabilitySummary => (row.id === id ? { ...row, status: { state: `active` } } : row));
    pushRuntime(`capabilities`);
};

export const capabilityList = () => ({
    capabilities: connections(),
    recommendations: RECOMMENDED.filter((offer) => !dismissed.has(offer.entry) && !connections().some((row) => row.id === offer.entry)),
});

export const dismissRecommendation = (entry: string): void => {
    if (!RECOMMENDED.some((offer) => offer.entry === entry)) {
        refuse(`nothing is being recommended for that entry`, 404);
    }
    dismissed.add(entry);
};

// How long a service takes to answer, so the check a connect opens with can be watched.
const PROBE_MS = 700;
// The kinds the daemon can ask before saving: a connector whose manifest says how, and the two it speaks to itself.
const PROBED: ReadonlySet<Capability[`kind`]> = new Set([`cli`, `mcp`, `endpoint`]);

// A probe answers as the service would, in the daemon's words (capabilities/probe.ts): a credential passes, unless it is
// blank or says itself that it is a wrong one ("bad", "wrong", "expired"), so the refusal can be watched too.
export const probeCapability = async (capability: Capability): Promise<CapabilityProbe> => {
    if (!PROBED.has(capability.kind)) {
        return { checked: false, ok: false, message: `This one can't be tested from here: add it, and its entry will tell you where it stands.` };
    }
    await new Promise((resolve) => setTimeout(resolve, PROBE_MS));
    const { credential, summary } = summarize(capability, { state: `active` });
    const keeping = Object.values(capability.config).some((value) => typeof value === `string` && value.startsWith(`VAULTED`));
    const service = String(summary.config[`provider`] ?? capability.id);
    const refused = (summary.secrets.length > 0 && credential === undefined && !keeping) || /bad|wrong|expired/iu.test(credential ?? ``);
    if (refused) {
        return { checked: true, ok: false, message: `${service} answered 401: the credential was refused.` };
    }
    return { checked: true, ok: true, message: `Reached ${service}, authenticated as acme.`, who: `acme` };
};

// The agent's sign-in runs in a terminal of its own, named the way the daemon names a capability's job session.
export const loginCapability = (id: string) => {
    if (existing(id).kind !== `agent`) {
        refuse(`no agent capability with that id`, 404);
    }
    return { session: `cap-${id}` };
};

// A stable 40-hex commit for a name, so the same repository advertises the same refs on every read.
const shaOf = (seed: string): string => {
    let out = ``;
    let hash = 2_166_136_261;
    while (out.length < 40) {
        for (const char of `${seed}${out.length}`) {
            hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16_777_619) >>> 0;
        }
        out += hash.toString(16).padStart(8, `0`);
    }
    return out.slice(0, 40);
};

/** What a remote advertises: its default branch, a working branch, and its last three release tags. */
export const remoteRefs = (url: string): RemoteRefs => ({
    defaultBranch: `main`,
    refs: [
        { name: `main`, kind: `branch`, sha: shaOf(`${url}#main`) },
        { name: `next`, kind: `branch`, sha: shaOf(`${url}#next`) },
        ...[`v1.4.0`, `v1.3.2`, `v1.3.1`].map((name) => ({ name, kind: `tag` as const, sha: shaOf(`${url}#${name}`) })),
    ],
});

let keys = 0;
/** A fresh ed25519 key pair's public half, the private half "held" under the token for an add to install. */
export const mintSshKey = (): SshKey => {
    keys += 1;
    const body = btoa(`demo-ed25519-${keys}-${shaOf(`key${keys}`)}`).replaceAll(`=`, ``);
    return { publicKey: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${body} intentic-acme-shop`, token: `sshkey-${shaOf(`token${keys}`).slice(0, 24)}` };
};

// A vendor's own API, reached with a key, lists its models under their dated API ids, which is not how a sign-in's
// catalog names them: what the picker shows for a key is this list, not the sign-in's.
const VENDOR_MODELS = new Map<string, readonly ServedModel[]>([
    [
        `deepseek`,
        [
            { id: `deepseek-flash`, label: `DeepSeek-V4.1-Flash`, contextWindow: 1_048_576, efforts: [`low`, `high`, `max`], acceptsImages: true },
            { id: `deepseek-v4-pro`, label: `DeepSeek-V4-Pro`, contextWindow: 1_048_576, efforts: [`low`, `high`, `max`], acceptsImages: false },
        ],
    ],
    [
        `mistral`,
        [
            { id: `mistral-large-4-0`, label: `mistral-large-4-0`, contextWindow: 1_048_576, efforts: [`low`, `medium`, `high`], acceptsImages: true },
            { id: `mistral-small-2603`, label: `mistral-small-2603`, contextWindow: 262_144, efforts: [`high`], acceptsImages: true },
        ],
    ],
    [
        `anthropic`,
        [
            { id: `claude-opus-5-20260201`, label: `Claude Opus 5` },
            { id: `claude-sonnet-5-20260201`, label: `Claude Sonnet 5` },
            { id: `claude-haiku-4-5-20251001`, label: `Claude Haiku 4.5` },
        ],
    ],
    [
        `openai`,
        [
            { id: `gpt-5.2`, label: `GPT-5.2` },
            { id: `gpt-5.2-mini`, label: `GPT-5.2 mini` },
        ],
    ],
]);

// The laptop's Ollama as the daemon reads it (endpoints/native-windows.ts): one model it has loaded, at the 4k Ollama
// gives a model nobody configured, and one it has not, assumed to get the same. Neither holds an agent turn, which is
// the state Local models has the most to say about. A copy the Larger window press makes joins them for this page load.
type ServedModel = SandboxHandlerOutput<`endpoints`, `models`>[`models`][number];
const OLLAMA_MODELS: readonly ServedModel[] = [
    { id: `qwen3:32b`, label: `qwen3:32b`, contextWindow: 4_096, contextWindowSource: `assumed`, contextWindowMax: 40_960, servedBy: `ollama` },
    { id: `llama3.2:latest`, label: `llama3.2:latest`, contextWindow: 4_096, contextWindowSource: `reported`, contextWindowMax: 131_072, servedBy: `ollama` },
];
const ollamaCopies: ServedModel[] = [];
const ollamaModels = (): SandboxHandlerOutput<`endpoints`, `models`> => ({
    models: [...OLLAMA_MODELS, ...ollamaCopies].toSorted((left, right) => left.id.localeCompare(right.id)),
    default: OLLAMA_MODELS[0]!.id,
});

const servesOllama = (endpoint: CapabilitySummary): boolean => endpoint.kind === `endpoint` && String(endpoint.config[`baseUrl`] ?? ``).includes(`11434`);

// The decision model a local entry runs, when that is what it runs: it answers typed questions and is never chatted with.
const decisionModelOf = (row: CapabilitySummary) => (row.kind === `localmodel` ? localDecisionModel(String(row.config[`model`] ?? ``)) : undefined);

/** This sandbox's own decision model: whether it is here, on its way, or yet to be got, and what it is on once here. */
export const localDecider = (): { readonly state: `missing` | `loading` | `ready`; readonly runsOn: readonly { provider: string; model: string }[] } => {
    const row = connections().find((one) => decisionModelOf(one) !== undefined);
    if (row?.status.state !== `active`) {
        return { state: row === undefined ? `missing` : `loading`, runsOn: [] };
    }
    return { state: `ready`, runsOn: [{ provider: endpointProvider(row.id), model: String(row.config[`model`]) }] };
};

/** The connection already pointed at the laptop's Ollama, if one is: what the host-servers scan names beside it. */
export const ollamaConnection = (): string | undefined => connections().find(servesOllama)?.id;

// What a connected model server lists when asked: a local model serves the one it runs, an Ollama the laptop's two, and
// any other OpenAI-compatible server the open-weights pair a shop would point one at, beside what it speaks, hears and
// draws with.
const BESIDE_CHAT: readonly ServedModel[] = [
    { id: `kokoro-82m`, label: `kokoro-82m`, produces: [`speech`] },
    { id: `whisper-large-v3-turbo`, label: `whisper-large-v3-turbo`, produces: [`transcription`] },
    { id: `flux.1-schnell`, label: `flux.1-schnell`, produces: [`image`] },
];
export const endpointModels = (id: string): SandboxHandlerOutput<`endpoints`, `models`> => {
    const endpoint = existing(id);
    if (endpoint.kind !== `endpoint` && endpoint.kind !== `localmodel`) {
        refuse(`no endpoint with that id`, 404);
    }
    const vendor = VENDOR_MODELS.get(keyProviderFor(String(endpoint.config[`baseUrl`] ?? ``))?.id ?? ``);
    if (endpoint.kind === `endpoint` && vendor !== undefined) {
        return { models: [...vendor], default: vendor[0]?.id ?? `` };
    }
    if (servesOllama(endpoint)) {
        return ollamaModels();
    }
    const decider = decisionModelOf(endpoint);
    if (decider !== undefined) {
        return { models: [], default: ``, others: [{ id: decider.id, label: decider.label, contextWindow: LOCAL_DECISION_WINDOW, produces: [`decisions`] }] };
    }
    if (endpoint.kind === `localmodel`) {
        const model = String(endpoint.config[`model`] ?? `qwen3-coder-30b`);
        return { models: [{ id: model, label: model }], default: model };
    }
    const served = [`gpt-oss-120b`, `qwen3-coder-480b`];
    return { models: served.map((model) => ({ id: model, label: model })), others: [...BESIDE_CHAT], default: served[0] ?? `` };
};

// The Larger window press, as the daemon answers it (endpoints/larger-window.ts): the copy joins the server's list with
// the window it was given, which that server then reports, and a server that is not Ollama is refused in the daemon's
// words. The laptop's Ollama has its two models whether or not a connection points at it yet, so an id nothing holds
// is answered as that server: the id its Use it press files it under, asked before the press.
export const endpointLargerWindow = (id: string, model: string, tokens: number): SandboxHandlerOutput<`endpoints`, `largerWindow`> => {
    const endpoint = connections().find((row) => row.id === id);
    if (endpoint !== undefined && !servesOllama(endpoint)) {
        refuse(`A copy with a larger window can only be made on Ollama. Change ${model}'s context size where its server runs.`, 400);
    }
    const base = ollamaModels().models.find((row) => row.id === model) ?? refuse(`This connection no longer lists ${model}.`, 404);
    const copy = derivedModelId(base.id, tokens);
    if (!ollamaCopies.some((row) => row.id === copy)) {
        ollamaCopies.push({ ...base, id: copy, label: copy, contextWindow: tokens, contextWindowSource: `reported` });
    }
    return { model: copy, catalog: ollamaModels() };
};

// What a key's vendor tells it about its credit, as the daemon reads it (endpoints/key-balance.ts): Moonshot its account's
// balance, DeepSeek its credit, an OpenRouter key its own cap, every other vendor and any server of the shop's nothing.
export const endpointBalance = (id: string): SandboxHandlerOutput<`endpoints`, `balance`> => {
    const endpoint = existing(id);
    const vendor = endpoint.kind === `endpoint` ? keyProviderFor(String(endpoint.config[`baseUrl`] ?? ``))?.id : undefined;
    if (vendor === `moonshot` || vendor === `deepseek`) {
        return { balance: { remaining: 18.42, currency: `USD`, measuredAt: Date.now() } };
    }
    if (vendor === `openrouter`) {
        return { balance: { remaining: 2.1, currency: `USD`, limit: 25, measuredAt: Date.now() } };
    }
    return {};
};

/** The endpoints a chat may be addressed to, as the daemon's providers list names them: a vendor's key filed beside the
 *  sign-in it is the alternative to. */
export const runnableEndpoints = () =>
    connections().flatMap((row) => {
        if (row.kind !== `endpoint` && row.kind !== `localmodel`) {
            return [];
        }
        const beside = row.kind === `endpoint` ? keyProviderFor(String(row.config[`baseUrl`] ?? ``))?.beside : undefined;
        const listed = { id: endpointProvider(row.id), label: row.id, kind: row.kind, ...(decisionModelOf(row) === undefined ? {} : { produces: [`decisions`] }) };
        return [beside === undefined ? listed : { ...listed, beside }];
    });
