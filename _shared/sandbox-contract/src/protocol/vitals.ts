// The sandbox's proof of life, which intentic-netd answers itself on the daemon's own address and never forwards to
// Node: whether Node is up, how long its event loop takes to answer netd's ping, how often netd restarted it,
// how long the container has run, and its pressure stall. The daemon's heartbeat on /events rides Node's event loop,
// so a busy sandbox and a dead one look alike from there; this route tells them apart, and from both a daemon that is up
// with parts of it still closed (`boot`). The Blood package `browser-wire`
// is the definition (SandboxVitals), and wire-manifests.test.ts holds the path here to the manifest it writes.

import { z } from "zod";
import type { BootStanding, BootVitals, NodeLink, Pressure, SandboxVitals } from "../netd/generated/browser-wire.js";

export type { BootVitals, NodeLink, Pressure, SandboxVitals };

// A plain GET any origin may read, answered by netd whatever state Node is in. The route is registered as
// `netd: true` in raw-routes.ts, so the daemon serves none.
export const VITALS_PATH = "/system/vitals";

// Where netd also writes them inside the container, for a host that reaches the container but not its address (the
// platform through Fly's exec): a daemon that dies before it names netd's ports leaves netd listening on nothing, and
// this file is then the only count of its restarts. browser-wire's VITALS_FILE.
export const VITALS_FILE = "/run/intentic/vitals.json";

// Every state, so a new one in netd's enum fails this file's typecheck until it is read here too.
const NODE_LINKS = { starting: "starting", up: "up", restarting: "restarting" } as const satisfies { readonly [K in NodeLink]: K };

const BOOT_STANDINGS = { opening: "opening", stuck: "stuck" } as const satisfies { readonly [K in BootStanding]: K };

const BootVitalsSchema = z.object({
    state: z.enum(BOOT_STANDINGS),
    opening: z.array(z.string()),
    step: z.string().exactOptional(),
    forS: z.number().int().nonnegative(),
});

const PressureSchema = z.object({ cpu: z.number(), memory: z.number(), io: z.number() });

// Lenient where a figure is only a detail: a lag or a pressure it cannot read is unknown, and the rest still stands.
const VitalsSchema = z.object({
    node: z.enum(NODE_LINKS),
    lagMs: z.number().nonnegative().nullable().catch(null),
    restarts: z.number().int().nonnegative(),
    uptimeS: z.number().int().nonnegative(),
    pressure: PressureSchema.nullable().catch(null),
    // Left out where it cannot be read: a standing a later netd adds is unknown, not a daemon that is not answering.
    boot: BootVitalsSchema.optional().catch(undefined),
});

// A response body as `Response.json()` hands it over: any JSON value, not yet known to be netd's answer.
type JsonBody = string | number | boolean | null | readonly JsonBody[] | { readonly [key: string]: JsonBody };

// netd's answer, or undefined for anything else: an older sandbox forwards the path to Node, which answers 404 or
// an HTML page, and an edge in between may answer for a box that is not there.
export const parseVitals = (body: JsonBody): SandboxVitals | undefined => {
    const parsed = VitalsSchema.safeParse(body);
    if (!parsed.success) {
        return undefined;
    }
    const { boot, ...vitals } = parsed.data;
    return boot === undefined ? vitals : { ...vitals, boot };
};
