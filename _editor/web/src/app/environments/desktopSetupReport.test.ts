import { readDesktopSetupReport } from "./desktopSetupReport";

/* The app's progress announcement, read back off a detail that crossed a process boundary (desktopSetupReport.ts). */
test("a setup report keeps the fields the strip draws, and drops each it cannot read", () => {
    const whole = {
        name: `work`,
        state: `running`,
        percent: 42,
        position: `Step 4 of 10`,
        remaining: `about 3 min left`,
        step: `pulling-image`,
        at: 1_760_000_000_000,
        downloaded: 1_100_000_000,
        downloadTotal: 2_200_000_000,
        remainingSeconds: 0,
    } as const;
    expect(readDesktopSetupReport({ ...whole, extra: 1 })).toEqual(whole);
    // Absent when empty, never a blank or "-1 of NaN GB" on the strip; the percentage is kept on the bar.
    expect(
        readDesktopSetupReport({
            state: `failed`,
            percent: 140,
            name: ``,
            position: null,
            at: `now`,
            downloaded: -1,
            downloadTotal: Number.POSITIVE_INFINITY,
            remainingSeconds: Number.NaN,
        }),
    ).toEqual({ state: `failed`, percent: 100 });
});

test("a waiting report keeps what it waits for and its requirement ids, where this page has words for them", () => {
    expect(
        readDesktopSetupReport({ state: `waiting`, percent: 10, waitingFor: `restart`, requirements: [`pending-restart`, `Not An Id!`, 3] }),
    ).toEqual({
        state: `waiting`,
        percent: 10,
        waitingFor: `restart`,
        requirements: [`pending-restart`],
    });
    expect(readDesktopSetupReport({ state: `waiting`, percent: 10, waitingFor: `reboot-twice` })).toEqual({ state: `waiting`, percent: 10 });
});

test.each([
    undefined,
    `running`,
    { state: `exploding`, percent: 10 },
    { state: `running`, percent: `10` },
    { state: `running`, percent: Number.NaN },
])("%j is no report", (said) => {
    expect(readDesktopSetupReport(said)).toBeUndefined();
});
