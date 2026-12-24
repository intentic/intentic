import type { FromNode } from "@intentic/sandbox-contract/netd-wire";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import { pino } from "pino";
import type { TunnelReport } from "../netd/netd-link.js";
import type { PreviewDeps } from "../panels/preview-routes.js";
import { testConfig } from "../env.config.testing.js";
import { opt } from "../opt.js";
import { profileTraits } from "../system/boot/profile.js";
import { handTunnel, listenConfigOf, netdDoorRefusal, netdDoorServer, generationOf, tunnelReports } from "./netd-door.js";

describe(`the netd door's HTTP server`, () => {
    // A stall past a keep-alive timer let Node close a pooled socket netd had just written a request into; the
    // netd answered that request 502 (reproduced with a 5 s timer and an 8 s stall ending in the check phase).
    it(`leaves idleness and pace to netd, keeping no timer of its own`, () => {
        const server = netdDoorServer({} as PreviewDeps, { warn: () => undefined })({}, () => undefined);
        expect(server.keepAliveTimeout).toBe(0);
        expect(server.requestTimeout).toBe(0);
    });
});

describe(`who may take netd's sockets`, () => {
    const container = { role: { container: true, roots: true }, traits: { convergeHome: true } };
    const guest = { role: { container: false, roots: true }, traits: { convergeHome: true } };
    const netd = "/run/intentic/netd.sock";

    it(`lets the container's own daemon, and a local one, take them whatever else runs`, () => {
        expect(netdDoorRefusal({ ...container, controlPath: netd, ownerControlPath: () => netd })).toBeUndefined();
        const local = { role: { container: false, roots: true }, traits: { convergeHome: false } };
        expect(netdDoorRefusal({ ...local, controlPath: netd, ownerControlPath: () => netd })).toBeUndefined();
    });

    // 2026-10-05: a guest ran startNetdDoor, removed the owner's HTTP socket and listened in its place.
    it(`refuses a guest netd the live owner dials, or one it cannot tell`, () => {
        expect(netdDoorRefusal({ ...guest, controlPath: netd, ownerControlPath: () => netd })).toContain("guest");
        expect(netdDoorRefusal({ ...guest, controlPath: netd, ownerControlPath: () => null })).toContain("guest");
    });

    it(`lets a guest serve under a netd of its own, or where no live daemon owns the container`, () => {
        expect(netdDoorRefusal({ ...guest, controlPath: "/tmp/agent-run/netd.sock", ownerControlPath: () => netd })).toBeUndefined();
        expect(netdDoorRefusal({ ...guest, controlPath: netd, ownerControlPath: () => undefined })).toBeUndefined();
    });
});

describe(`the start netd says this daemon is`, () => {
    it(`is a positive whole number, or none from a netd that predates generations`, () => {
        expect(generationOf({ INTENTIC_NODE_GENERATION: "3" })).toBe(3);
        expect(generationOf({})).toBeUndefined();
        expect(generationOf({ INTENTIC_NODE_GENERATION: "0" })).toBeUndefined();
        expect(generationOf({ INTENTIC_NODE_GENERATION: "x" })).toBeUndefined();
    });
});

describe(`the ingress tunnel handed to netd`, () => {
    const logger = pino({ level: "silent" });
    const handed = (over: { readonly grant?: string; readonly standby?: { v: 1; since: number } } = {}) => {
        const told: FromNode[] = [];
        const config = { ...testConfig, ingress: { ...testConfig.ingress, url: "https://edge.test" }, sandbox: { ...testConfig.sandbox, grant: over.grant ?? "grant" } };
        const phase = { config, logger, traits: profileTraits({ ...config, sandbox: { ...config.sandbox, profile: "container" } }), ...opt("standby", over.standby) };
        return { told, door: handTunnel(phase, { tell: (message) => void told.push(message) }) };
    };

    // (2026-12-24) netd changes nothing for a tunnel it already holds, so a dead one is let go before it is dialled again.
    it(`is let go and dialled again around a sleep, on the same grant`, () => {
        const { told, door } = handed();
        expect(door.reach).toEqual({ by: "tunnel" });
        door.tunnel?.drop();
        door.tunnel?.dial();
        expect(told.map((message) => (message.kind === "tunnel" ? message.tunnel?.grant : message.kind))).toEqual(["grant", undefined, "grant"]);
        expect(told[2]).toEqual(told[0]);
    });

    it(`is nobody's to dial on a standby copy, or where nothing is dialled`, () => {
        expect(handed({ standby: { v: 1, since: 1 } }).door.tunnel).toBeUndefined();
        expect(handed({ grant: "" }).door.tunnel).toBeUndefined();
    });
});

describe(`netd's tunnel reports`, () => {
    const watch = () => {
        const lines: [string, string, unknown][] = [];
        const pushed: PushNotification[] = [];
        const withdrawn: PushNotification[] = [];
        const record =
            (level: string) =>
            (first: unknown, second?: string): void => {
                lines.push(typeof first === "string" ? [level, first, undefined] : [level, second ?? "", first]);
            };
        let cameUp = 0;
        const report = tunnelReports(
            { info: record("info"), warn: record("warn"), error: record("error") } as never,
            {
                notifyIfAway: (notification) => {
                    pushed.push(notification);
                    return Promise.resolve({ delivered: 1, failed: 0 });
                },
                withdraw: (notification) => {
                    withdrawn.push(notification);
                    return Promise.resolve({ delivered: 1, failed: 0 });
                },
            },
            () => {
                cameUp += 1;
            },
        );
        return { lines, pushed, withdrawn, report, cameUp: () => cameUp };
    };
    const dropped = (reason: string, refused?: TunnelReport["refused"]): TunnelReport => ({
        kind: "tunnel",
        connected: false,
        reason,
        ...(refused === undefined ? {} : { refused }),
    });

    // 2026-10-05: Node logged "the ingress tunnel dropped" with no reason, once a minute for four hours.
    it(`logs each drop with netd's reason, once per change`, () => {
        const { lines, report } = watch();
        report(true, { kind: "tunnel", connected: true });
        report(false, dropped("no frame from the far end in 46s"));
        report(false, dropped("no frame from the far end in 46s"));
        report(false, dropped("could not dial the edge: connection refused"));
        expect(lines).toEqual([
            ["info", "reachable: the ingress tunnel is registered", undefined],
            ["warn", "the ingress tunnel dropped", { reason: "no frame from the far end in 46s" }],
            ["warn", "the ingress tunnel dropped", { reason: "could not dial the edge: connection refused" }],
        ]);
    });

    // netd repeats the state to every hello; only the edge may make the reach reporter probe again.
    it(`tells the reach reporter once per time the tunnel comes up, not on each repeat`, () => {
        const { report, cameUp } = watch();
        report(true, { kind: "tunnel", connected: true });
        report(true, { kind: "tunnel", connected: true });
        expect(cameUp()).toBe(1);
        report(false, dropped("the edge refused the tunnel: 502 Bad Gateway"));
        report(false, dropped("the edge refused the tunnel: 502 Bad Gateway"));
        expect(cameUp()).toBe(1);
        report(true, { kind: "tunnel", connected: true });
        expect(cameUp()).toBe(2);
    });

    it(`raises one notification while another copy holds the tunnel, and replaces it once this one holds it again`, () => {
        const { lines, pushed, withdrawn, report } = watch();
        const elsewhere = { refusal: "elsewhere" as const, host: "omen (windows)" };
        report(false, dropped("held by another copy of this sandbox on omen (windows)", elsewhere));
        report(false, dropped("held by another copy of this sandbox on omen (windows)", elsewhere));
        expect(pushed).toHaveLength(1);
        expect(pushed[0]).toMatchObject({ tag: "tunnel-elsewhere", requireInteraction: true });
        expect(pushed[0]?.body).toContain("omen (windows)");
        expect(lines.some(([level, line]) => level === "warn" && line.includes("another copy of this sandbox is running on omen (windows)"))).toBe(
            true,
        );

        report(true, { kind: "tunnel", connected: true });
        expect(withdrawn).toHaveLength(1);
        expect(withdrawn[0]).toMatchObject({ tag: "tunnel-elsewhere", silent: true });
        report(true, { kind: "tunnel", connected: true });
        expect(withdrawn).toHaveLength(1);
    });

    // 2026-11-11: a copy on standby (system/standby/standby.ts) stood netd down; the owner hears which machine runs it, once.
    it(`raises one notification for a copy on standby, naming the machine that runs the sandbox`, () => {
        const { pushed, report } = watch();
        const superseded = { refusal: "superseded" as const, host: "z440 (linux)" };
        report(false, dropped("this copy is on standby: z440 (linux) runs this sandbox", superseded));
        report(false, dropped("this copy is on standby: z440 (linux) runs this sandbox", superseded));
        expect(pushed).toHaveLength(1);
        expect(pushed[0]?.body).toContain("This copy is on standby: z440 (linux) runs this sandbox");
    });

    it(`says once that the platform deleted this sandbox`, () => {
        const { lines, report } = watch();
        report(false, dropped("the platform deleted this sandbox", { refusal: "deleted" }));
        report(false, dropped("the platform deleted this sandbox", { refusal: "deleted" }));
        expect(lines.filter(([level]) => level === "error")).toHaveLength(1);
    });
});

describe(`the listen config netd is handed`, () => {
    const phase = { config: testConfig, traits: profileTraits(testConfig) };
    test(`names the owner's preview guard only while it is on`, () => {
        expect(`previewGuard` in listenConfigOf(phase, `0.0.0.0`)).toBe(false);
        const guard = { panels: true, ports: false, cookie: `__Host-intentic-preview-pass`, key: `k`, passPath: `/__intentic/preview-pass` };
        expect(listenConfigOf(phase, `0.0.0.0`, { previewGuard: guard }).previewGuard).toEqual(guard);
    });

    it(`carries the owner's domain, and nothing at all without one`, () => {
        expect(`ownDomain` in listenConfigOf(phase, `0.0.0.0`)).toBe(false);
        expect(listenConfigOf(phase, `0.0.0.0`, { ownDomain: `dev.acme.test` }).ownDomain).toBe(`dev.acme.test`);
    });
});
