import { type DeviceSigns, deviceBadge } from "./badge";

// No catalog is registered here, so each message reads back as its own key.
const AT_REST: DeviceSigns = { settingUp: false, sandbox: undefined, fixing: undefined, waiting: false, startingDocker: false, updateReady: false };

// Every sign at once, then each taken away in turn: what runs is said ahead of what waits for the reader, that ahead of
// what is only offered.
it(`says the most pressing of everything this computer has to say, and nothing at rest`, () => {
    const signs: { -readonly [K in keyof DeviceSigns]: DeviceSigns[K] } = {
        settingUp: true,
        sandbox: `shop`,
        fixing: `shop`,
        movingSandboxes: true,
        folderSetup: true,
        pc: `settingUp`,
        waiting: true,
        startingDocker: true,
        updateReady: true,
    };
    const said = () => {
        const badge = deviceBadge(signs);
        return badge === undefined ? undefined : `running` in badge ? badge.running : badge.tooltip;
    };
    const order = [said()];
    const without = (next: Partial<DeviceSigns>) => {
        Object.assign(signs, next);
        order.push(said());
    };
    without({ settingUp: false });
    without({ fixing: undefined });
    without({ movingSandboxes: false });
    without({ folderSetup: false });
    without({ pc: `needsSetup` });
    without({ waiting: false });
    without({ startingDocker: false });
    without({ pc: undefined });
    without({ updateReady: false });
    expect(order).toEqual([
        `desktop.device.settingUpBadge`,
        `desktop.fix.fixing`,
        `desktop.engine.movingBadge`,
        `desktop.device.folderSetupBadge`,
        `desktop.device.pcSettingUpBadge`,
        `desktop.device.needsYouBadge`,
        `desktop.device.startingDockerBadge`,
        `desktop.device.pcSetupBadge`,
        `desktop.device.updateReadyBadge`,
        undefined,
    ]);
    // This PC's own setup stopped for the reader waits on them like any other.
    expect(deviceBadge({ ...AT_REST, pc: `needsYou`, startingDocker: true })).toMatchObject({ tone: `warning`, tooltip: `desktop.device.needsYouBadge` });
});
