// The stage is read off a BOUNDED tail, so every case here is a window onto the middle of a build: never the first
// line, and often with the previous stage's last lines still in it.
import { compileFraction, readRebuildProgress, rebuildFraction, reweigh, stageStart } from "./devRebuildStages";

it(`reads turbo's task prefix as the compile, naming the package it is on`, () => {
    const read = readRebuildProgress([
        `@intentic/share-viewer:build: ✓ built in 1.40s`,
        `@intentic/sandbox:build: cache miss, executing 8848311d2133c319`,
    ]);

    expect(read).toEqual({ stage: `compile`, detail: `@intentic/sandbox`, layers: undefined });
});

it(`reads BuildKit's step counter as the image being built`, () => {
    const read = readRebuildProgress([`#12 [builder 4/9] RUN pnpm install`, `#12 DONE 3.4s`]);

    expect(read?.stage).toBe(`image`);
    expect(read?.layers).toEqual({ done: 4, total: 9 });
});

it(`moves off the compile the moment the prepare script says the trees are ready`, () => {
    const read = readRebuildProgress([`@intentic/cli:build: done`, `image trees ready in .image-out/`]);

    expect(read?.stage).toBe(`image`);
});

// Everything recreate.rs and preflight.rs say past the gate, as rog's log of 2026-12-24 has it. Each alone, since a tail may
// hold only the last of them; none of its words go under the step, which has room for a few and no use for an image's name.
it.each([
    `pre-flighting the state conversions of intentic-sandbox-dev-env-box:56efb36f2e47 on this sandbox's data (read-only)…`,
    `backed up box's state before the swap (snapshot 479bdfba).`,
    `recreating the sandbox from intentic-sandbox-dev-env-box:56efb36f2e47…`,
    `the agents' turns this restart cuts are picked up again once the sandbox is back.`,
    `waiting for the sandbox daemon to come up…`,
    `sandbox is live on intentic-sandbox-dev-env-box:56efb36f2e47 — docker logs -f intentic-sandbox-box`,
])(`reads "%s" as the restart, and keeps its words in the log`, (said) => {
    const read = readRebuildProgress([`#24 naming to docker.io/library/intentic-sandbox:dev`, `intentic: ${said}`]);

    expect(read).toEqual({ stage: `swap`, detail: undefined, layers: undefined });
});

// What docker or ic prints once the restart is on must not read as the image stage coming round again.
it(`stays on the swap whatever prints after it`, () => {
    const read = readRebuildProgress([
        `intentic: recreating the sandbox from intentic-sandbox-dev-env-box:56efb36f2e47…`,
        `#3 [stage-1 2/4] RUN apt-get install -y ripgrep`,
        `intentic:   Converging agent skills…`,
    ]);

    expect(read?.stage).toBe(`swap`);
});

it(`keeps the newest layer count inside one stage`, () => {
    const read = readRebuildProgress([`#4 [builder 2/9] COPY . .`, `#9 [builder 7/9] RUN cargo build`]);

    expect(read?.layers).toEqual({ done: 7, total: 9 });
});

it(`reports nothing for a tail with nothing recognisable in it`, () => {
    expect(readRebuildProgress([`warning: unused variable`, ``])).toBeUndefined();
});

it(`ignores a step counter whose numbers make no sense`, () => {
    const read = readRebuildProgress([`#7 [builder 9/0] RUN true`]);

    expect(read?.stage).toBe(`image`);
    expect(read?.layers).toBeUndefined();
});

it(`counts a finished stage in full and docker's layers inside the running one`, () => {
    const compile = rebuildFraction({ stage: `compile`, detail: undefined, layers: undefined });
    const halfway = rebuildFraction({ stage: `image`, detail: undefined, layers: { done: 5, total: 10 } });
    const swap = rebuildFraction({ stage: `swap`, detail: undefined, layers: undefined });

    expect(compile).toBe(0);
    expect(halfway).toBeCloseTo(stageStart(`image`) + 0.3, 5);
    expect(swap).toBeCloseTo(0.9, 5);
    expect(rebuildFraction({ stage: `image`, detail: undefined, layers: { done: 10, total: 10 } })).toBeCloseTo(0.9, 5);
});

// What dev-sandbox.sh and ic print BEFORE they touch the container is still building: the compiled trees mounted, the
// checkout's ic compiled, the environment's overlay built on the image. Read as the swap, rog's card said "Restarting
// onto it" through minutes of docker while the sandbox had not begun to restart.
it(`reads the build that comes before the swap as the image step, not the restart`, () => {
    const read = readRebuildProgress([
        `#27 naming to docker.io/library/intentic-sandbox:dev`,
        `intentic: mounting 31 compiled tree(s) from the working tree — daemon edits restart with dev-restart.sh.`,
        `intentic: building the checkout's ic CLI…`,
        `intentic: building intentic-sandbox-dev-env-box:ed2b8c577113 — the overlay's tooling on top of intentic-sandbox:dev…`,
        `#21 [stage-0 18/23] RUN apt-get install -y valgrind`,
    ]);

    expect(read?.stage).toBe(`image`);
    expect(read?.layers).toEqual({ done: 18, total: 23 });
    expect(read?.detail).toBeUndefined();
});

it(`reads a warning before the gate as the image step's, not the restart starting`, () => {
    const read = readRebuildProgress([
        `#27 naming to docker.io/library/intentic-sandbox:dev`,
        `intentic: warning — the checkout's ic build failed; falling back to the released ic.`,
    ]);

    expect(read?.stage).toBe(`image`);
});

// rog's log of 2026-12-21: recreate.sh hands over to ic, and ic then builds the overlay for minutes before the gate.
it(`reads the hand-over to ic as the image step's, since the overlay is built after it`, () => {
    const read = readRebuildProgress([
        `intentic: building the checkout's ic CLI…`,
        `intentic: [running-ic] handing over to ic…`,
        `intentic: building intentic-sandbox-dev-env-box:cfc5308459de — the overlay's tooling on top of intentic-sandbox:dev…`,
        `#16 [stage-1 11/15] COPY --link --parents --from=sandbox-image /opt/sandbox /`,
    ]);

    expect(read?.stage).toBe(`image`);
    expect(read?.layers).toEqual({ done: 11, total: 15 });
});

// rog's log of 2026-12-24. The first sentence was on nobody's list and so was read as the restart: the card said "Restarting
// onto it" over the fourteen minutes of docker after it, with its own words, cut short, under the step. A sentence this file
// has never heard of is the build still going.
it(`reads a sentence it does not know as the build still going, and never shows its words`, () => {
    const caution = `intentic: intentic-sandbox:dev could not compose this sandbox's environment (its composer exited with status 1: Error: attempt to write a readonly database), so the recipe the running version composed is built on it; the Environment card may ask for one more rebuild once it runs.`;

    expect(readRebuildProgress([`intentic: [running-ic] handing over to ic…`, caution])).toEqual({ stage: `image`, detail: undefined, layers: undefined });
    expect(
        readRebuildProgress([
            caution,
            `intentic: building intentic-sandbox-dev-env-box:56efb36f2e47 — the overlay's tooling on top of intentic-sandbox:dev…`,
            `intentic: building in layers: 13 of the recipe's steps on intentic-sandbox:dev's tools stage, 0 after its daemon.`,
            `#16 [stage-1 11/15] COPY --link --parents --from=sandbox-image /opt/sandbox /`,
        ]),
    ).toEqual({ stage: `image`, detail: undefined, layers: { done: 11, total: 15 } });
});

it(`fills the compile's share from turbo's own count of the tasks it has started`, () => {
    expect(compileFraction(0, 48)).toBe(0);
    expect(compileFraction(24, 48)).toBeCloseTo(stageStart(`image`) / 2, 5);
    // A count past the total (a task that started twice) never spills into the next step.
    expect(compileFraction(60, 48)).toBeCloseTo(stageStart(`image`), 5);
    expect(compileFraction(5, 0)).toBe(0);
});

// The follower keeps its fraction in fixed shares; the card cuts the bar by the last run's lengths. Halfway through the
// image is halfway through the image's segment either way.
it(`redraws a fraction in other shares at the same place inside the same step`, () => {
    const halfwayImage = rebuildFraction({ stage: `image`, detail: undefined, layers: { done: 5, total: 10 } });
    const measured = { compile: 0.1, image: 0.5, swap: 0.4 };

    expect(reweigh(halfwayImage, `image`, measured)).toBeCloseTo(0.1 + 0.25, 5);
    expect(reweigh(stageStart(`swap`), `swap`, measured)).toBeCloseTo(0.6, 5);
});
