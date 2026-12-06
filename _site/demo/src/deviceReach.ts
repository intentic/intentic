import { REACH_CHECK, reachFixable, type HostReach, type ReachCheck } from "@intentic/sandbox-contract/schemas/host-reach";

const checks: ReachCheck[] = [
    { id: REACH_CHECK.sleep, state: `risk`, text: `Sleeps after 30 minutes on mains power.`, impact: `offline`, afterSeconds: 1800, fix: `user` },
    { id: REACH_CHECK.lid, state: `ok`, text: `Closing the lid keeps the computer awake.` },
    { id: REACH_CHECK.wakeLock, state: `risk`, text: `Asks you to sign in after the screen turns off.`, impact: `locked`, fix: `user` },
    {
        id: REACH_CHECK.autoSignIn,
        state: `risk`,
        text: `Waits for a PIN after a restart.`,
        impact: `locked`,
        fix: `password`,
        note: `Anyone who opens this computer after a restart can use the account.`,
    },
    { id: REACH_CHECK.helloOnly, state: `risk`, text: `Sign-in is restricted to Windows Hello.`, impact: `locked`, fix: `admin` },
    { id: REACH_CHECK.lockScreenService, state: `risk`, text: `The lock-screen service is missing.`, impact: `locked`, fix: `service` },
    { id: REACH_CHECK.lidScreen, state: `risk`, text: `No display stays available with the lid closed.`, impact: `screen`, fix: `driver` },
    {
        id: REACH_CHECK.beforeSignIn,
        state: `risk`,
        text: `The agent waits for sign-in after a restart.`,
        impact: `offline`,
        fix: `op`,
        op: `before-sign-in`,
    },
    { id: REACH_CHECK.idleLock, state: `ok`, text: `Inactivity does not lock the computer.` },
    { id: REACH_CHECK.screenSaverLock, state: `ok`, text: `The screen saver does not require sign-in.` },
    { id: REACH_CHECK.dynamicLock, state: `ok`, text: `Dynamic Lock is off.` },
];

const fixed = new Set<string>();
let service = false;
let at = Date.now();

export const demoDeviceReach = (): HostReach => ({
    at,
    checks: checks.map((check) => (fixed.has(check.id) ? { id: check.id, state: `ok`, text: `This setting keeps the computer reachable.` } : check)),
});

export const finishDemoReachCheck = (id: string): void => {
    fixed.add(id);
    at = Date.now();
};

export const demoServiceInstalled = (): boolean => service;

export const setDemoService = (installed: boolean): void => {
    service = installed;
    if (installed) {
        finishDemoReachCheck(REACH_CHECK.lockScreenService);
    } else {
        fixed.delete(REACH_CHECK.lockScreenService);
        at = Date.now();
    }
};

export const demoFixableReach = (): ReachCheck[] => reachFixable(demoDeviceReach());
