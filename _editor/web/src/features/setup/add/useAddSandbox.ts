import type { SandboxSummary, SetupCode } from "@intentic/api-contract";
import { FREE_TIER, type HostedTierId, type SandboxMode } from "@intentic/constants";
import type { NoticeModel } from "@intentic/ui";
import { engineCapacity, type OsMark } from "@intentic/ui/device-machine";
import { noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, ref, type Ref } from "vue";
import { track } from "../../../app/analytics";
import { operationRunning, runOperation } from "../../../workbench/operations/operations";
import { type DesktopSetupArgs, desktopSetupLink, desktopSetupStopLink } from "../../../app/environments/desktop";
import { arrivingMode, profileForMode } from "../../../app/useProfile";
import type { GuardrailPosture } from "@intentic/sandbox-contract/schemas/guardrails";
import { holdPosture } from "../../../models/sandbox/guardrails/heldPosture";
import type { apiClient } from "../../../lib/useApi";
import { SANDBOX_NAME_MAX } from "../../../client/sandbox/sandboxName";
import { osLabel, osMark } from "../../../models/sandbox/devices/deviceFacts";
import { ownCloudSandboxes } from "../../../models/sandbox/live/cloudSandboxes";
import type { MachineDoor } from "../../sandbox/live/sandboxDoors";
import { touched } from "../setupArrival";
import { setupReportView } from "../setupReport";
import type { probeDaemon } from "../setupAttach";
import { readOffer } from "../setupLanes";
import { type HostedLaneApi, type HostedLaneHost, useHostedLane } from "../flow/useHostedLane";
import type { AttachLaneHost } from "../flow/useAttachLane";
import { type RegistryWatchHost, useRegistryWatch } from "../flow/useRegistryWatch";
import { HERE, type SetupOnMachineApi, useSetupOnMachine } from "../flow/useSetupOnMachine";
import { type SetupRow, type SetupRowHost, useSetupRow } from "../flow/useSetupRow";
import { useAddAssistant } from "./useAddAssistant";
import { useAddAttach } from "./useAddAttach";
import { useAddCommand } from "./useAddCommand";
import { useCodeRenewal } from "./useCodeRenewal";
import { type AddPlan, type AddPlans, plansSold, useAddPlan } from "./useAddPlan";

// THE NEW SANDBOX, MADE IN PLACE (Home's dialog and page; a phone's dialog). One press for what starts in one press: this
// computer in the app, a connected machine, a machine of ours. "More ways" in the same form, never another page: a command
// to run on a server, or an address a sandbox already answers on.
// The row is made only on the press (an address's only once it let this account in), deleted if refused before any
// machine got its code, kept once one did. A setup left unfinished is finished here too (`resume`): a machine of ours
// already on its row is waited on, this computer runs it in the app, and anywhere else its command is shown again.
// (2026-10-26) The other ways lived on /setup, a page of its own that took the reader off Home; it is gone, and its old
// addresses land here (router/setupRoutes.ts).

type Platform = (typeof apiClient)[`sandbox`];

/** The pick for a machine of ours, beside `HERE` and the connected machines' keys. */
export const HOSTED = `hosted`;
/** "More ways": a command to run on a server, and an address a sandbox already answers on. */
export const COMMAND = `command`;
export const ATTACH = `attach`;

// The registry watch records a code's claim only for the code it was minted under; this dialog mints one per row.
const MINTED = `add`;

export interface AddSandboxHost {
    readonly sandbox: SetupRowHost[`sandbox`] & HostedLaneHost[`sandbox`] & RegistryWatchHost[`sandbox`] & AttachLaneHost[`sandbox`];
    readonly platform: HostedLaneHost[`platform`] & Pick<Platform, `setupCode` | `addressOffer` | `hostedOffer`>;
    // Inside the desktop app, where "This computer" is one press.
    readonly inApp: () => boolean;
    // Whether the owner's connected machines can be read from this window: a folder window of the app cannot read other
    // sandboxes' daemons, through which they are reached.
    readonly machines: () => boolean;
    // A dev build run from a checkout makes its image there, which no press elsewhere can.
    readonly buildsFromCheckout: boolean;
    // The local-dev platform this build runs against, carried to the app as /setup carries it.
    readonly platformUrl: string | undefined;
    // This page draws the app's install itself (Home's new sandbox), so the app runs it out of sight rather than
    // swapping This device in over the page (desktop.ts `DesktopSetupArgs.stay`).
    readonly appStays?: boolean;
    readonly mobile: Readonly<Ref<boolean>>;
    readonly openDesktopLink: (link: string) => void;
    // One silent try at the browser's sandbox credential while a machine of ours boots.
    readonly warmCredential: () => Promise<void>;
    // The row has reported in and is selected: open it.
    readonly enter: () => Promise<void>;
    // The tier a machine of ours is asked for (the pricing page's choice), carried by Home's address; the free one otherwise.
    readonly tier?: HostedTierId | undefined;
    // The browser's own sandbox credential, which an address already answering is probed with before it is recorded.
    readonly getIdToken: () => Promise<string | undefined>;
    readonly probe: typeof probeDaemon;
    // Lists an address's sandbox, once in, in this platform's directory too where its home is another (useAddAttach.ts).
    readonly listHere: (sandboxId: string) => void;
    // The account's plans, where a machine of ours can be made on a paid one (2026-11-26); without it, every machine of
    // ours is made as the address asked, as before plans belonged to sandboxes.
    readonly plans?: AddPlans;
}


export interface AddOption {
    readonly value: string;
    readonly label: string;
    readonly icon: `desktop` | `server` | `cloud` | `terminal` | `link`;
    /** The line under the label: what the pick IS (a machine's engine, the free hours left) or what it does, in a few words. */
    readonly note?: string;
    /** What sets it apart, in a word or two beside the label ("Always on"): what a glance compares between rows. */
    readonly tag?: string;
    /** More than the row shows, on hover: a connected machine's OS in words, which its mark already draws. */
    readonly hint?: string;
    /** The OS a connected machine runs, in its own colour, in place of `icon`. */
    readonly mark?: OsMark | undefined;
}

// A connected machine as the pick says it: its OS as its mark, and the size of the engine every sandbox there shares
// ("32 GiB · 16 cores") as its line, so two machines compare at a glance; the OS in words ("Arch Linux on WSL") is the
// hover's, since the mark already draws it and the words wrapped every row onto two lines (2026-12-09). Without an
// engine reading the OS words are the line; a machine that never described itself is just connected.
const machineOption = (door: MachineDoor): AddOption => {
    const side = door.side;
    const engine = side?.facts?.engine;
    const os = side === undefined ? undefined : osLabel(side);
    const note = engine === undefined ? os : engineCapacity(engine);
    return {
        value: door.machineKey,
        label: door.machineLabel,
        icon: `server`,
        note: note === undefined || note === `` ? t(`setup.addSandbox.machineNote`) : note,
        hint: engine === undefined ? undefined : os,
        mark: side === undefined ? undefined : osMark(side),
    };
};

// A machine of ours: the free hours this account has left this month where it is metered, else only where it runs.
const hostedNote = (hours: { readonly remaining: number } | undefined): string =>
    hours === undefined ? t(`setup.addSandbox.hostedNote`) : t(`setup.addSandbox.hostedHoursNote`, { hours: hours.remaining }, hours.remaining);

/** Why a typed name cannot be used, or undefined when it can. */
const nameProblem = (name: string): string | undefined => {
    const clean = name.trim();
    if (clean === ``) {
        return t(`setup.addSandbox.nameNeeded`);
    }
    return clean.length > SANDBOX_NAME_MAX ? t(`setup.addSandbox.nameTooLong`, { max: SANDBOX_NAME_MAX }) : undefined;
};

/**
 * The pick shown: the reader's while it is still on offer, else the first on offer, which is the likeliest. `ways` ("More
 * ways") stand in only where nothing starts in one press, and not even then where the free machine is waiting on a Google
 * sign-in: a reader who asked for the cloud found "A command for a server" picked for them, with Create lit under it
 * (2026-12-21), when the press that answers what they asked for was the one beside it.
 */
export const pickOf = (
    picked: string | undefined,
    options: readonly AddOption[],
    ways: readonly AddOption[] = [],
    needsGoogle = false,
): string | undefined => {
    if ([...options, ...ways].some((option) => option.value === picked)) {
        return picked;
    }
    return options[0]?.value ?? (needsGoogle ? undefined : ways[0]?.value);
};

type Started =
    | { readonly kind: `here` }
    | { readonly kind: `machine`; readonly door: MachineDoor }
    | { readonly kind: `hosted` }
    // A code minted for the row, its command on the page to run on a server.
    | { readonly kind: `command` }
    // An address already answering, recorded on the row: what is left is its first start.
    | { readonly kind: `attach` };

/** Why a machine of ours is not among the picks, said where it was asked for: by name, or the only way there is. */
export type HostedProblem = `google` | `occupied` | `full` | `restricted`;

// The flows /setup runs, on the row this dialog makes.
interface Flows {
    readonly host: AddSandboxHost;
    readonly row: SetupRow;
    readonly hosted: HostedLaneApi;
    readonly setup: Ref<SetupCode | null>;
    readonly mintedFor: Ref<string | undefined>;
    // The form's answer to "Who handles the code here?", which every way of starting the row carries to the machine.
    readonly mode: Ref<SandboxMode>;
    // The form's answer to "How careful should agents be?", held in this browser until the sandbox first answers
    // (models/sandbox/guardrails/heldPosture.ts), since the guardrails are its daemon's.
    readonly posture: Ref<GuardrailPosture>;
    // The plan a machine of ours is made on, as the picker holds it (useAddPlan).
    readonly plan: AddPlan;
    // What it has to do with the person's assistant (useAddAssistant.ts).
    readonly assistant: AddAssistant;
}


// Where it can run: the platform's two offers, read once the dialog opens (an unreadable one offers nothing rather
// than guessing), and the connected machines that can make a sandbox. "More ways" beside them: the command wherever the
// platform mints addresses (a checkout's dev build included, whose command builds its image), and an address always.
const useAddOffers = ({ host, row, hosted, setup }: Flows) => {
    // Whether this platform mints addresses, which a code (this computer, a connected machine) needs; unread until `read`.
    const addressed = ref(false);
    const loaded = ref(false);
    const codeOffered = computed(() => addressed.value && !host.buildsFromCheckout);
    const onMachine = useSetupOnMachine({ offered: () => codeOffered.value && host.machines(), created: row.created, setup, mobile: host.mobile });
    // Why a machine of ours cannot start now; undefined while it can, and where the platform hosts none at all.
    const hostedProblem = computed<HostedProblem | undefined>(() => {
        if (!hosted.hostedOffered.value) {
            return undefined;
        }
        if (hosted.hostedSuspended.value) {
            return `restricted`;
        }
        if (hosted.hostedOffer.value?.needsGoogle === true || hosted.refusedForGoogle.value) {
            return `google`;
        }
        // The free machine in use is a dead end only where no plan can be bought: otherwise the plan picker offers the rest.
        if (hosted.hostedSpent.value && !plansSold(host.plans)) {
            return `occupied`;
        }
        return hosted.hostedFull.value ? `full` : undefined;
    });
    const options = computed<readonly AddOption[]>(() => [
        ...(codeOffered.value && host.inApp()
            ? [{ value: HERE, label: t(`setup.setupOnMachine.thisComputer`), icon: `desktop` as const, note: t(`setup.addSandbox.hereNote`) }]
            : []),
        ...onMachine.doors.value.map(machineOption),
        ...(hosted.hostedOffered.value && hostedProblem.value === undefined
            ? [
                  {
                      value: HOSTED,
                      label: t(`setup.addSandbox.intenticMachine`),
                      icon: `cloud` as const,
                      // What a machine of ours has that the reader's own may not: it runs while their computer sleeps.
                      tag: t(`setup.addSandbox.alwaysOn`),
                      // The free hours left say what a new one starts on only where Free is all there is; the plan says it otherwise.
                      note: hostedNote(plansSold(host.plans) ? undefined : hosted.hostedOffer.value?.hours),
                  },
              ]
            : []),
    ]);
    const moreOptions = computed<readonly AddOption[]>(() => [
        ...(addressed.value
            ? [{ value: COMMAND, label: t(`setup.addSandbox.wayCommand`), icon: `terminal` as const, note: t(`setup.addSandbox.wayCommandNote`) }]
            : []),
        { value: ATTACH, label: t(`setup.addSandbox.wayAttach`), icon: `link` as const, note: t(`setup.addSandbox.wayAttachNote`) },
    ]);
    const read = async (): Promise<void> => {
        const tier = host.tier;
        const [address, offer] = await Promise.all([
            readOffer(() => host.platform.addressOffer(), { enabled: false }),
            readOffer(() => (tier === undefined ? host.platform.hostedOffer() : host.platform.hostedOffer({ tier })), { enabled: false, remaining: 0 }),
        ]);
        addressed.value = address.kind === `answered` && address.value.enabled;
        hosted.recordOffer(offer);
        loaded.value = true;
    };
    // The cloud sandbox of the reader's own that holds the free machine, named where the form says it is in use, so the
    // way on is a press into it rather than a dead end (a returning visitor asking for a cloud sandbox has one already).
    const hostedHeldBy = computed(() =>
        hostedProblem.value === `occupied` ? ownCloudSandboxes(host.sandbox.sandboxes.value).find((box) => box.lastSeenAt !== null) : undefined,
    );
    return { loaded, codeOffered, onMachine, options, moreOptions, hostedProblem, hostedHeldBy, read };
};

// The form: the next free name, kept current with the account's list until the reader types one of their own, and the
// pick, which falls back to what is on offer. No pick at all until the offers are read: before then the only way listed is
// "More ways"' address, and falling back to it would draw its domain field for a moment and then swap it for the real pick.
const useAddForm = (
    rows: Readonly<Ref<readonly { readonly name: string }[]>>,
    offers: Pick<AddOffers, `options` | `moreOptions` | `hostedProblem` | `loaded`>,
    nameFrom: (taken: readonly string[]) => string,
) => {
    const typed = ref<string | undefined>(undefined);
    const name = computed<string>({
        get: () => typed.value ?? nameFrom(rows.value.map((entry) => entry.name)),
        set: (next) => {
            typed.value = next;
        },
    });
    const picked = ref<string | undefined>(undefined);
    const pick = computed<string | undefined>({
        get: () => (offers.loaded.value ? pickOf(picked.value, offers.options.value, offers.moreOptions.value, offers.hostedProblem.value === `google`) : undefined),
        set: (next) => {
            picked.value = next;
        },
    });
    return { name, pick, problem: computed(() => nameProblem(name.value)) };
};

// The app on this computer, handed the code as /setup's button hands it, with no folder sync (2026-12-13: opt-in from the
// Devices tab, since a synced folder is a second copy of /work on disk). The code was minted with the mode already; the
// link carries it again in the app's own spelling, for a re-mint.
const handToApp = (host: AddSandboxHost, minted: SetupCode, sandboxId: string, sandboxName: string, mode: SandboxMode): void => {
    const link: DesktopSetupArgs = {
        code: minted.code,
        sandboxId,
        name: sandboxName,
        profile: profileForMode(mode),
    };
    if (host.platformUrl !== undefined) {
        link.platformUrl = host.platformUrl;
    }
    if (host.appStays === true) {
        link.stay = true;
    }
    host.openDesktopLink(desktopSetupLink(link));
};

// The two ways a start goes after the row exists: a machine of ours, or a code handed to the app or a connected machine.
const useAddStarts = (flows: Flows, onMachine: SetupOnMachineApi) => {
    const { host, row, hosted, setup, mintedFor, mode } = flows;
    // Where the press went, once it went: the dialog draws that run instead of the form. Undefined again after a start
    // refused before anything reached a machine, so the form comes back with the reason on it.
    const started = ref<Started>();
    const error = ref<NoticeModel | null>(null);

    // Taken back: the row goes, as /setup's draft goes, and the form returns with why.
    const refused = async (notice: NoticeModel): Promise<void> => {
        error.value = notice;
        started.value = undefined;
        setup.value = null;
        mintedFor.value = undefined;
        await row.discardDraft(false);
    };

    // Why a machine of ours did not start: the platform's own words, else what it was refused for.
    const hostedRefusal = (): NoticeModel =>
        hosted.hostedError.value ?? {
            tone: `warning`,
            title: hosted.hostedFull.value ? t(`setup.setup.outMachinesRightNow`) : t(`setup.addSandbox.hostedNeedsGoogle`),
        };

    const startHosted = async (): Promise<void> => {
        hosted.machine.value = `hosted`;
        started.value = { kind: `hosted` };
        if (await hosted.provisionHosted()) {
            void host.warmCredential();
            return;
        }
        await refused(hostedRefusal());
    };

    const startWithCode = async (target: string, sandboxId: string, sandboxName: string): Promise<void> => {
        let minted: SetupCode;
        try {
            minted = await host.platform.setupCode({ sandboxId, mode: mode.value });
        } catch (err) {
            await refused(noticeFrom(err, t(`setup.useCommandLane.couldntPrepare`)));
            return;
        }
        setup.value = minted;
        mintedFor.value = MINTED;
        if (target === COMMAND) {
            started.value = { kind: `command` };
            return;
        }
        if (target === HERE) {
            started.value = { kind: `here` };
            handToApp(host, minted, sandboxId, sandboxName, mode.value);
            return;
        }
        const door = onMachine.doors.value.find((each) => each.machineKey === target);
        if (door === undefined) {
            await refused({ tone: `warning`, title: t(`setup.addSandbox.machineGone`) });
            return;
        }
        started.value = { kind: `machine`, door };
        onMachine.target.value = target;
        // A failed run keeps the row: the code reached the machine, and "Try again" presses it once more.
        await onMachine.setUpOn();
    };

    // The wait's "Start over". A machine made with a wrong address is handed back and another asked for; one the platform
    // then would not give left the row with no machine at all, and the page on "Starting the machine" with nothing starting
    // and nothing to press (2026-12-24). Said as any refused start is, so "Try again" is there.
    const restartHosted = async (): Promise<void> => {
        await hosted.restartHosted();
        if (started.value?.kind === `hosted` && hosted.hostedRow.value === null && !hosted.hostedBusy.value) {
            await refused(hostedRefusal());
        }
    };

    return { started, error, refused, startHosted, startWithCode, restartHosted };
};

type AddAssistant = ReturnType<typeof useAddAssistant>;
type AddOffers = ReturnType<typeof useAddOffers>;
type AddForm = ReturnType<typeof useAddForm>;
type AddStarts = ReturnType<typeof useAddStarts>;

// ONE PRESS AT A TIME, FOR THE ACCOUNT (2026-12-16): making a sandbox, or finishing one, from the press until it went
// somewhere is a ledger run of the account's (not of the sandbox on screen, which the new one becomes), so a second
// Create while one is in the air, from a dialog opened again or from another window, is turned away rather than making
// a second sandbox. Its outcome shows where the press was made (the dialog, Home's tile), so it raises no receipt.
const ADD_PRESS = `account/setup/add`;

/** Whether a press to make or finish a sandbox is in the air, in this window or another. */
const addPressRunning = (): boolean => operationRunning(ADD_PRESS);

// The press as one run: what it could not carry through is said on the form, as a refusal is.
const pressOnce = async (task: () => Promise<void>, error: Ref<NoticeModel | null>): Promise<void> => {
    const started = await runOperation<void>(ADD_PRESS, { what: t(`setup.addSandbox.title`), failed: t(`setup.setup.couldNotCreateSandbox`), quiet: true, task });
    if (started.kind === `ran` && started.run.failure !== undefined) {
        error.value = started.run.failure;
    }
};

// A setup finished on a machine of ours, where one was asked for by name: true once that is settled, started or refused with
// why. Out of machines a moment ago is asked again, and said if it still is: a reader who pressed for one of ours, or pressed
// "Try again" on it, is not handed a command for a terminal instead.
const finishOnOurs = async ({ hosted }: Flows, offers: AddOffers, starts: AddStarts): Promise<boolean> => {
    if (offers.hostedProblem.value === `full`) {
        await hosted.recheckCapacity();
        if (hosted.hostedFull.value) {
            await starts.refused({ tone: `warning`, title: t(`setup.setup.outMachinesRightNow`) });
            return true;
        }
    }
    if (!hosted.hostedOffered.value || offers.hostedProblem.value !== undefined) {
        return false;
    }
    track(`sandbox_add_started`, { target: `hosted`, resumed: true });
    await starts.startHosted();
    return true;
};

// A sandbox that has connected and was not removed may still live on another computer that is only off.
const mayLiveElsewhere = (row: SandboxSummary): boolean => row.lastSeenAt !== null && (row.removedAt ?? null) === null;

// The presses on what the form holds: make it, finish one left unfinished, or take the app's run to a machine of ours.
const useAddPresses = (flows: Flows, offers: AddOffers, form: AddForm, starts: AddStarts, attach: ReturnType<typeof useAddAttach>) => {
    const { host, row, hosted } = flows;
    const { name, pick, problem } = form;
    const { started, error, startHosted, startWithCode } = starts;
    const creating = computed(addPressRunning);
    // Whether the press can go now: a usable name, a pick on offer, for an address one that could be one, and for a machine
    // of ours on a plan just paid for, that payment confirmed.
    const blocked = computed(
        () =>
            problem.value !== undefined ||
            pick.value === undefined ||
            (pick.value === ATTACH && (attach.normalizedDomain.value === undefined || attach.ownAddress.value !== undefined)) ||
            (pick.value === HOSTED && flows.plan.confirming.value),
    );
    const busy = computed(() => creating.value || attach.attaching.value);

    // The row is made only on the press, under the typed name, then started where it was picked. An address makes it
    // only once the sandbox there let this account in.
    const create = async (): Promise<void> => {
        const target = pick.value;
        if (busy.value || started.value !== undefined || target === undefined || blocked.value) {
            return;
        }
        if (target === ATTACH) {
            track(`sandbox_add_started`, { target: `attach` });
            await attach.connect();
            // One already on the list is opened, not made: whatever it has to do with the assistant is said already.
            if (started.value !== undefined && row.created.value !== null && row.createdHere.value) {
                flows.assistant.made(row.created.value);
            }
            return;
        }
        error.value = null;
        await pressOnce(async () => {
            // A paid plan is held (or bought) before anything is made: a payment that does not go through leaves no row.
            if (target === HOSTED && !(await flows.plan.payFirst((notice) => (error.value = notice)))) {
                return;
            }
            const sandboxName = name.value.trim();
            let made: SandboxSummary;
            try {
                made = await host.sandbox.create(sandboxName);
            } catch (err) {
                error.value = noticeFrom(err, t(`setup.setup.couldNotCreateSandbox`));
                return;
            }
            row.created.value = made;
            row.createdHere.value = true;
            track(`sandbox_add_started`, { target: target === HERE || target === HOSTED || target === COMMAND ? target : `machine`, mode: flows.mode.value });
            holdPosture(made.id, flows.posture.value);
            flows.assistant.made(made);
            await (target === HOSTED ? startHosted() : startWithCode(target, made.id, sandboxName));
        }, error);
    };

    // A setup of the reader's own left unfinished, finished here as a new one is made (Home's `?finish=<id>`): the row it
    // has, never another. A machine of ours already on it is waited on, and one is started on it where it was asked for
    // (`machine=hosted`, the failure mail's second link) and can start; anything else gets a fresh code, run by the app on
    // this computer where there is one, else shown as the command to run. A refusal keeps the row, which was never this
    // press's to discard (`createdHere`), and says why. The app is never handed the code of one that may live elsewhere
    // unasked: that would start a second copy here.
    const resume = async (existing: SandboxSummary, asked?: `hosted`): Promise<void> => {
        if (creating.value || started.value !== undefined) {
            return;
        }
        error.value = null;
        await pressOnce(async () => {
            if (!offers.loaded.value) {
                await offers.read();
            }
            row.created.value = existing;
            row.createdHere.value = false;
            row.resuming.value = touched(existing);
            name.value = existing.name;
            if ((existing.hosted ?? null) !== null) {
                track(`sandbox_add_started`, { target: `hosted`, resumed: true });
                started.value = { kind: `hosted` };
                hosted.resumeHosted();
                void host.warmCredential();
                return;
            }
            if (asked === `hosted` && (await finishOnOurs(flows, offers, starts))) {
                return;
            }
            const target = offers.codeOffered.value && host.inApp() && !mayLiveElsewhere(existing) ? HERE : COMMAND;
            track(`sandbox_add_started`, { target, resumed: true });
            await startWithCode(target, existing.id, existing.name);
        }, error);
    };

    return { creating, blocked, busy, create, resume };
};

// The app's install on this computer given up for a machine of ours on the same row (a slow download, a restart the
// reader would rather not make): the app stops it, since the machine takes over the sandbox's address, and the run
// becomes the machine's wait. Offered only while one can start now.
const useHostedInstead = (flows: Flows, offers: AddOffers, starts: AddStarts) => {
    const { host, row, hosted } = flows;
    const { started, startHosted } = starts;
    const hostedInstead = computed(() => started.value?.kind === `here` && hosted.hostedOffered.value && offers.hostedProblem.value === undefined);
    const toHosted = async (): Promise<void> => {
        const target = row.created.value;
        if (!hostedInstead.value || target === null) {
            return;
        }
        host.openDesktopLink(desktopSetupStopLink(target.id));
        track(`sandbox_add_hosted_instead`, {});
        await startHosted();
    };

    return { hostedInstead, toHosted };
};

export const useAddSandbox = (host: AddSandboxHost) => {
    const { sandbox, platform } = host;
    const row = useSetupRow({ sandbox, enter: host.enter });
    // Hands-off by default, unless an arriving profile asks otherwise; asked on the form either way so its maker can switch
    // to hands-on before creating.
    const mode = ref<SandboxMode>(arrivingMode() ?? `hands-off`);
    // Comfort, what every sandbox starts with and the recommended answer; Secure is one press away beside it.
    const posture = ref<GuardrailPosture>(`comfort`);
    // The offer is read for the address's plan: its "none left" is Free's only where that plan is Free.
    const plan = useAddPlan(host.plans, host.sandbox, host.tier, () => (host.tier === undefined || host.tier === FREE_TIER.id) && hosted.hostedSpent.value);
    const hosted = useHostedLane({ platform, sandbox, row, project: undefined, appTakesProjects: () => false, tier: plan.laneTier, mode: () => mode.value });
    const assistant = useAddAssistant(sandbox.sandboxes);
    const flows: Flows = { host, row, hosted, setup: ref<SetupCode | null>(null), mintedFor: ref<string | undefined>(undefined), mode, posture, plan, assistant };
    // Opens the workspace once the row reports in (and, for a machine of ours, once it is ready to be used).
    const watching = useRegistryWatch({ sandbox, row, hosted, mintedFor: flows.mintedFor });
    const offers = useAddOffers(flows);
    const form = useAddForm(sandbox.sandboxes, offers, assistant.nameFrom);
    const starts = useAddStarts(flows, offers.onMachine);
    // The command's code, minted again once it runs out while the command is on the page, unless a run holds it.
    const renewal = useCodeRenewal({
        setup: flows.setup,
        shown: () => starts.started.value?.kind === `command`,
        inUse: () => (row.claimedAt.value !== null || row.report.value !== null) && setupReportView(row.report.value).failures === null,
        mint: async () => {
            const target = row.created.value;
            if (target === null) {
                throw new Error(t(`setup.addSandbox.codeRenewFailed`));
            }
            return await platform.setupCode({ sandboxId: target.id, mode: mode.value });
        },
    });
    // The command a code was minted for, and how its run is waited on (useAddCommand.ts).
    const command = useAddCommand({ setup: renewal.live, started: starts.started, row, mobile: host.mobile });
    // An address already answering: probed first, the row made only once it let this account in (useAddAttach.ts).
    const attach = useAddAttach({ host, row, error: starts.error, name: form.name, started: starts.started, minted: () => flows.setup.value?.hostname });
    const presses = { ...useAddPresses(flows, offers, form, starts, attach), ...useHostedInstead(flows, offers, starts) };

    return {
        ...form,
        mode,
        posture,
        // An account's first sandbox: its form asks where it runs, and folds the answers that already have a good default.
        first: computed(() => sandbox.sandboxes.value.every((entry) => entry.id === row.created.value?.id)),
        // The plan a machine of ours is made on: the pick, the plans offered and why one cannot be, and the press's words.
        plan,
        // Whether it is connected to the person's assistant, or made for it to live in.
        assistant,
        ...presses,
        options: offers.options,
        moreOptions: offers.moreOptions,
        hostedProblem: offers.hostedProblem,
        hostedHeldBy: offers.hostedHeldBy,
        loaded: offers.loaded,
        onMachine: offers.onMachine,
        read: offers.read,
        error: starts.error,
        started: starts.started,
        created: row.created,
        claimedAt: row.claimedAt,
        // The code minted for the row, and the address it names.
        minted: flows.setup,
        mobile: host.mobile,
        hostedWait: hosted.hostedWait,
        hostedRow: hosted.hostedRow,
        hostedBusy: hosted.hostedBusy,
        restartHosted: starts.restartHosted,
        // Why nothing is heard about the row, while the platform cannot be asked; undefined otherwise.
        unheard: watching.status,
        command,
        renewal,
        attach,
        // The same press on the same machine, with the same code: a run that failed never claimed it.
        retry: () => offers.onMachine.setUpOn(),
    };
};
