import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { whileHostsConnected } from "./while-hosts.js";

// What runs only while one of the owner's computers is connected starts with the first, stops with the last, and starts
// again with the next: a sandbox no computer is connected to does not wake for it.

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

// Hosts as the hub holds them, each connect and drop said as the hub says it: a `hosts` change, out after its window.
const hub = () => {
    const connected: string[] = [];
    const said = (): void => {
        publishRuntimeChange("hosts");
        jest.advanceTimersByTime(1_000);
    };
    return {
        connected: () => connected,
        connect: (host: string) => {
            connected.push(host);
            said();
        },
        drop: (host: string) => {
            connected.splice(connected.indexOf(host), 1);
            said();
        },
    };
};

const counting = () => {
    const runs = { started: 0, stopped: 0 };
    return {
        runs,
        start: () => {
            runs.started += 1;
            return () => {
                runs.stopped += 1;
            };
        },
    };
};

test("nothing starts while no computer is connected", () => {
    const hosts = hub();
    const { runs, start } = counting();
    const stop = whileHostsConnected(hosts.connected, start);
    publishRuntimeChange("hosts");
    jest.advanceTimersByTime(1_000);
    expect(runs).toEqual({ started: 0, stopped: 0 });
    stop();
});

test("starts with the first computer, runs once however many connect, and stops with the last", () => {
    const hosts = hub();
    const { runs, start } = counting();
    const stop = whileHostsConnected(hosts.connected, start);
    hosts.connect("rog");
    hosts.connect("omen");
    expect(runs).toEqual({ started: 1, stopped: 0 });
    hosts.drop("rog");
    expect(runs).toEqual({ started: 1, stopped: 0 });
    hosts.drop("omen");
    expect(runs).toEqual({ started: 1, stopped: 1 });
    hosts.connect("rog");
    expect(runs).toEqual({ started: 2, stopped: 1 });
    stop();
    expect(runs).toEqual({ started: 2, stopped: 2 });
});

test("a computer already connected starts it at once, and the unsubscribe stops it", () => {
    const hosts = hub();
    hosts.connect("rog");
    const { runs, start } = counting();
    const stop = whileHostsConnected(hosts.connected, start);
    expect(runs).toEqual({ started: 1, stopped: 0 });
    stop();
    expect(runs).toEqual({ started: 1, stopped: 1 });
    hosts.drop("rog");
    hosts.connect("omen");
    expect(runs).toEqual({ started: 1, stopped: 1 });
});
