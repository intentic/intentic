import type { Device, DeviceAgentOp } from "@intentic/sandbox-contract/schemas/devices";
import { fixablePowerFindings, type HostPowerFinding, POWER_FINDING } from "@intentic/sandbox-contract/schemas/host-power";
import { DEVICE_FEATURE_POWER, deviceSupports } from "@intentic/sandbox-contract/schemas/hosts";
import type { IconName, Tip } from "@intentic/ui";
import type { NoticeTone } from "@intentic/ui/notice";
import { timeAgo } from "@intentic/ui/format";
import { deviceQuiet, deviceReconnecting, hostEntry, type ManageBlock } from "./deviceFacts";
import type { DeviceRow } from "./deviceRows";
import { powerLine, powerRow, worstFirst } from "./hostPower";
import { REACH_SECTION, reachAttentionRows } from "./hostReach";
import { REACH_CHECK } from "@intentic/sandbox-contract/schemas/host-reach";
import { t } from "@intentic/ui/i18n";

// Everything a device wants from the reader, as one ordered list: the gap that stops it answering, the age
// of the reading, what its own power settings would do to work booked on it, and the switch standing between its
// sandboxes and their buttons. A healthy machine yields none of it, which is nearly all of them.

// The agent is deliberately absent: its state and its two verbs are one object with one home (deviceAgent.ts),
// rather than a sentence here and a version strip further down the page.

// A capability card to open. Kept as data rather than a route so this module stays free of the router.
export interface DeviceCardFix {
    readonly kind: `card`;
    readonly label: string;
    readonly card: string;
    /** Present to edit an existing connection's own form; absent to open the card that adds one. */
    readonly connection?: string;
}

// Mints this machine a fresh pairing command, the same one its capability card hands out: the only remedy left
// once the machine stops answering, since every other button here travels over the connection it isn't holding.
export interface DeviceConnectFix {
    readonly kind: `connect`;
    readonly label: string;
    readonly hint: Tip;
}

// One of the agent's own verbs, run over the socket that machine is already holding: a button here, rather than a
// command the reader has to walk to the machine and type. Carries the op alone — which machine it goes to is the row's,
// and the row is what draws this.
export interface DeviceAgentFix {
    readonly kind: `agent`;
    readonly label: string;
    readonly hint: Tip;
    readonly op: DeviceAgentOp;
}

export type DeviceFix = DeviceCardFix | DeviceConnectFix | DeviceAgentFix;

export interface DeviceConcern {
    readonly key: string;
    // Never `success`: a concern is something wrong or worth knowing, and the strip draws no green.
    readonly tone: Exclude<NoticeTone, `success`>;
    // The subject in one glyph, not the tone's own exclamation mark: what a reader sorts these by is sleep from
    // permissions from age, which the rank alone cannot tell them.
    readonly icon: IconName;
    /** The errand alone: the state word is the badge's, and repeating it here is how this strip grew to four lines. */
    readonly text: string;
    /** Why, for a reader who wants it, as a tip card; never something they must read to act. */
    readonly hint?: Tip;
    /** A command to type on that device, where the fix is one rather than a click; kept unwrapped. */
    readonly command?: string;
    readonly jump?: { readonly id: string; readonly label: string };
    readonly fix?: DeviceFix;
}

// Each gap is a different errand and gets its own sentence; `scope-off` names the switch to flip, since
// that's the only one closed in a single click.
// Built when read, like the hints below, so the words follow the language on screen.
const gapText = (gap: NonNullable<Device[`gap`]>): string =>
    ({
        // The only gap with nothing on the other end to ask, so it names both ways back in: the machine's own agent
        // command for one that is merely awake with its loop down, and, on the button, a fresh pairing.
        offline: t(`sandbox.deviceAttention.gapOffline`),
        // Its containers are listed regardless (they answer to "Manage sandboxes on this device"), so this names what is
        // actually missing rather than claiming the machine is unreadable.
        "scope-off": t(`sandbox.deviceAttention.gapScopeOff`),
        unreported: t(`sandbox.deviceAttention.gapUnreported`),
    })[gap];

// What each sentence above leaves out, on hover: what nobody has to read to act. A function, so the words are the
// reader's locale at the moment they are drawn rather than whichever one was loaded when this module was.
const gapHint = (gap: NonNullable<Device[`gap`]>): Tip =>
    ({
        offline: { title: t(`sandbox.deviceAttention.notAnswering`), note: t(`sandbox.deviceAttention.asleepOfflineStopped`) },
        "scope-off": { title: t(`sandbox.deviceAttention.noSelfReport`), note: t(`sandbox.deviceAttention.containersStillListed`) },
        unreported: { title: t(`sandbox.deviceAttention.agentTooOld`), note: t(`sandbox.deviceAttention.syncOnlyReinstall`) },
    })[gap];

// An asleep laptop is a state, not a fault; the other three are something the reader can close.
const GAP_TONE: Record<NonNullable<Device[`gap`]>, DeviceConcern[`tone`]> = {
    offline: `info`,
    "scope-off": `warning`,
    unreported: `warning`,
};

// What the gap IS, at a glance: a sleeping machine, a switch that is off, a silence.
const GAP_ICON: Record<NonNullable<Device[`gap`]>, IconName> = {
    offline: `moon`,
    "scope-off": `lock`,
    unreported: `question-circle`,
};

// Each block is a different errand, so each gets its own sentence.
const blockText = (kind: ManageBlock[`kind`]): string =>
    ({
        connect: t(`sandbox.deviceAttention.blockConnect`),
        // Every button on this page needs the device's own outbound socket; a machine can sync files flawlessly
        // with that socket down.
        offline: t(`sandbox.deviceAttention.blockOffline`),
        "sandboxes-off": t(`sandbox.deviceAttention.blockSandboxesOff`),
    })[kind];

const blockHint = (kind: ManageBlock[`kind`]): Tip =>
    ({
        connect: { title: t(`sandbox.deviceAttention.syncOnly`), note: t(`sandbox.deviceAttention.noContainersViaSync`) },
        offline: { title: t(`sandbox.deviceAttention.notAnswering`), note: t(`sandbox.deviceAttention.buttonsNeedLink`) },
        "sandboxes-off": { title: t(`sandbox.deviceAttention.buttonsRefused`), note: t(`sandbox.deviceAttention.untilSwitchedOn`) },
    })[kind];

// Same vocabulary as the gaps above: a machine to connect, a machine asleep, a switch that is off.
const BLOCK_ICON: Record<ManageBlock[`kind`], IconName> = {
    connect: `desktop`,
    offline: `moon`,
    "sandboxes-off": `lock`,
};

// What a machine that is awake with its loop down needs typed on it. One constant for the two sentences that can
// say it — the gap (nothing was ever heard) and the block (a report is held, the device door is shut) — which are
// mutually exclusive by construction, so a reader never sees it twice.
const AGENT_START = `intentic-machine run`;

// Set in mono like every other command this view names, rather than left as bare text inside a sentence.
const GAP_COMMAND: Partial<Record<NonNullable<Device[`gap`]>, string>> = { offline: AGENT_START };
const BLOCK_COMMAND: Partial<Record<ManageBlock[`kind`], string>> = { offline: AGENT_START };

// Only the kinds a capability card can close; an offline device's card holds no switch that would bring it back,
// so its button mints a pairing instead (RECONNECT below).
const blockAction = (kind: ManageBlock[`kind`]): string | undefined =>
    kind === `connect`
        ? t(`sandbox.deviceAttention.connectDevice`)
        : kind === `sandboxes-off`
          ? t(`sandbox.deviceAttention.openItsPermissions`)
          : undefined;

// The one remedy that works on a machine holding no connection: the same fresh, single-use command its capability
// card hands out, which installs or re-enrolls the agent and registers it to come back after a reboot.
const reconnect = (): DeviceConnectFix => ({
    kind: `connect`,
    label: t(`ui.action.reconnect`),
    hint: { title: t(`sandbox.deviceAttention.freshCommand`), note: t(`sandbox.deviceAttention.reenrollsAgent`) },
});

// `connect` opens the card that adds a device; two more open the existing connection's own form; `offline` has no
// card worth opening.
const blockFix = (block: ManageBlock, reconnectable: boolean): DeviceFix | undefined => {
    if (block.kind === `offline`) {
        return reconnectable ? reconnect() : undefined;
    }
    const label = blockAction(block.kind);
    // No card for this platform (a Mac, an unrecognised slug) means nowhere to send anyone: the sentence
    // runs alone rather than beside a dead control.
    if (label === undefined || block.card === undefined) {
        return undefined;
    }
    return {
        kind: `card`,
        label,
        card: block.card,
        ...(block.kind === `connect` ? {} : { connection: block.connection }),
    };
};

// Why the machine isn't answering, and the two ways back: the command for a machine whose loop alone is down,
// and the pairing for one whose agent is gone. Only `offline` carries either — every other gap is a machine that
// answers, whose own sentence already names its errand.
const gapConcern = (device: Device, reconnectable: boolean): DeviceConcern | undefined => {
    if (device.gap === undefined) {
        return undefined;
    }
    const command = GAP_COMMAND[device.gap];
    const card = device.gap === `scope-off` ? hostEntry(device.platform) : undefined;
    return {
        key: `gap`,
        tone: GAP_TONE[device.gap],
        icon: GAP_ICON[device.gap],
        text: gapText(device.gap),
        hint: gapHint(device.gap),
        ...(command === undefined ? {} : { command }),
        ...(device.gap === `offline` && reconnectable ? { fix: reconnect() } : {}),
        ...(card !== undefined && device.hostId !== undefined
            ? { fix: { kind: `card` as const, label: t(`sandbox.deviceAttention.openPermissions`), card, connection: device.card ?? device.hostId } }
            : {}),
    };
};

// The switch standing between this machine's sandboxes and their buttons, and whichever remedy closes it: a
// capability card for the three that are permissions, the machine's own two ways back for the one that isn't.
const blockConcern = (block: ManageBlock, reconnectable: boolean): DeviceConcern => {
    const fix = blockFix(block, reconnectable);
    const command = BLOCK_COMMAND[block.kind];
    return {
        key: `block`,
        tone: `info`,
        icon: BLOCK_ICON[block.kind],
        text: blockText(block.kind),
        hint: blockHint(block.kind),
        ...(command === undefined ? {} : { command }),
        ...(fix === undefined ? {} : { fix }),
    };
};

// The one verb offered from this strip: everything else the agent can be asked to do is a standing button in its own
// panel (deviceAgent.ts), and belongs there whether or not anything is wrong.
const forgetUnreachable = (): DeviceAgentFix => ({
    kind: `agent`,
    label: t(`sandbox.deviceAttention.forgetThem`),
    hint: { title: t(`sandbox.deviceAttention.deadLinksOnly`), note: t(`sandbox.deviceAttention.restartsAgent`) },
    op: `forget-unreachable`,
});

// Links this machine holds to sandboxes deleted or recreated at another address: since 2026-11-17 only those the
// platform has said no longer exist, never a sibling that is merely down, since this strip is on every sandbox's page and
// its button used to take this machine away from them. Counted from the machine's own live reading, so it clears itself when
// the agent comes back holding fewer links, and it is raised only where the button can travel — a machine with a gap
// cannot hear the drop, and its gap is the sentence above this one.
const linksConcern = (device: Device, readAt: number): DeviceConcern | undefined => {
    const links = device.facts?.links;
    // Only on a machine that answers with no gap: one holding no socket cannot be asked to do this, and a button that
    // only ever refuses is worse than no button; one with a gap has that gap's sentence to say first.
    if (links === undefined || links.unreachable === 0 || device.online !== true || device.gap !== undefined) {
        return undefined;
    }
    const since = links.unreachableSince;
    const counts = { count: links.unreachable, total: links.total };
    return {
        key: `links`,
        tone: `info`,
        icon: `link-broken`,
        // `days`, unlike every other age on this page: these outages are measured in weeks, and the default's absolute
        // date mid-sentence answers "when did it break" where the reader is asking "how long have I been dialling it".
        text:
            since === undefined
                ? t(`sandbox.deviceAttention.linksStopped`, counts, links.unreachable)
                : t(
                      `sandbox.deviceAttention.linksStoppedSince`,
                      { ...counts, since: timeAgo(since, { now: readAt, days: true }) },
                      links.unreachable,
                  ),
        hint: { title: t(`sandbox.deviceAttention.staleLinks`), note: t(`sandbox.deviceAttention.deletedOrMoved`) },
        fix: forgetUnreachable(),
    };
};

// The change `power-stay-on` makes, typed on the machine, for an agent that does not carry the op.
const POWER_COMMAND = `intentic-machine power stay-on`;

// Mains power only, and the tip says so: a laptop in a bag must still sleep, so the op leaves battery as it is.
const keepAwake = (): DeviceAgentFix => ({
    kind: `agent`,
    label: t(`sandbox.deviceAttention.keepAwake`),
    hint: { title: t(`sandbox.deviceAttention.mainsOnly`), note: t(`sandbox.deviceAttention.batteryAsIs`) },
    op: `power-stay-on`,
});

// Of what the op cannot change, only a suspend with a command to stop it earns a line: it closes by hand. A battery that
// still sleeps and an update that may restart Windows in the night hold on nearly every laptop and close with no press,
// so they are said on the chat card when something booked would meet them (needs.ts `host-power`), not here forever.
const suspendConcern = (findings: readonly HostPowerFinding[]): DeviceConcern | undefined => {
    const suspend = findings.find((finding) => finding.id === POWER_FINDING.osSleep && finding.command !== undefined);
    return suspend === undefined
        ? undefined
        : { key: `power`, tone: `info`, icon: `moon`, text: t(`sandbox.deviceAttention.powerSuspends`), command: suspend.command };
};

// What this machine's own power settings would do to work booked on it (host-power.ts). rog's plan slept it five hours
// after its owner's last keypress, every sandbox on it froze until the lid was opened, and nothing on this page had said
// it would (2026-11-22). The worst setting is the sentence and the rest are a hover away, so four of them are still one
// line; the fix is the agent's own op, a button where the agent carries it and its command where it does not. Raised
// only on a machine that answers with no gap, like the links above: the button travels over its socket, and a gap has
// its own sentence to say first. Read from the machine's facts, so it clears itself once a reading comes back clean.
const powerConcern = (device: Device, reachIds: ReadonlySet<string>): DeviceConcern | undefined => {
    const power = device.facts?.power;
    if (power === undefined || device.online !== true || device.gap !== undefined) {
        return undefined;
    }
    const findings = power.findings.filter(({ id }) => {
        if (id === POWER_FINDING.lidClose) {
            return !reachIds.has(REACH_CHECK.lid);
        }
        if (id === POWER_FINDING.sleepIdle || id === POWER_FINDING.hibernateIdle || id === POWER_FINDING.osSleep) {
            return !reachIds.has(REACH_CHECK.sleep);
        }
        return true;
    });
    const [worst, ...rest] = worstFirst(fixablePowerFindings({ findings }));
    if (worst === undefined) {
        return suspendConcern(findings);
    }
    const what = powerLine(worst).now;
    const carries = deviceSupports(device.facts, DEVICE_FEATURE_POWER);
    return {
        key: `power`,
        tone: `warning`,
        icon: `moon`,
        // A network cut in standby does not hold the work back; it fails it, which is a different sentence.
        text:
            worst.id === POWER_FINDING.standbyNetwork
                ? t(`sandbox.deviceAttention.powerOffline`, { what })
                : t(`sandbox.deviceAttention.powerWaits`, { what }),
        hint: rest.length === 0 ? undefined : { title: t(`sandbox.deviceAttention.powerAlso`), rows: rest.map(powerRow) },
        fix: carries ? keepAwake() : undefined,
        command: carries ? undefined : POWER_COMMAND,
    };
};

// The command that runs the agent's tidy-up on demand and says what it would do; `--fix` does it.
const UPKEEP_COMMAND = `intentic-machine doctor`;

// What the agent's own tidy-up (its upkeep pass: retired installs, stale sync, old trash, a second ic) left for a person
// at its last pass, in this environment: a folder a process still runs from, a second \`ic\` it cannot replace. A machine
// whose tidy-up found nothing to leave says nothing here, which is what a converged machine looks like; what it did fix
// by itself is the agent's own log, not an errand. Counted from the machine's own reading, so it clears itself once a
// pass comes back clean.
const upkeepConcern = (device: Device, readAt: number): DeviceConcern | undefined => {
    const upkeep = device.facts?.upkeep;
    if (upkeep === undefined || upkeep.skipped.length === 0 || device.gap !== undefined) {
        return undefined;
    }
    const [first] = upkeep.skipped;
    const more = upkeep.skipped.length - 1;
    const words = { at: timeAgo(upkeep.at, { now: readAt }), what: first?.what ?? t(`sandbox.deviceAttention.something`) };
    const left =
        first === undefined
            ? t(`sandbox.deviceAttention.upkeepLeft`, words)
            : t(`sandbox.deviceAttention.upkeepLeftWhy`, { ...words, why: first.why });
    return {
        key: `upkeep`,
        tone: `info`,
        icon: `maintenance`,
        text: more === 0 ? t(`sandbox.deviceAttention.upkeepOnly`, { left }) : t(`sandbox.deviceAttention.upkeepMore`, { left, count: more }, more),
        hint: { title: t(`sandbox.deviceAttention.leftovers`), note: t(`sandbox.deviceAttention.leftoversNote`) },
        command: UPKEEP_COMMAND,
    };
};

// The block alone, for a machine whose sandboxes are listed once under several environments: it is about the door
// the buttons go through, not about any one environment, so it is drawn beside the list rather than under a row.
export const blockAttention = (
    row: DeviceRow,
    { block, canPair }: { block: ManageBlock | undefined; canPair: boolean },
): DeviceConcern | undefined => (block === undefined ? undefined : blockConcern(block, canPair && row.device.hostId !== undefined));

export const deviceAttention = (
    row: DeviceRow,
    {
        block,
        readAt,
        canPair,
    }: {
        block: ManageBlock | undefined;
        readAt: number;
        /** Whether this reader may mint this machine a pairing: the daemon's own floor for it is maintainer (`ownerDenied`). */
        canPair: boolean;
    },
): readonly DeviceConcern[] => {
    const concerns: DeviceConcern[] = [];
    const { device } = row;
    // Offered wherever the silence is explained, since minting is the one thing that works without the machine:
    // a row with no device connection has nothing to re-pair, and a reader below maintainer may not mint at all.
    const reconnectable = canPair && device.hostId !== undefined;
    // Whether the machine answers at all comes first: it decides what the rest of the page is worth. A socket
    // dropped seconds ago is exempt, since every agent restart drops one and the machine is dialling back as this
    // is read; the state word carries it alone until the window is out.
    const gap = deviceReconnecting(device, readAt) ? undefined : gapConcern(device, reconnectable);
    if (gap !== undefined) {
        concerns.push(gap);
    }
    // A report is a snapshot of a device that may since have closed its lid, so its age qualifies everything
    // under it. Aged against the reading, so this is what the machine was doing when we heard from it, not how long
    // a cached page has been open.
    if (deviceQuiet(device, readAt)) {
        concerns.push({
            key: `stale`,
            tone: `warning`,
            icon: `clock`,
            // `deviceQuiet` is false without a report, so the timestamp is there whenever this line is.
            text: t(`sandbox.deviceAttention.lastHeard`, { ago: timeAgo(device.report?.capturedAt ?? readAt, { now: readAt }) }),
            hint: { title: t(`sandbox.deviceAttention.snapshot`), note: t(`sandbox.deviceAttention.mayBeOutdated`) },
        });
    }
    // Next to the reading's age, since it is the machine's own state too, and before what it holds: a machine that will
    // sleep through tonight's work matters more than a link it no longer needs.
    const reach = reachAttentionRows(device);
    const [worst, ...others] = reach;
    if (worst !== undefined) {
        concerns.push({
            key: `reach`,
            tone: `warning`,
            icon: `desktop`,
            text: worst.text || worst.title,
            hint:
                others.length === 0
                    ? undefined
                    : {
                          // Names and a two-word outcome only: the full sentences live in the section the jump opens.
                          title: t(`sandbox.deviceReach.otherRisks`, { count: others.length }, others.length),
                          rows: others.map(({ title, check, status }) => ({
                              label: title,
                              value: check.impact === undefined ? status : t(`sandbox.deviceReach.outcome.${check.impact}`),
                              tone: `warning` as const,
                          })),
                      },
            jump: { id: REACH_SECTION, label: t(`sandbox.deviceReach.review`) },
        });
    }
    const power = powerConcern(device, new Set(reach.map(({ check }) => check.id)));
    if (power !== undefined) {
        concerns.push(power);
    }
    // After the machine's own state, before the door: this is about what it is holding, which only means anything once
    // the reader knows it is answering at all.
    const links = linksConcern(device, readAt);
    if (links !== undefined) {
        concerns.push(links);
    }
    // Beside the links, and for the same reason: something the machine holds that nobody needs, which its agent could
    // not clear by itself.
    const upkeep = upkeepConcern(device, readAt);
    if (upkeep !== undefined) {
        concerns.push(upkeep);
    }
    // Last, and quietest: nothing here is broken, it only explains an absence of buttons.
    if (block !== undefined) {
        concerns.push(blockConcern(block, reconnectable));
    }
    return concerns;
};
