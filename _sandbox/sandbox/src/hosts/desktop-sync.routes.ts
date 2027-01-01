import { desktopSyncContract } from "@intentic/sandbox-contract/contracts/desktop-sync.contract";
import { orgTerminalRefusal } from "@intentic/sandbox-contract/policy/org-locks";
import { DeviceReportSchema } from "@intentic/sandbox-contract/schemas/devices";
import { implement } from "@orpc/server";
import { ensureMaintainer, isMaintainerBearer, orUnavailable, unavailableIfUnreadable } from "../auth/owner-gates.js";
import type { Services } from "../composition.js";
import { revokeCardlessHost } from "./host-peer.js";
import { createSyncSshRoute } from "./desktop-sync-ssh.js";
import type { OrpcContext } from "../app-env.js";
import { refusedWith } from "../http/refusal.js";
import type { SyncMode } from "../peers/enrollment.js";
import { defineRawRoutes } from "../http/raw-route-server.js";
import { deviceReportsFrom, fileInstallsFrom, recordDeviceReport, revokeFilesByName, revokeFilesByToken } from "./enrollment/file-access.js";
import { enrollKey } from "./enrollment/install-doors.js";
import { syncChangesRoute } from "./sync/sync-changes.js";

// Desktop sync's routes: the pairing the browser mints, whose mode a maintainer or the owner gets as "sync" and anyone
// below only ever as "mirror"; the watcher's reports; and the ways a computer's access to the files ends. Redeeming one is
// install-doors.ts's, transport desktop-sync-ssh.ts's.

// The person's side (contracts/desktop-sync.contract.ts). Whole Services, not a slice of it: revoking a machine reaches
// past desktop sync into the device door it may also hold, and that teardown runs the capability handler.
export const createDesktopSyncRoutes = (services: Services) => {
    const os = implement(desktopSyncContract).$context<OrpcContext>();
    return {
        status: os.status.handler(async () => {
            // Any collaborator may read state; the bearer middleware already blocked a non-member.
            // `available` is always true, since every sandbox serving this can also carry sync. Per-device holder state
            // lives on /system/devices; `machines` is each device's self-report and may be empty.
            const records = (await services.hosts.records()).value;
            const installs = fileInstallsFrom(records);
            return {
                enrolled: installs.length > 0,
                // Separate from `enrolled`: a ports-only mirror is an enrollment that holds none of this sandbox's files.
                syncing: installs.some(({ sync }) => sync.mode === "sync"),
                available: true,
                machines: deviceReportsFrom(records),
                stateCopy: services.stateCopy.status(),
            };
        }),
        // A caller the operating gate refuses is narrowed to mirror, not refused, and so is one whose organisation keeps
        // terminals to its admins: the files travel over this sandbox's sshd, which is a shell. Beside the token it mints a short code
        // the sync command carries instead (peers/redeem-codes.ts), handing out with it the local folder and takeover the
        // editor sent, if any: the person's own choices, on their way to their own sandbox and never the platform. No
        // body is today's request.
        pair: os.pair.handler(async ({ input: { query, body }, context }) => {
            const shell = orgTerminalRefusal(await services.orgPolicy.current(), context.identity?.email) === undefined;
            const mode: SyncMode = shell && (await isMaintainerBearer(services, context.headers)) ? (query.mode ?? "sync") : "mirror";
            const minted = services.syncPairings.mint(mode, context.identity?.email);
            const code = services.redeemCodes.mint(
                { kind: "sync", pairToken: minted.token, mode, syncDir: body?.syncDir, takeover: body?.takeover },
                minted.expiresIn,
            );
            return { ...minted, mode, code };
        }),
        // The operator's way out, one device at a time, matching DELETE /system/hosts/:id: no fleet-wide revoke, so cutting
        // off one laptop can't drop anyone else's mirror. Maintainer and up, the operating gate.
        revoke: os.revoke.handler(async ({ input: { machine }, context }) => {
            await ensureMaintainer(services, context.headers);
            // Its access to the files; and where its card is gone, which no screen lists, the whole of its enrollment, or
            // "revoked" would leave a live credential behind. Records this build cannot read refuse the revoke (503) rather
            // than answering "no device", which would read as done.
            return orUnavailable(async () => {
                const files = await revokeFilesByName(services, machine);
                const door = await revokeCardlessHost(services, machine);
                if (!files && !door) {
                    throw refusedWith(404, "no device is enrolled under that name");
                }
                services.syncPairings.forget();
                return { ok: true as const };
            });
        }),
    };
};

// The agent's side: its transport (this container's sshd as a byte stream, authorized via the ordinary grant table), and
// the exact-path doors its own credential opens. The merged devices view is a contract route (system.devices), so it
// arrives through the oRPC handler.
export const desktopSyncRawRoutes = defineRawRoutes((services: Services) => ({
    "GET /system/sync/ssh": createSyncSshRoute(services),
    "POST /system/authorized-key": (c) => enrollKey(c, services),
    // Filed on the same credential the ports poll uses (grants.ts scopes it to this route and that read).
    "POST /system/sync/report": async (c) => {
        const sync = c.req.header("x-intentic-sync") ?? "";
        const parsed = DeviceReportSchema.safeParse(await c.req.json().catch(() => undefined));
        if (!parsed.success) {
            return c.json({ error: "malformed report" }, 400);
        }
        return (await recordDeviceReport(services, sync, parsed.data))
            ? c.json({ ok: true })
            : c.json({ error: "unknown enrollment" }, 403);
    },
    "GET /system/sync/changes": syncChangesRoute(),
    // Agent's own way out: drops only the file access its sync token opens, and leaves its card's connection; exempt from the
    // bearer middleware. Over records this build cannot read the revoke is refused (503), never answered as one nobody holds.
    "DELETE /system/authorized-key": (c) =>
        unavailableIfUnreadable(c, async () => {
            if (!(await revokeFilesByToken(services, c.req.header("x-intentic-sync") ?? ""))) {
                return c.json({ error: "unknown enrollment" }, 404);
            }
            services.syncPairings.forget();
            return c.json({ ok: true });
        }),
}));
