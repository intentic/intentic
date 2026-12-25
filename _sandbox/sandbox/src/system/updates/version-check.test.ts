import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { CHASE_DELAYS_MS, latestVersion, noticeSeenVersions, onLatestVersion, refreshLatestVersion, STABLE_ASKS, watchStableOnce } from "./version-check.js";

afterEach(() => {
    unstubAllGlobals();
});

// GitHub's latest release and what `:stable` names, as the registry would answer for them, every request noted in `asked`.
const releaseOut = (release: { github: string; stable: string }, asked: string[] = []) =>
    stubGlobal("fetch", async (url: string) => {
        asked.push(url);
        if (url.endsWith("/releases/latest")) {return new Response(JSON.stringify({ tag_name: `v${release.github}` }), { status: 200 });}
        if (url.includes("/token?")) {return new Response(JSON.stringify({ token: "read-only" }), { status: 200 });}
        const digest = url.endsWith("/stable") ? `sha256:${release.stable}` : `sha256:${url.slice(url.lastIndexOf("/") + 1)}`;
        return new Response(null, { status: 200, headers: { "docker-content-digest": digest } });
    });

// "Update now" restarted onto the image the sandbox already had and still read "update available": a version `ic` cannot
// pull yet is not offered, and the last one it can stays offered meanwhile.
test("a GitHub release ahead of the stable image is not offered, and the published one stays", async () => {
    const offered: (string | undefined)[] = [];
    for (const release of [{ github: "9.9.9", stable: "9.9.9" }, { github: "9.9.10", stable: "9.9.9" }, { github: "9.9.10", stable: "9.9.10" }]) {
        releaseOut(release);
        await refreshLatestVersion();
        offered.push(latestVersion());
    }
    expect(offered).toEqual(["9.9.9", "9.9.9", "9.9.10"]);
});

// A wait that runs at once, recording the delay each look asked for.
const immediateTimers = () => {
    const delays: number[] = [];
    const wait = (run: () => void, ms: number): (() => void) => {
        delays.push(ms);
        const timer = setTimeout(run, 0);
        return () => clearTimeout(timer);
    };
    return { delays, wait };
};

const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 20; turn += 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, 1));
    }
};

// The desktop installer read 1.345.0 while the sandbox beside it read "up to date" for most of an hour: a computer
// dialling in on a newer release is proof one is out, and is looked for now.
test("a computer on a newer release than any known starts a look at once, and the update card hears of it", async () => {
    releaseOut({ github: "20.0.0", stable: "20.0.0" });
    await refreshLatestVersion();
    const heard: string[] = [];
    const stop = onLatestVersion((version) => heard.push(version));
    const timers = immediateTimers();
    try {
        releaseOut({ github: "20.0.1", stable: "20.0.1" });
        noticeSeenVersions(["19.0.0", "20.0.1"], "20.0.0", timers.wait);
        await settle();
    } finally {
        stop();
    }
    expect(latestVersion()).toBe("20.0.1");
    expect(heard).toEqual(["20.0.1"]);
    expect(timers.delays).toEqual([0]);
});

test("a release the computer has before `:stable` does is looked for again on a backoff, then left to the hourly check", async () => {
    releaseOut({ github: "21.0.0", stable: "20.0.1" });
    await refreshLatestVersion();
    expect(latestVersion()).toBe("20.0.1");
    const timers = immediateTimers();
    noticeSeenVersions(["21.0.0"], "20.0.1", timers.wait);
    await settle();
    expect(timers.delays).toEqual([...CHASE_DELAYS_MS]);
    expect(latestVersion()).toBe("20.0.1");
});

// Two sandboxes on one machine read 1.427.0 and 1.426.0 "up to date" for most of an hour, each on its own hourly clock:
// `:stable` is watched in between, costing GitHub's 60-an-hour budget only once it has moved.
const askedGithub = (asked: readonly string[]): number => asked.filter((url) => url.endsWith("/releases/latest")).length;

test("a `:stable` still where GitHub's answer put it asks GitHub nothing", async () => {
    const asked: string[] = [];
    releaseOut({ github: "30.0.0", stable: "30.0.0" }, asked);
    await refreshLatestVersion();
    asked.length = 0;
    await watchStableOnce();
    await watchStableOnce();
    expect(askedGithub(asked)).toBe(0);
    expect(asked.length).toBeGreaterThan(0);
});

test("a moved `:stable` asks GitHub at each look until its latest flag names the release, then offers it", async () => {
    const asked: string[] = [];
    const state = { github: "31.0.0", stable: "31.0.0" };
    releaseOut(state, asked);
    await refreshLatestVersion();
    const heard: string[] = [];
    const stop = onLatestVersion((version) => heard.push(version));
    try {
        asked.length = 0;
        // The release moved `:stable` and has not flagged itself latest yet.
        state.stable = "31.1.0";
        await watchStableOnce();
        expect(askedGithub(asked)).toBe(1);
        expect(latestVersion()).toBe("31.0.0");
        state.github = "31.1.0";
        await watchStableOnce();
        expect(latestVersion()).toBe("31.1.0");
        expect(heard).toEqual(["31.1.0"]);
        asked.length = 0;
        await watchStableOnce();
        expect(askedGithub(asked)).toBe(0);
    } finally {
        stop();
    }
});

test("a `:stable` GitHub never names costs at most STABLE_ASKS questions, then is left to the hourly refresh", async () => {
    const asked: string[] = [];
    releaseOut({ github: "32.0.0", stable: "32.0.0" }, asked);
    await refreshLatestVersion();
    releaseOut({ github: "32.0.0", stable: "moved-by-hand" }, asked);
    asked.length = 0;
    for (let look = 0; look < STABLE_ASKS + 3; look += 1) {
        await watchStableOnce();
    }
    expect(askedGithub(asked)).toBe(STABLE_ASKS);
    expect(latestVersion()).toBe("32.0.0");
});

