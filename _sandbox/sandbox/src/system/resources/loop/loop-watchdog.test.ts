import pino from "pino";
import { activityCell } from "../../../seams/gates/activity.js";
import { onMachineWoke } from "../../../seams/sleep/machine-woke.js";
import { parseDnsSocketInodes, pausedFor, startLoopWatchdog } from "./loop-watchdog.js";

// Real /proc/net/udp rows, captured in the container. The remote column is little-endian hex, so Docker's
// embedded resolver at 127.0.0.11:53 reads as `0B00007F:0035`: that row is a lookup still awaiting an answer.
const UDP_TABLE = [
    "   sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops",
    "12722: 0100007F:EAE0 0B00007F:0035 01 00000000:00000000 00:00000000 00000000     0        0 215512445 2 000000003e3eb337 0",
    " 1854: 00000000:0044 00000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 211095487 2 0000000000000000 0",
    "12980: 0100007F:B2C1 0B00007F:0035 01 00000000:00000000 00:00000000 00000000     0        0 215512999 2 000000003e3eb338 0",
    "",
].join("\n");

test("picks out the inodes of in-flight DNS queries, skipping the header and non-DNS sockets", () => {
    expect(parseDnsSocketInodes(UDP_TABLE)).toEqual(["215512445", "215512999"]);
});

test("a table with no lookup open yields nothing: the quiet case must not read as a DNS stall", () => {
    const idle = UDP_TABLE.split("\n")
        .filter((line) => !line.includes(":0035"))
        .join("\n");
    expect(parseDnsSocketInodes(idle)).toEqual([]);
    expect(parseDnsSocketInodes("")).toEqual([]);
});

// 2026-11-19: a laptop's lid closed for four hours. Inside its VM the monotonic clock stood still and the wall clock was
// set right on waking, so the tick that saw it came back half a second late by one clock and four hours by the other.
test("a wall clock far ahead of the monotonic one is the machine stopped under the daemon, said as the gap it left", () => {
    const fourHours = 4 * 3_600_000;
    expect(pausedFor(fourHours + 500, 500)).toBe(fourHours);
});

test("ordinary ticks, a stall the monotonic clock saw too, and a clock set back are no pause", () => {
    expect(pausedFor(510, 500)).toBeUndefined();
    expect(pausedFor(30_000, 500)).toBeUndefined();
    expect(pausedFor(90_000, 90_000)).toBeUndefined();
    expect(pausedFor(-3_600_000, 500)).toBeUndefined();
});

test("a machine that slept under the daemon is said to whoever listens, once, and not on an ordinary tick", () => {
    jest.useFakeTimers();
    const watchdog = startLoopWatchdog(pino({ level: "silent" }));
    const woke = jest.fn();
    const unhear = onMachineWoke(woke);
    try {
        jest.advanceTimersByTime(500);
        expect(woke).not.toHaveBeenCalled();
        // The lid closed for four hours: the wall clock is set right on waking, the monotonic one stood still.
        jest.setSystemTime(Date.now() + 4 * 60 * 60 * 1000);
        jest.advanceTimersByTime(500);
        expect(woke).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(500);
        expect(woke).toHaveBeenCalledTimes(1);
        unhear();
        jest.setSystemTime(Date.now() + 4 * 60 * 60 * 1000);
        jest.advanceTimersByTime(500);
        expect(woke).toHaveBeenCalledTimes(1);
    } finally {
        watchdog.stop();
        jest.useRealTimers();
    }
});

// 2026-12-07: the half-second tick was most of what an idle daemon woke for. Following the daemon's activity, it ticks every
// thirty seconds while nothing runs and nobody is connected, and at full rate, from a tick at once, when either arrives.
test("idle, a sleep is heard within the slow tick; work or a person arriving hears it at once, and the pace is full again", () => {
    jest.useFakeTimers();
    const watchdog = startLoopWatchdog(pino({ level: "silent" }));
    const busy = activityCell();
    watchdog.follow(busy, activityCell());
    const woke = jest.fn();
    const unhear = onMachineWoke(woke);
    const sleepFourHours = (): void => jest.setSystemTime(Date.now() + 4 * 60 * 60 * 1000);
    try {
        // The tick armed before the hand-over ends at full rate; the one after it is idle.
        jest.advanceTimersByTime(500);
        sleepFourHours();
        jest.advanceTimersByTime(29_000);
        expect(woke).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1_000);
        expect(woke).toHaveBeenCalledTimes(1);
        // Asleep again, and a turn starts or an editor connects before the idle tick: the wake is told then.
        sleepFourHours();
        busy.set(true);
        expect(woke).toHaveBeenCalledTimes(2);
        sleepFourHours();
        jest.advanceTimersByTime(500);
        expect(woke).toHaveBeenCalledTimes(3);
        // Work over: the tick in flight ends at full rate, and the next waits the idle interval out.
        busy.set(false);
        jest.advanceTimersByTime(500);
        sleepFourHours();
        jest.advanceTimersByTime(29_000);
        expect(woke).toHaveBeenCalledTimes(3);
        jest.advanceTimersByTime(1_000);
        expect(woke).toHaveBeenCalledTimes(4);
    } finally {
        unhear();
        watchdog.stop();
        jest.useRealTimers();
    }
});

test("stopped, the watchdog leaves no timer behind and hears no more of the activity it followed", () => {
    jest.useFakeTimers();
    const before = jest.getTimerCount();
    const watchdog = startLoopWatchdog(pino({ level: "silent" }));
    const busy = activityCell();
    watchdog.follow(busy, busy);
    watchdog.stop();
    busy.set(true);
    try {
        expect(jest.getTimerCount()).toBe(before);
    } finally {
        jest.useRealTimers();
    }
});
