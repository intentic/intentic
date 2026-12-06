import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { POWER_FINDING } from "@intentic/sandbox-contract/schemas/host-power";
import { REACH_CHECK, type ReachCheck } from "@intentic/sandbox-contract/schemas/host-reach";
import { deviceAttention } from "./deviceAttention";
import { deviceRow } from "./deviceRows";
import { REACH_SECTION, reachBatch, reachRows, reachSide } from "./hostReach";

const risk = (id: string, fields: Partial<ReachCheck> = {}): ReachCheck => ({ id, state: `risk`, text: `The agent's description`, ...fields });
const screen = risk(REACH_CHECK.lidScreen, { impact: `screen`, fix: `driver` });
const lid = risk(REACH_CHECK.lid, { impact: `offline`, fix: `user`, value: `hibernates` });
const auto = risk(REACH_CHECK.autoSignIn, { impact: `locked`, fix: `password`, note: `Anyone can use the computer.` });
const op = risk(REACH_CHECK.beforeSignIn, { impact: `offline`, fix: `op`, op: `before-sign-in` });
const service = risk(REACH_CHECK.lockScreenService, { impact: `locked`, fix: `service` });
const COMMAND = `systemctl mask sleep.target`;
const manual = risk(REACH_CHECK.sleep, { impact: `offline`, fix: `manual`, command: COMMAND });

test(`puts offline risks first, then sign-in and screen, and uses the newer agent's words for its own check`, () => {
    const foreign = { id: `new-setting`, state: `unknown`, text: `A new agent couldn't read this setting.` } as const;
    const ok = { id: REACH_CHECK.idleLock, state: `ok`, text: `Not set.` } as const;
    const rows = reachRows({ at: 1, checks: [ok, screen, auto, lid, foreign] });
    expect(rows.map(({ check }) => check.id)).toEqual([lid.id, auto.id, screen.id, foreign.id, ok.id]);
    expect(rows[0]?.text).toContain(`hibernates`);
    expect(rows[3]?.title).toBe(foreign.text);
    expect(rows[4]?.action).toBeUndefined();
});

test(`dispatches each kind of fix and puts only reachFix risks in the batch`, () => {
    const reach = { at: 1, checks: [auto, screen, lid, service, op, manual, risk(`future-op`, { fix: `op`, op: `unrecognized` })] };
    expect(reachRows(reach).map(({ action }) => action)).toEqual([
        { kind: `fix` },
        { kind: `op`, op: `before-sign-in` },
        { kind: `manual`, command: COMMAND },
        { kind: `password`, note: expect.stringContaining(`Anyone who opens this computer`) },
        { kind: `service` },
        { kind: `fix` },
        undefined,
    ]);
    expect(reachBatch(reach).map(({ id }) => id)).toEqual([lid.id, auto.id, screen.id]);
});

const row = (key: string, checks: ReachCheck[], windows = true) => {
    const device = {
        key,
        hostId: key,
        label: key,
        platform: windows ? `windows` : `linux`,
        online: true,
        facts: {
            hostname: key,
            os: windows ? `Windows` : `Linux`,
            arch: `x64`,
            shell: `sh`,
            home: `/home/test`,
            roots: [],
            wsl: key.includes(`::wsl:`) ? { distro: `archlinux` } : undefined,
            reach: { at: 1, checks },
        },
    } satisfies Device;
    return deviceRow(device, undefined);
};

test(`the computer's native reading owns the section and its single attention item`, () => {
    const native = row(`rog`, [lid, screen]);
    const wsl = row(`rog::wsl:archlinux`, [manual], false);
    expect(reachSide([wsl, native])).toBe(native);
    expect(reachSide([wsl])).toBeUndefined();
    const withPower = {
        ...native,
        device: {
            ...native.device,
            facts: {
                ...native.device.facts!,
                power: {
                    at: 1,
                    utcOffsetMinutes: 0,
                    findings: [{ id: POWER_FINDING.lidClose, text: `Closes and sleeps`, action: `sleep`, power: `ac`, fixable: true }],
                },
            },
        },
    } satisfies typeof native;
    const options = { readAt: 1, block: undefined, canPair: false };
    expect(deviceAttention(withPower, options)).toMatchObject([
        { key: `reach`, jump: { id: REACH_SECTION }, hint: { rows: [{ label: `Screen with the lid closed` }] } },
    ]);
    expect(deviceAttention(wsl, options)).toEqual([]);
});
