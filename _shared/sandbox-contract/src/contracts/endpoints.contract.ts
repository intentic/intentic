import { procedure } from "../protocol/route-meta.js";
import { z } from "zod";
import { CapabilityIdParamSchema } from "../schemas/capabilities.js";
import { ModelsSchema } from "../schemas/providers/provider-oauth.js";
import { ToolCallsVerdictSchema } from "../models/harness/harness-profile.js";

// Endpoints are user-created and unbounded (unlike every other provider, which has one fixed catalog route), so the id
// rides in the path.

// The trial is an endpoint the daemon provisions rather than the user (TRIAL_ENDPOINT_ID); a separate read since
// this is a property of the account, moving with every message, not of the upstream model list.
const TrialHealthSchema = z.enum(["unknown", "healthy", "degraded", "unavailable"]);
export type TrialHealth = z.infer<typeof TrialHealthSchema>;

export const TrialStatusSchema = z.object({
    available: z.boolean(),
    allowance: z.number().int().nonnegative(),
    used: z.number().int().nonnegative(),
    remaining: z.number().int().nonnegative(),
    // The shared trial pool's last real chat outcome. `unknown` means no recent turn has measured it.
    health: TrialHealthSchema,
    // ISO stamp of the next reset, absent until the platform has answered once.
    resetsAt: z.string().optional(),
    // Earliest known time a quarantined upstream key can be tried again.
    retryAt: z.string().optional(),
    // The real model that served the last trial message; the published id only names the trial ladder.
    servedModel: z.string().optional(),
    // Steps a task started while some of the allowance was left may still run today to finish past it (the platform's
    // turn grace); absent where the platform grants none.
    grace: z.number().int().nonnegative().optional(),
});
export type TrialStatusResponse = z.infer<typeof TrialStatusSchema>;

// What is left to spend on a vendor's API key: the per-token counterpart of a sign-in's plan limits. Only some vendors
// tell an ordinary key (Moonshot, DeepSeek, an OpenRouter key with a cap); the rest keep billing behind an admin key, and
// the sandbox never asks for one.
export const KeyBalanceSchema = z.object({
    remaining: z.number().describe("What is left to spend, in `currency`. Zero or below is where the vendor refuses the next request."),
    currency: z.string().describe("The ISO 4217 code the vendor counts in: USD, CNY."),
    limit: z
        .number()
        .optional()
        .describe(
            "The cap `remaining` counts down from, where it is a cap set on the key (an OpenRouter key's credit limit, or a budget its organisation set) rather than the account's whole credit, which no vendor states a ceiling for.",
        ),
    resetsAt: z.number().optional().describe("When the cap starts over, in epoch seconds, for a cap that does; absent for a balance that only a top-up refills."),
    measuredAt: z.number().describe("When the vendor was asked, in milliseconds."),
});
export type KeyBalance = z.infer<typeof KeyBalanceSchema>;

export const EndpointBalanceSchema = z.object({
    balance: KeyBalanceSchema.optional().describe(
        "Absent when the endpoint's vendor tells an ordinary key nothing about its credit (Anthropic, OpenAI, Gemini, xAI and any server of the owner's), when an OpenRouter key has no cap of its own, and when the vendor could not be read just now.",
    ),
});
export type EndpointBalance = z.infer<typeof EndpointBalanceSchema>;

// One model's tool-call smoke test (the daemon's endpoints/endpoint-tool-calls.ts): one chat request with one trivial
// tool, which a model either calls properly or does not. A model that failed runs its turns Lean.
export const ToolCallCheckSchema = z.object({
    model: z.string().describe("The model, by the id its endpoint lists it under."),
    verdict: ToolCallsVerdictSchema.optional().describe(
        "`verified`: it called the test's tool with proper arguments. `failed`: it did not, so its turns run Lean. Absent: not tested yet.",
    ),
    reason: z
        .string()
        .optional()
        .describe(
            "With `failed`, what it did instead: no call, a call written out as text, arguments that were not JSON, or the error its server answered with. Without a verdict, why the last try could not reach the model.",
        ),
    testedAt: z.number().optional().describe("When the verdict was reached, in milliseconds."),
    testing: z
        .enum(["now", "queued"])
        .optional()
        .describe("A test running now, or one waiting for the test ahead of it: an endpoint runs one at a time, so a single-slot server keeps its cache."),
});
export type ToolCallCheck = z.infer<typeof ToolCallCheckSchema>;

export const EndpointToolCallsSchema = z.object({
    checks: z
        .array(ToolCallCheckSchema)
        .describe("Each of the endpoint's models with a verdict, a test under way, or a last try that could not reach it. A model not listed has not been tested."),
});
export type EndpointToolCalls = z.infer<typeof EndpointToolCallsSchema>;

// A model server found running on the computer that hosts the sandbox.
export const HostModelServerSchema = z.object({
    kind: z.enum(["ollama", "lmstudio", "llamacpp", "vllm"]).describe("Which program usually listens on the port it answered on."),
    label: z.string().describe("Its name, for the row."),
    baseUrl: z.string().describe("Where the container reaches it, as a model endpoint's base URL."),
    models: z.array(z.string()).describe("The models it lists right now."),
    capability: z.string().optional().describe("The connection that already points at it, if one does."),
});
export type HostModelServer = z.infer<typeof HostModelServerSchema>;

export const HostModelServersSchema = z.object({ servers: z.array(HostModelServerSchema) });
export type HostModelServers = z.infer<typeof HostModelServersSchema>;

// A larger window for one model on the owner's Ollama. `tokens` is one of the rungs models/endpoints/window-rungs.ts
// offers for that model, checked again by the daemon, so the route makes nothing but those.
export const LargerWindowInputSchema = CapabilityIdParamSchema.extend({
    model: z.string().min(1).describe("The model to copy, as the connection lists it."),
    tokens: z.number().int().positive().describe("The window the copy gets, in tokens: one of the windows offered for this model."),
});
export const LargerWindowSchema = z.object({
    model: z.string().describe("The copy's id: what to pick in a chat to run on the larger window."),
    catalog: ModelsSchema.describe("What the server offers now, the copy included, read from it again after the copy was made."),
});
export type LargerWindow = z.infer<typeof LargerWindowSchema>;

// One window rung priced against one model, so a surface never has to redo the arithmetic the start check will.
const LocalModelWindowFitSchema = z.object({
    tokens: z.number().int().positive(),
    // Weights + KV cache + the runtime's own floor: the same estimate the admission check refuses a start on.
    totalBytes: z.number().int().nonnegative(),
    // Whether it can load at all: what a start is refused on.
    fits: z.boolean(),
    // Whether all of it fits in the sandbox's free memory, so it runs at full speed. Absent from a daemon older than the
    // distinction.
    fullSpeed: z.boolean().optional(),
});

const LocalModelOptionFitSchema = z.object({
    model: z.string(),
    label: z.string(),
    tier: z.enum(["instant", "work"]),
    weightsBytes: z.number().int().nonnegative(),
    // Already in the workspace cache, so adding it costs no download; true for anything a previous card fetched.
    held: z.boolean(),
    windows: z.array(LocalModelWindowFitSchema),
});

// What the weights the connect view offers to fetch ahead of being asked for are doing right now. Read-only: the POST
// is what starts and stops it.
export const LocalModelPrefetchSchema = z.object({
    model: z.string(),
    state: z.enum(["idle", "downloading", "held", "failed"]),
    receivedBytes: z.number().int().nonnegative(),
    // Zero where the server never said how big the file is; a progress bar must not invent a denominator.
    totalBytes: z.number().int().nonnegative(),
    detail: z.string().optional(),
});
export type LocalModelPrefetch = z.infer<typeof LocalModelPrefetchSchema>;

export const LocalModelFitSchema = z.object({
    // What this container may actually use: its cgroup cap where it has one, the machine's own RAM otherwise.
    memoryBytes: z.number().int().nonnegative(),
    // True when the number above is a container limit rather than the machine's: worth saying, since the host may look
    // much larger than what a model can have.
    memoryCapped: z.boolean(),
    // What a start is refused on: the sandbox's memory, by total. Only a model that cannot load at all is turned away.
    budgetBytes: z.number().int().nonnegative(),
    // What a model may take and still run at full speed: the sandbox's free memory, plus whatever its own local model
    // holds now, since a start stops it first. Both offers are sized against this. Zero means unmeasurable. Absent from
    // a daemon older than the distinction.
    fullSpeedBytes: z.number().int().nonnegative().optional(),
    // Whether llama-server is in this image. False means the local lane costs a rebuild before it can serve anything.
    serverReady: z.boolean(),
    options: z.array(LocalModelOptionFitSchema),
    // The two the connect view offers by name. Each is a model plus the window it was priced at, ready to be added
    // verbatim, and each runs at full speed; absent where nothing on the list does, which is an answer, not an error.
    instant: z.object({ model: z.string(), context: z.string() }).optional(),
    best: z.object({ model: z.string(), context: z.string() }).optional(),
    prefetch: LocalModelPrefetchSchema,
});
export type LocalModelFitResponse = z.infer<typeof LocalModelFitSchema>;

export const endpointsContract = {
    models: procedure
        .route({
            method: "GET",
            path: "/endpoints/{id}/models",
            summary: "Models a connected server offers",
            description:
                "Asks one configured model server what it serves. There is no built-in list and no fallback: what a server offers is knowable only by asking it, so an empty answer is the honest report that we could not.",
        })
        .input(CapabilityIdParamSchema)
        .output(ModelsSchema),
    // Read from the vendor with the key itself, held a short while: it moves with every turn, and the composer asks
    // again as each one ends.
    balance: procedure
        .route({
            method: "GET",
            path: "/endpoints/{id}/balance",
            summary: "What is left to spend on a connected API key",
            description:
                "Asks the vendor of one connected API key how much credit is left on it, the per-token counterpart of a sign-in's plan limits. Only some vendors tell an ordinary key (Moonshot, DeepSeek, and OpenRouter for a key with a cap of its own); for the rest, and for any server of your own, the answer is that nothing is known, never a zero. Held for half a minute, so asking again right away reads the same figure.",
        })
        .input(CapabilityIdParamSchema)
        .output(EndpointBalanceSchema),
    // Tested in the background once per model the endpoint lists; read here for the endpoint card's rows.
    toolCalls: procedure
        .route({
            method: "GET",
            path: "/endpoints/{id}/tool-calls",
            summary: "Which of a connected server's models can call tools",
            description:
                "Each model's tool-call test: one chat request offering one trivial tool, which the model either calls properly or does not. A model that failed runs its turns Lean. The sandbox tests every model it finds without a verdict in the background, one at a time per server, and again when the server's model list changes.",
        })
        .input(CapabilityIdParamSchema)
        .output(EndpointToolCallsSchema),
    testToolCalls: procedure
        .route({
            method: "POST",
            path: "/endpoints/{id}/tool-calls",
            summary: "Test whether one model can call tools",
            description:
                "Queues the tool-call test for one model the server lists, ahead of any background test, and answers at once with the server's checks, this model's marked as testing; read toolCalls again for its verdict. A local server can take minutes over it while it loads the model. Refused for a model the server does not list, and for one already kept to one-shot jobs.",
        })
        .input(CapabilityIdParamSchema.extend({ model: z.string().min(1).describe("The model, by the id the server lists it under.") }))
        .output(EndpointToolCallsSchema),
    trial: procedure
        .route({
            method: "GET",
            path: "/endpoints/trial/status",
            summary: "What is left of the free trial",
            description:
                "The allowance, what has been used, when it resets, and which model actually answered the last message. Not being available is the ordinary answer rather than a failure: most sandboxes run against a platform that offers no trial at all.",
        })
        .output(TrialStatusSchema),
    // Sized against this machine rather than a table in the browser, because the numbers that matter (a cgroup cap, the
    // memory free now, weights already on disk) are only knowable in here.
    localModelFit: procedure
        .route({
            method: "GET",
            path: "/endpoints/local-model/fit",
            summary: "Which local models this machine can actually run",
            description:
                "The memory this sandbox may use, and every curated model priced two ways: whether it fits in the free memory and so runs at full speed, and whether it can load at all. The two the connect view offers, one that downloads in a minute and the best this machine runs at full speed, come from the first; a start is refused only on the second. These run on the sandbox's CPU; a GPU model is a server on the host, which hostServers finds.",
        })
        .output(LocalModelFitSchema),
    // A GPU model runs in a server on the computer that hosts the sandbox, never inside it; this finds the ones already
    // running, so pointing at one is a press rather than a form.
    hostServers: procedure
        .route({
            method: "GET",
            path: "/endpoints/host-servers",
            summary: "Model servers already running on the computer that hosts this sandbox",
            description:
                "Asks the usual ports of the hosting computer (Ollama 11434, LM Studio 1234, llama.cpp 8080, vLLM 8000) for their model list, as the container reaches them at host.docker.internal. Only servers that answer with models are listed, each with the connection that already points at it, if one does. Nothing is added.",
        })
        .output(HostModelServersSchema),
    // Ollama fixes a model's window when it loads it, and its OpenAI-compatible API takes none per request; a second
    // model with the window written into it is the way to a larger one that needs no change to how the server is
    // started. It writes to the owner's server, so it is only ever a press.
    largerWindow: procedure
        .route({
            method: "POST",
            path: "/endpoints/{id}/larger-window",
            summary: "Give a model on your Ollama a larger context window",
            description:
                "Makes a second model on a connected Ollama server from one it already has, the same weights under a new name with a larger context window written into it, and answers with the new model's id and the server's list read again. The weights are shared, so it costs no download and no disk, but a larger window takes more memory once the model runs. Only the windows offered for that model are accepted (32k, 64k and 128k, none above what its weights were trained for). Refused for a server that is not Ollama.",
        })
        .input(LargerWindowInputSchema)
        .output(LargerWindowSchema),
    // Start or stop fetching the instant model's weights before anyone has asked for them, so the first local turn does
    // not begin with a download. Idempotent: starting twice joins the transfer already running.
    localModelPrefetch: procedure
        .route({
            method: "POST",
            path: "/endpoints/local-model/prefetch",
            summary: "Fetch the small model's weights ahead of being asked",
            description:
                "Downloads the curated instant model into the workspace cache so that adding it later costs nothing. Stopping leaves the part file, so a later start resumes from where this one stopped rather than beginning again.",
        })
        .input(z.object({ action: z.enum(["start", "stop"]) }))
        .output(LocalModelPrefetchSchema),
    // The way back from a download: a model's weights take gigabytes, and neither removing its card nor stopping a
    // prefetch frees them (both keep the file so the next start costs nothing).
    localModelDelete: procedure
        .route({
            method: "POST",
            path: "/endpoints/local-model/delete",
            summary: "Delete a local model's downloaded weights",
            description:
                "Deletes one curated model's weights from the workspace cache, a half-finished download included, and stops a transfer still running on them. Refused while a local model connection still runs on those weights: remove it first. Answers with the machine's fit as it now stands, so the lane redraws without asking again.",
        })
        .input(z.object({ model: z.string().min(1) }))
        .output(LocalModelFitSchema),
};
