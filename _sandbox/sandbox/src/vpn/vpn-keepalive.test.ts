import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { retryDelayMs, startVpnKeepAlive, type VpnKeepAliveDeps } from "./vpn-keepalive.js";
import type { VpnEntry } from "./vpn-links.js";

const entry = (id: string, autoConnect: "on" | "off" = "on"): VpnEntry => ({
    id,
    config: { provider: "wireguard", config: "[Interface]", autoConnect },
});

const silent = { info: () => undefined, warn: () => undefined };

// One fake machine: which tunnels exist, which are marked wanted, which are up, and every dial made against it.
const machine = (entries: VpnEntry[]) => {
    const marked = new Set(entries.map((e) => e.id));
    const up = new Set<string>();
    const dials: string[] = [];
    let refuse = false;
    const deps: VpnKeepAliveDeps = {
        entries: () => Promise.resolve(entries),
        marked: (e) => Promise.resolve(marked.has(e.id)),
        down: (e) => Promise.resolve(!up.has(e.id)),
        dial: (e) => {
            dials.push(e.id);
            if (refuse) {
                return Promise.reject(new Error("the gateway did not answer"));
            }
            up.add(e.id);
            return Promise.resolve();
        },
    };
    return {
        deps,
        marked,
        up,
        dials,
        refuseDials: (value: boolean) => {
            refuse = value;
        },
    };
};

describe("startVpnKeepAlive", () => {
    test("an auto-connect tunnel that dropped is redialled, and one still up is left alone", async () => {
        const m = machine([entry("systemeg"), entry("office")]);
        m.up.add("office");
        const watch = startVpnKeepAlive(m.deps, { logger: silent, checkMs: 1e9 });
        await watch.check();
        expect(m.dials).toEqual(["systemeg"]);
        await watch.check();
        expect(m.dials).toEqual(["systemeg"]);
        watch.stop();
    });

    test("a tunnel taken down on purpose (no up marker) or not set to auto-connect is never dialled", async () => {
        const m = machine([entry("systemeg"), entry("manual", "off")]);
        m.marked.delete("systemeg");
        const watch = startVpnKeepAlive(m.deps, { logger: silent, checkMs: 1e9 });
        await watch.check();
        expect(m.dials).toEqual([]);
        watch.stop();
    });

    test("a failing redial backs off instead of retrying every pass, and recovers once the gateway answers", async () => {
        let clock = 0;
        const m = machine([entry("systemeg")]);
        m.refuseDials(true);
        const watch = startVpnKeepAlive(m.deps, { logger: silent, checkMs: 1e9, now: () => clock });
        await watch.check();
        expect(m.dials).toHaveLength(1);
        clock += retryDelayMs(1) - 1;
        await watch.check();
        expect(m.dials).toHaveLength(1);
        clock += 1;
        await watch.check();
        expect(m.dials).toHaveLength(2);
        m.refuseDials(false);
        clock += retryDelayMs(2);
        await watch.check();
        expect(m.dials).toHaveLength(3);
        expect(m.up.has("systemeg")).toBe(true);
        watch.stop();
    });
});

// Every sandbox, VPN or none, used to read the manifest every 30 s; now the watch beats only while a tunnel is wanted up.
describe("the watch's beat", () => {
    test("stops once no tunnel is wanted up, and a tunnel dialled starts it again", async () => {
        jest.useFakeTimers();
        try {
            const m = machine([entry("systemeg")]);
            m.marked.delete("systemeg");
            let told: (() => void) | undefined;
            const intent = (listener: () => void): (() => void) => {
                told = listener;
                return () => {
                    told = undefined;
                };
            };
            const watch = startVpnKeepAlive({ ...m.deps, intent }, { logger: silent, checkMs: 30_000 });
            expect(jest.getTimerCount()).toBe(1);
            await watch.check();
            expect(jest.getTimerCount()).toBe(0);
            m.marked.add("systemeg");
            m.up.add("systemeg");
            told?.();
            await watch.check();
            expect(jest.getTimerCount()).toBe(1);
            m.up.delete("systemeg");
            await advanceTimersByTimeAsync(30_000);
            await watch.check();
            expect(m.dials).toEqual(["systemeg"]);
            watch.stop();
            expect([jest.getTimerCount(), told]).toEqual([0, undefined]);
        } finally {
            jest.useRealTimers();
        }
    });

    test("keeps going for a tunnel dialled while a pass that saw it down on purpose is still running", async () => {
        jest.useFakeTimers();
        try {
            const m = machine([entry("systemeg")]);
            m.marked.delete("systemeg");
            let told: () => void = () => undefined;
            const deps: VpnKeepAliveDeps = {
                ...m.deps,
                intent: (listener) => {
                    told = listener;
                    return () => undefined;
                },
                marked: async (e) => {
                    const wanted = m.marked.has(e.id);
                    m.marked.add(e.id);
                    told();
                    return wanted;
                },
            };
            const watch = startVpnKeepAlive(deps, { logger: silent, checkMs: 30_000 });
            await watch.check();
            expect(jest.getTimerCount()).toBe(1);
            watch.stop();
        } finally {
            jest.useRealTimers();
        }
    });
});
