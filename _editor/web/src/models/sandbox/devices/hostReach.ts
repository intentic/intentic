import { type Device, type DeviceAgentOp, DeviceAgentOpSchema, isWslDevice } from "@intentic/sandbox-contract/schemas/devices";
import {
    type HostReach,
    REACH_CHECK,
    REACH_FIXED_BY_AGENT,
    type ReachCheck,
    type ReachImpact,
    reachFixable,
} from "@intentic/sandbox-contract/schemas/host-reach";
import { formatElapsed } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { DeviceRow } from "./deviceRows";

export const REACH_SECTION = `remote-access-readiness`;

const KNOWN_CHECKS: ReadonlySet<string> = new Set(Object.values(REACH_CHECK));
const IMPACT_ORDER = { offline: 0, locked: 1, screen: 2 } satisfies Record<ReachImpact, number>;

export const reachSide = (rows: readonly DeviceRow[]): DeviceRow | undefined =>
    rows.find(({ device }) => !isWslDevice(device) && device.facts?.reach !== undefined);

export type ReachAction =
    | { readonly kind: `fix` }
    | { readonly kind: `password`; readonly note: string }
    | { readonly kind: `service` }
    | { readonly kind: `op`; readonly op: DeviceAgentOp }
    | { readonly kind: `manual`; readonly command: string };

export interface ReachRow {
    readonly check: ReachCheck;
    readonly title: string;
    readonly text: string;
    readonly status: string;
    readonly action?: ReachAction | undefined;
}

const rank = (check: ReachCheck): number => {
    if (check.state === `risk`) {
        return check.impact === undefined ? 3 : IMPACT_ORDER[check.impact];
    }
    return check.state === `unknown` ? 4 : 5;
};

const actionOf = (check: ReachCheck): ReachAction | undefined => {
    if (check.state !== `risk`) {
        return undefined;
    }
    switch (check.fix) {
        case `user`:
        case `admin`:
        case `driver`:
            return { kind: `fix` };
        case `password`:
            return {
                kind: `password`,
                note:
                    check.id === REACH_CHECK.autoSignIn
                        ? t(`sandbox.deviceReach.autoSignInNote`)
                        : (check.note ?? t(`sandbox.deviceReach.autoSignInNote`)),
            };
        case `service`:
            return { kind: `service` };
        case `op`: {
            const parsed = DeviceAgentOpSchema.safeParse(check.op);
            return parsed.success ? { kind: `op`, op: parsed.data } : undefined;
        }
        case `manual`:
            return check.command === undefined ? undefined : { kind: `manual`, command: check.command };
        case undefined:
            return undefined;
    }
};

const lidRisk = (value: string | undefined): string => {
    switch (value) {
        case `sleep`:
        case `sleeps`:
            return t(`sandbox.deviceReach.lidSleep`);
        case `hibernate`:
        case `hibernates`:
            return t(`sandbox.deviceReach.lidHibernate`);
        case `shutdown`:
        case `shut-down`:
        case `shuts down`:
            return t(`sandbox.deviceReach.lidShutdown`);
        default:
            return t(`sandbox.deviceReach.checks.lid.risk`);
    }
};

export const reachRow = (check: ReachCheck): ReachRow => {
    const known = KNOWN_CHECKS.has(check.id);
    const base = `sandbox.deviceReach.checks.${check.id}`;
    const title = known ? t(`${base}.title`) : check.text;
    let text = ``;
    if (known) {
        const after = check.afterSeconds === undefined ? undefined : formatElapsed(check.afterSeconds);
        if (check.state === `unknown`) {
            text = t(`sandbox.deviceReach.unread`);
        } else if (check.id === REACH_CHECK.lid && check.state === `risk`) {
            text = lidRisk(check.value);
        } else {
            text = t(`${base}.${check.state}`);
            if (check.state === `risk` && after !== undefined) {
                text = `${text} ${t(`sandbox.deviceReach.afterIdle`, { after })}`;
            }
        }
    }
    return { check, title, text, status: t(`sandbox.deviceReach.state.${check.state}`), action: actionOf(check) };
};

export const reachRows = (reach: HostReach | undefined): ReachRow[] => (reach?.checks ?? []).toSorted((a, b) => rank(a) - rank(b)).map(reachRow);

export const reachAttentionRows = (device: Device): ReachRow[] =>
    isWslDevice(device) || device.online !== true || device.gap !== undefined
        ? []
        : reachRows(device.facts?.reach).filter(({ check }) => check.state === `risk`);

export const reachBatch = (reach: HostReach | undefined): ReachCheck[] => reachFixable(reach).toSorted((a, b) => rank(a) - rank(b));

export const reachNeedsAdmin = (checks: readonly ReachCheck[]): boolean =>
    checks.some((check) => check.fix !== undefined && check.fix !== `user` && REACH_FIXED_BY_AGENT.includes(check.fix));

export const hasReachService = (reach: HostReach | undefined): boolean =>
    reach?.checks.some(({ id }) => id === REACH_CHECK.lockScreenService) === true;
