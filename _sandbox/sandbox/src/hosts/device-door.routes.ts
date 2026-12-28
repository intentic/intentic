import { errorMessage } from "@intentic/base/errors";
import type { Context } from "hono";
import { z } from "zod";
import { MAX_STOP_GRACE_SECONDS, RunBuiltFromSchema } from "@intentic/sandbox-contract/schemas/run-targets";
import { DialHostSchema } from "@intentic/sandbox-contract/schemas/device-artifacts";
import { type DeviceFeature, deviceSupports } from "@intentic/sandbox-contract/schemas/hosts";
import type { AppEnv } from "../app-env.js";
import type { Services } from "../composition.js";
import { callTool } from "./device-reports.js";
import type { HostClient } from "./host-peer.js";
import { phoneLeaseGate } from "./android/phone-lease-gate.js";
import { hostCallGate } from "./host-call-gate.js";
import type { PeerCallGate } from "../peers/peer-routes.js";
import { hostGuardsOf } from "../peers/peer-doors.routes.js";
import { startedRun } from "./runs/device-runs.js";
import { defineRawRoutes } from "../http/raw-route-server.js";
import { opt } from "../opt.js";
import { turnClaimOf, unprovenTurnWords } from "../seams/workload-stamp.js";
import { notConnected } from "../system/listeners/own-link.js";

// WHO MAY ACT ON ONE OF THE OWNER'S COMPUTERS FROM A SHELL IN THE SANDBOX: the `devices` command's routes (push a build,
// start it, reach its ports). Two callers, one rule each:
// - an agent's shell: the conversation it names, believed only with its turn's proof (seams/workload-stamp.ts), must have
//   a live turn that mounts that computer, so a role that withholds a computer withholds these too. (2026-11-24) Every
//   turn presents the same agent token, so a bare name once let one conversation act as another that mounts the
//   computer. A shell naming none is refused rather than read as the one live turn: an agent that unset its stamp
//   makes the same call, and a person's terminal has the run grant below;
// - a run the owner started from the editor (`runs.start`): its terminal carries a grant minted for that one computer,
//   which ends with the run.
// What the computer itself allows is still the computer's to say: its switches are checked there, on every call.
// The run grants themselves are minted in device-door.ts.

export type DoorServices = Pick<Services, "conversations" | "hostHub" | "turnMounts" | "runGrants">;

// Undefined when the caller may act on `device`; otherwise the refusal to answer with.
export const refusalFor = (services: DoorServices, c: Context<AppEnv>, device: string): { status: 400 | 403; error: string } | undefined => {
    const grant = c.req.header("x-intentic-run-grant");
    if (grant !== undefined && grant !== "") {
        return services.runGrants.allows(grant, device)
            ? undefined
            : {
                  status: 403,
                  error: `this run may act on its own computer only, and only while it lasts; "${device}" is not it, or the run has ended`,
              };
    }
    const claim = turnClaimOf((name) => c.req.header(name));
    if (claim.kind === "none") {
        return { status: 400, error: "no conversation named: run this from an agent's shell, or from a run started in the editor" };
    }
    if (claim.kind === "unproven") {
        return { status: 403, error: unprovenTurnWords(claim.named) };
    }
    const { conversationId } = claim;
    if (!services.turnMounts.reaches(conversationId, { kind: "device", id: device })) {
        return {
            status: 403,
            error: `this conversation's turn does not reach a device called "${device}": use a computer whose tools this turn has (mcp__<name>__…)`,
        };
    }
    return undefined;
};

const computerAway = (device: string): string => notConnected(device, "the computer is asleep, offline, or its agent isn't running");

// The client of a computer the caller may act on, that is connected and whose agent has `feature`, or the refusal to answer with.
export const reachedClient = (
    services: DoorServices,
    c: Context<AppEnv>,
    device: string,
    feature: DeviceFeature,
    words: { readonly take: string; readonly again: string },
): { readonly client: HostClient } | { readonly status: 400 | 403 | 409; readonly error: string } => {
    const refused = refusalFor(services, c, device);
    if (refused !== undefined) {
        return refused;
    }
    const client = services.hostHub.client(device);
    if (client === undefined || !services.hostHub.online(device)) {
        return { status: 409, error: computerAway(device) };
    }
    if (!deviceSupports(services.hostHub.state(device).facts, feature)) {
        return { status: 409, error: `the agent on "${device}" is too old to ${words.take}: update it there (\`intentic-machine upgrade\`) and ${words.again} again` };
    }
    return { client };
};

// Who is calling, as a run's records say it ("started by", "stopped by"): a run the owner started from the editor holds a
// grant; an agent's shell names its conversation; anything else is a terminal in the sandbox.
export const RUN_VIEW = "the Apps view";

export const callerName = (c: Context<AppEnv>): string => {
    const grant = c.req.header("x-intentic-run-grant");
    if (grant !== undefined && grant !== "") {
        return RUN_VIEW;
    }
    const named = c.req.header("x-intentic-conversation");
    return named !== undefined && named !== "" ? `conversation ${named}` : "a terminal in the sandbox";
};

const StartSchema = z
    .object({
        program: z.string().min(1).max(1000),
        // The sandbox's own bookkeeping, not app_start's: the repository a `devices run` came from, and the ports it
        // opened for the program (`reach`), closed again when the program is stopped.
        repo: z.string().max(500).optional(),
        reach: z.array(z.int().min(1).max(65535)).max(16).optional(),
        // What `devices run` built it from, kept beside the run for the Apps view (RunBuiltFromSchema).
        builtFrom: RunBuiltFromSchema.optional(),
        args: z.array(z.string().max(4000)).max(100).optional(),
        env: z.record(z.string(), z.string().max(4000)).optional(),
        cwd: z.string().max(1000).optional(),
        name: z.string().max(100).optional(),
        isolated: z.boolean().optional(),
        network: z.boolean().optional(),
        stopGraceSeconds: z.int().min(1).max(MAX_STOP_GRACE_SECONDS).optional(),
    })
    .strict();

// `host`: a host the device's own network reaches, dialled by the device (device-tunnels.ts); absent, its loopback.
const TunnelSchema = z.object({ port: z.int().min(1).max(65535), as: z.int().min(1).max(65535).optional(), host: DialHostSchema.optional() }).strict();

export const bodyOf = async <T>(c: Context<AppEnv>, schema: z.ZodType<T>): Promise<{ ok: true; value: T } | { ok: false; error: string }> => {
    // A body that is not JSON is read as none, which the schema then refuses by name; any other failure is not the caller's.
    const raw: unknown = await c.req.json().catch((error: unknown) => {
        if (error instanceof SyntaxError) {
            return undefined;
        }
        throw error;
    });
    const parsed = schema.safeParse(raw);
    return parsed.success
        ? { ok: true, value: parsed.data }
        : {
              ok: false,
              error: `bad request: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ")}`,
          };
};

export type DeviceDoorServices = DoorServices & Pick<Services, "deviceTunnels" | "deviceRuns">;

// The conversation a caller refusalFor admitted acts for: the one its turn proves, or none for a run from the editor.
const callingConversation = (c: Context<AppEnv>): string | undefined => {
    const grant = c.req.header("x-intentic-run-grant");
    if (grant !== undefined && grant !== "") {
        return undefined;
    }
    const claim = turnClaimOf((name) => c.req.header(name));
    return claim.kind === "proven" ? claim.conversationId : undefined;
};

// `gate` is the owner's policy on every call headed for their computer (host-call-gate.ts), the one an agent's own
// app_start meets on the MCP door. (2026-12-02) This door once called the device's app_start with no gate at all, so
// `devices run rog -- sh -c 'rm -rf ~'` skipped the judge, Secure, the tainted-turn queue and the home-folder floor.
export const createDeviceDoorRoutes = (services: DeviceDoorServices, gate: PeerCallGate) => ({
    // POST /devices/{name}/apps: the device's own app_start, for a shell (`devices run`); it answers as the tool does.
    start: async (c: Context<AppEnv>): Promise<Response> => {
        const device = c.req.param("name") ?? "";
        const refused = refusalFor(services, c, device);
        if (refused !== undefined) {
            return c.json({ error: refused.error }, refused.status);
        }
        const body = await bodyOf(c, StartSchema);
        if (!body.ok) {
            return c.json({ error: body.error }, 400);
        }
        const { repo, reach, builtFrom, ...start } = body.value;
        // Judged as the same app_start sent over the MCP door would be: its answer (asked, queued, refused, the floor)
        // is said as the device's own refusal is, and nothing reaches the machine before it lets the call go.
        const held = await gate(
            { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "app_start", arguments: start } },
            { id: device, conversationId: callingConversation(c) },
        );
        if (held !== undefined && "refusal" in held) {
            return c.json({ error: held.refusal }, 409);
        }
        try {
            const { text, refused: toolRefused } = await callTool(services, device, "app_start", start, AbortSignal.timeout(60_000));
            if (toolRefused) {
                return c.json({ error: text }, 409);
            }
            const run = startedRun(text);
            if (run === undefined) {
                return c.json({ device, text });
            }
            services.deviceRuns.started(device, run.id, {
                name: start.name ?? run.id.replace(/-[0-9a-f]{6}$/, ""),
                repo,
                ports: reach ?? [],
                ended: run.ended,
                stopGraceSeconds: start.stopGraceSeconds,
                startedBy: callerName(c),
                builtFrom,
            });
            return c.json({ device, text, id: run.id, ended: run.ended });
        } catch (error) {
            return c.json({ error: errorMessage(error) }, 502);
        }
    },
    // POST /devices/{name}/tunnels {port, as?, host?}: the device's 127.0.0.1:<port>, or <host>:<port> as the device reaches
    // it, at the sandbox's 127.0.0.1:<as ?? port>.
    openTunnel: async (c: Context<AppEnv>): Promise<Response> => {
        const device = c.req.param("name") ?? "";
        const refused = refusalFor(services, c, device);
        if (refused !== undefined) {
            return c.json({ error: refused.error }, refused.status);
        }
        const body = await bodyOf(c, TunnelSchema);
        if (!body.ok) {
            return c.json({ error: body.error }, 400);
        }
        try {
            return c.json(await services.deviceTunnels.open(device, body.value.port, body.value.as, { host: body.value.host }));
        } catch (error) {
            return c.json({ error: errorMessage(error) }, 409);
        }
    },
    // DELETE /devices/{name}/tunnels/{port}?host=<host>
    closeTunnel: async (c: Context<AppEnv>): Promise<Response> => {
        const device = c.req.param("name") ?? "";
        const refused = refusalFor(services, c, device);
        if (refused !== undefined) {
            return c.json({ error: refused.error }, refused.status);
        }
        const port = Number(c.req.param("port"));
        return c.json({ closed: await services.deviceTunnels.close(device, port, c.req.query("host") || undefined) });
    },
    // GET /devices/tunnels: every tunnel open now.
    listTunnels: (c: Context<AppEnv>): Response => c.json({ tunnels: services.deviceTunnels.list() }),
    // GET /devices/{name}/facts: what the computer said of itself when it connected (its `describe`): the OS, the shell,
    // its home, the folders it allows and its WSL distros, so `devices exec` writes for that shell and keeps its mirror
    // inside those folders.
    facts: (c: Context<AppEnv>): Response => {
        const device = c.req.param("name") ?? "";
        const refused = refusalFor(services, c, device);
        if (refused !== undefined) {
            return c.json({ error: refused.error }, refused.status);
        }
        const facts = services.hostHub.state(device).facts;
        if (facts === undefined || !services.hostHub.online(device)) {
            return c.json({ error: computerAway(device) }, 409);
        }
        const { os, arch, shell, home, roots, wsl, wslDistros } = facts;
        return c.json({ device, os, arch, shell, home, roots, ...opt("wsl", wsl), ...opt("wslDistros", wslDistros) });
    },
});

// The rest of the `devices` command, and a device's end of a `devices reach` tunnel, redeeming its one-time ticket.
export const deviceDoorRawRoutes = defineRawRoutes((services: Services) => {
    const deviceDoor = createDeviceDoorRoutes(services, phoneLeaseGate(services, hostCallGate(services, hostGuardsOf(services))));
    return {
        "POST /devices/{name}/apps": deviceDoor.start,
        "POST /devices/{name}/tunnels": deviceDoor.openTunnel,
        "DELETE /devices/{name}/tunnels/{port}": deviceDoor.closeTunnel,
        "GET /devices/tunnels": deviceDoor.listTunnels,
        "GET /devices/{name}/facts": deviceDoor.facts,
        "GET /system/hosts/tunnel": services.deviceTunnels.route,
    };
});
