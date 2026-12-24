import { capabilitiesOf, drawsNatively, pairHealthKey } from "@intentic/sandbox-contract/models/agent-catalog";
import { roleLadder } from "@intentic/sandbox-contract/models/model-setups";
import { DRAWING_PROVIDERS, drawingLoop } from "@intentic/sandbox-contract/models/providers/provider-traits";
import type { NativeProvider } from "@intentic/sandbox-contract/models/provider-specs";
import type { AgentLoop, ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import { runtimeHealth, type RuntimeHealth } from "../../providers/adapter-health.js";
import { connectedDrawing, ladderPinsNow } from "../../models/role-model.js";
import { oneMoreAfter } from "../../../seams/gates/while-holds.js";
import { onRuntimeChange } from "../../../seams/runtime-feed.js";

/* WHAT DRAWS A PICTURE (2026-12-14): the model role `image` ("Images", contract models/model-roles.ts), held to the models
   that can make one. Two kinds can: a coding agent whose loop has a picture tool of its own (contract provider-traits.ts
   `draws`: Codex's own loop on OpenAI's route), and since 2026-12-24 an image model on one of the owner's connections,
   which draws and does nothing else (connected-picture.ts). The role's setup is read as a preference: its models that
   draw, in its order, each on the loop it draws on; a setup naming none that draws (a preset usually opens on Claude, and
   a sandbox that placed its jobs before this one existed left it on none) falls back to the first provider that draws and
   can run now, on its catalog's default model. Never to a connection's: those are priced by the picture, and there are
   dozens, so one draws only where the setup holds it. Nothing that draws can run: there is no picture to make, and the
   `images` tool is not mounted (images-tools.ts). */

// The Images role's id, as the contract's table names it.
const IMAGE_ROLE = "image";

// A coding agent's model that draws, on the loop it draws on.
export interface LoopBackend {
    readonly provider: NativeProvider;
    readonly loop: AgentLoop;
    readonly model: string;
    readonly account?: string;
    readonly effort?: string;
}

// An image model on one of the sandbox's connections (`endpoint/<card>`), asked by the daemon itself.
export interface ConnectionBackend {
    readonly provider: string;
    readonly loop?: undefined;
    readonly model: string;
}

// One model a picture may be drawn on.
export type ImageBackend = LoopBackend | ConnectionBackend;

// The native provider a pin names, where it is one whose models draw.
const drawingProvider = (provider: string): NativeProvider | undefined => DRAWING_PROVIDERS.find((candidate) => candidate === provider);

/**
 * The models a picture is drawn on, in the order they are tried: the setup's pins that draw on a provider that can run
 * now, else the first such provider on its default model. Pure over what it is handed: `ready` is whether a provider's
 * drawing loop can run now, `defaults` its catalog's default model (absent when its catalog could not be read), and
 * `connected` the pins that name an image model on a connection.
 */
export const imageBackendsOf = (
    pins: readonly ModelPin[],
    ready: (provider: NativeProvider) => boolean,
    defaults: Partial<Readonly<Record<NativeProvider, string>>>,
    connected: readonly ModelPin[] = [],
): readonly ImageBackend[] => {
    const pinned = pins.flatMap((pin): ImageBackend[] => {
        if (connected.includes(pin)) {
            return [{ provider: pin.provider, model: pin.model }];
        }
        const provider = drawingProvider(pin.provider);
        // A pin naming no loop runs on the provider's own, which is the one it draws on; one naming another loop does not draw.
        const loop = provider === undefined ? undefined : drawingLoop(provider);
        if (provider === undefined || loop === undefined || !drawsNatively(provider, pin.harness ?? "native") || !ready(provider)) {
            return [];
        }
        return [{ provider, loop, model: pin.model, ...opt("account", pin.account), ...opt("effort", pin.effort) }];
    });
    if (pinned.length > 0) {
        return pinned;
    }
    const fallback = DRAWING_PROVIDERS.find((provider) => ready(provider) && defaults[provider] !== undefined);
    const loop = fallback === undefined ? undefined : drawingLoop(fallback);
    const model = fallback === undefined ? undefined : defaults[fallback];
    return fallback === undefined || loop === undefined || model === undefined ? [] : [{ provider: fallback, loop, model }];
};

// What the runtimes' health sweep last said of a provider's drawing loop (adapter-health.ts), the pair's own answer
// first: ready, or unknown (a probe that could not finish is available-but-unverified, as the picker reads it).
// Unavailable, or no sweep yet, is not ready.
export const drawingReadyIn = (health: RuntimeHealth | undefined, provider: NativeProvider): boolean => {
    const loop = drawingLoop(provider);
    if (health === undefined || loop === undefined) {
        return false;
    }
    const runtime = capabilitiesOf(provider, loop).runtime;
    const state = (health[pairHealthKey(runtime, provider)] ?? health[runtime])?.state;
    return state === "ready" || state === "unknown";
};

// Whether the Images job's setup names an image model of a connection, as last read (followConnectedDrawing).
let connectionDraws = false;

/** Whether anything this sandbox runs can draw now, from what was last read: no I/O, so a turn's mounts may ask it. */
export const picturesReadyNow = (): boolean => connectionDraws || DRAWING_PROVIDERS.some((provider) => drawingReadyIn(runtimeHealth(), provider));

// The job's setup as it stands, and its entries that name a connection's model that draws.
const imagePins = async (services: Services): Promise<{ readonly pins: readonly ModelPin[]; readonly connected: readonly ModelPin[] }> => {
    const pins = await ladderPinsNow(services, roleLadder(await services.sandboxSettings.get(), IMAGE_ROLE));
    return { pins, connected: await connectedDrawing(services, pins) };
};

/** Keeps picturesReadyNow's word on the connections: read once now, then whenever the setups (`settingsChanges`) or the cards move. */
export const followConnectedDrawing = (services: Services, settingsChanges: (listener: () => void) => () => void): (() => void) => {
    const read = oneMoreAfter(async () => {
        try {
            connectionDraws = (await imagePins(services)).connected.length > 0;
        } catch (error) {
            services.logger.warn({ err: error }, "pictures: could not read which connections draw, so what was known stands");
        }
    });
    void read();
    const stops = [
        settingsChanges(() => void read()),
        onRuntimeChange((domains) => {
            if (domains.includes("capabilities")) {
                void read();
            }
        }),
    ];
    return () => {
        for (const stop of stops) {
            stop();
        }
    };
};

// Whether a provider's drawing loop can run now, asked of its adapter live (a job is not on a turn's path).
const drawingReadyLive = async (services: Services, provider: NativeProvider): Promise<boolean> => {
    const loop = drawingLoop(provider);
    if (loop === undefined) {
        return false;
    }
    const adapter = services.adapters.for(provider, loop);
    // allow(silent-catch): a probe that throws is a loop that cannot draw now, which is the answer; the health sweep logs its own probes.
    const health = await (adapter.hostHealth?.(services, provider) ?? adapter.health(services)).catch(() => undefined);
    return health !== undefined && health.state !== "unavailable";
};

/** The models a picture is drawn on now, in order; empty when nothing this sandbox runs can draw. */
export const imageBackends = async (services: Services): Promise<readonly ImageBackend[]> => {
    const [{ pins, connected }, readiness] = await Promise.all([
        imagePins(services),
        Promise.all(DRAWING_PROVIDERS.map(async (provider) => [provider, await drawingReadyLive(services, provider)] as const)),
    ]);
    const ready = new Map(readiness);
    const defaults = Object.fromEntries(
        await Promise.all(
            DRAWING_PROVIDERS.filter((provider) => ready.get(provider) === true).map(async (provider) => {
                // allow(silent-catch): a catalog that cannot be read leaves the provider out of the fallback, never the setup's pins.
                const catalog = await services.providerCatalogs[provider].models().catch(() => undefined);
                return [provider, catalog?.default] as const;
            }),
        ),
    );
    return imageBackendsOf(pins, (provider) => ready.get(provider) === true, defaults, connected);
};
