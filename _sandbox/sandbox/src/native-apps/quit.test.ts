import type { ProcessInfo } from "./debian/system.js";
import { familyOf, quit, type QuitPlace, type QuitTimes, type QuitWindow } from "./quit.js";

const process_ = (pid: number, parent: number, group = pid): ProcessInfo => ({ pid, parent, group, exe: `/usr/bin/p${pid}`, argv: [] });
const main = (id: string, pid: number): QuitWindow => ({ id, pid, over: false });
const dialog = (id: string, pid: number): QuitWindow => ({ id, pid, over: true });

const QUICK: QuitTimes = { ask: 200, windowless: 20, end: 40, look: 2 };

// A desktop in memory: what closing a window or a signal does to it is each test's own.
const fakePlace = (processes: ProcessInfo[], windows: QuitWindow[], act: { close?: (id: string) => void; signal?: (pid: number, signal: string) => void } = {}) => {
    const did: string[] = [];
    const drop = <T>(list: T[], gone: (each: T) => boolean): void => {
        list.splice(0, list.length, ...list.filter((each) => !gone(each)));
    };
    const place: QuitPlace = {
        processes: async () => [...processes],
        windows: async () => [...windows],
        close: async (id) => {
            did.push(`close ${id}`);
            (act.close ?? ((closed) => drop(windows, (window) => window.id === closed)))(id);
        },
        signal: (pid, signal) => {
            did.push(`${signal} ${pid}`);
            (act.signal ?? ((ended) => drop(processes, (each) => each.pid === ended)))(pid, signal);
        },
    };
    return { place, did, endAll: () => drop(processes, () => true), closeAll: () => drop(windows, () => true) };
};
const app = (): number[] => [10];

describe("familyOf", () => {
    test("is the app's processes and all they started, never this daemon or what it runs under", () => {
        const table = [process_(1, 0), process_(5, 1), process_(10, 1), process_(11, 10), process_(12, 11), process_(20, 5)];
        expect([...familyOf(table, [10], 5)]).toEqual([10, 11, 12]);
        expect([...familyOf(table, [5, 1], 5)]).toEqual([]);
        expect([...familyOf(table, [99], 5)]).toEqual([]);
    });
});

describe("quit", () => {
    test("closes the app's dialogs before its windows, and nobody else's", async () => {
        const windows = [main("0x1", 10), dialog("0x2", 11), main("0x3", 99)];
        const fake = fakePlace([process_(10, 1), process_(11, 10), process_(99, 1)], windows, {
            close: (id) => {
                windows.splice(windows.findIndex((window) => window.id === id), 1);
                if (id === "0x1") {
                    fake.endAll();
                }
            },
        });
        expect(await quit(fake.place, app, false, QUICK)).toEqual({ running: false });
        expect(fake.did).toEqual(["close 0x2", "close 0x1"]);
    });

    test("leaves an app that asks something back alone, and answers the window it asks over", async () => {
        const windows = [main("0x1", 10)];
        const fake = fakePlace([process_(10, 1)], windows, { close: () => void windows.push(dialog("0x9", 10)) });
        expect(await quit(fake.place, app, false, QUICK)).toEqual({ running: true, window: "0x1" });
        expect(fake.did).toEqual(["close 0x1"]);
    });

    test("tells one that closed its windows and stayed to end", async () => {
        const fake = fakePlace([process_(10, 1), process_(11, 10)], [main("0x1", 10)]);
        expect(await quit(fake.place, app, false, QUICK)).toEqual({ running: false });
        expect(fake.did).toEqual(["close 0x1", "SIGTERM 10", "SIGTERM 11"]);
    });

    test("answers that one with no window here still runs, and ends it only when forced", async () => {
        const fake = fakePlace([process_(10, 1), process_(11, 10)], [], { signal: (_, signal) => void (signal === "SIGKILL" && fake.endAll()) });
        expect(await quit(fake.place, app, false, QUICK)).toEqual({ running: true });
        expect(fake.did).toEqual([]);
        expect(await quit(fake.place, app, true, QUICK)).toEqual({ running: false });
        expect(fake.did.slice(0, 3)).toEqual(["SIGTERM 10", "SIGTERM 11", "SIGKILL 10"]);
    });

    test("a window that ignores its close leaves the app running", async () => {
        const fake = fakePlace([process_(10, 1)], [main("0x1", 10)], { close: () => undefined });
        expect(await quit(fake.place, app, false, QUICK)).toEqual({ running: true, window: "0x1" });
        expect(await quit(fake.place, () => [404], false, QUICK)).toEqual({ running: false });
    });
});
