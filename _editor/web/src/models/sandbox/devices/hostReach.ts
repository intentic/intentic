import { type Device, type DeviceAgentOp, DeviceAgentOpSchema, isWslDevice } from "@intentic/sandbox-contract/schemas/devices";
import {
    type HostReach,
    REACH_CHECK,
    REACH_FIXED_BY_AGENT,
    type ReachCheck,
    type ReachImpact,
    reachFixable,
} from "@intentic/sandbox-contract/schemas/host-reach";
import type { IconName, Tip, TipTone } from "@intentic/ui";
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
    /** How long idle before a risk bites ("45m idle"), kept out of `text` so the sentence stays one short line. */
    readonly after?: string | undefined;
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
        if (check.state === `unknown`) {
            text = t(`sandbox.deviceReach.unread`);
        } else if (check.id === REACH_CHECK.lid && check.state === `risk`) {
            text = lidRisk(check.value);
        } else {
            text = t(`${base}.${check.state}`);
        }
    }
    const after =
        known && check.state === `risk` && check.afterSeconds !== undefined
            ? t(`sandbox.deviceReach.afterIdle`, { after: formatElapsed(check.afterSeconds) })
            : undefined;
    return { check, title, text, status: t(`sandbox.deviceReach.state.${check.state}`), after, action: actionOf(check) };
};

/** What a risk does to someone away, in a word or two ("Goes offline"); the state word where the agent gave no outcome. */
export const reachOutcome = ({ check, status }: ReachRow): string =>
    check.state === `risk` && check.impact !== undefined ? t(`sandbox.deviceReach.outcome.${check.impact}`) : status;

const STATE_MARK = {
    risk: { icon: `exclamation-circle`, tone: `warning` },
    ok: { icon: `check-circle`, tone: `success` },
    unknown: { icon: `question-circle`, tone: undefined },
} satisfies Record<ReachCheck[`state`], { icon: IconName; tone: TipTone | undefined }>;

/** The row's state as a glyph, and its one explaining sentence on hover: the list itself carries names only. */
export interface ReachMark {
    readonly icon: IconName;
    readonly tone: TipTone | undefined;
    readonly tip: Tip;
}

export const reachMark = (row: ReachRow): ReachMark => {
    const { icon, tone } = STATE_MARK[row.check.state];
    return {
        icon,
        tone,
        tip: {
            title: reachOutcome(row),
            tone,
            note: row.text || undefined,
            rows: row.after === undefined ? undefined : [{ label: t(`sandbox.deviceReach.afterLabel`), value: row.after }],
        },
    };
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
