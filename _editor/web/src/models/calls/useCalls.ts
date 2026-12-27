import { within } from "@intentic/base/async";
import type { LiveCall, LiveIce, LiveSeat, S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import { computed, type ComputedRef, effectScope, ref, shallowRef, type ShallowRef, watch } from "vue";
import { nativeKeepsCalls } from "../../app/environments/nativeApp";
import { onNativeHangUp, tellNativeCall } from "../../app/environments/nativeCall";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { daemonErrorMessage } from "../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { useTier } from "../../client/sandbox/useTier";
import { S2S_LIVE_CALLS } from "../../lib/queryKeys";
import { UNPERSISTED } from "../../lib/queryPersistence";
import { onScreen } from "../../workbench/window/onScreen";
import { chosenMic } from "../voice/micChoice";
import { browserCodecs } from "./callLink";
import { callsApiAt } from "./callsApi";
import { type CallEnd, type CallSession, createCallSession } from "./callSession";
import { addressHidden, chosenCamera } from "./camChoice";
import { inCall } from "./inCall";
import { createOwnMedia, type OwnMedia } from "./ownMedia";
import { ringOut, soundOver } from "./ringtone";

/* THE CALL THIS WINDOW IS IN, one at a time, held here rather than by any page, so it goes on wherever the person goes: to
 * another page, or to another sandbox, whose calls are its own (`sandbox` is the one this belongs to). Answering another
 * hangs this one up. What is drawn of it is features/calls/. */

/** Why a call did not happen, or stopped, that the person is told of. */
export type CallTrouble =
    | { readonly kind: `noMicrophone` | `noCamera` | `noScreen` | `needsRelay` }
    | { readonly kind: `notTaken`; readonly seats: readonly LiveSeat[] }
    | { readonly kind: `refused`; readonly words: string };

export interface CurrentCall {
    readonly sandbox: string;
    /** Whom it was made to, or came from: whose conversation it is in. */
    readonly contact: string;
    readonly session: CallSession;
    readonly media: OwnMedia;
    readonly video: boolean;
    readonly outgoing: boolean;
    /** Whom its sandbox knows, once read: whose face each person wears. Its own, as another sandbox may be on screen. */
    readonly known: Readonly<ShallowRef<readonly S2sContact[]>>;
}

// this window's own call, whichever sandbox is on screen
const current = shallowRef<CurrentCall>();
/** Its pictures have the window; put away it is a small card, and it goes on. */
// this window's own, as the call is
const spread = ref(false);
// this window's own, as the call is
const trouble = shallowRef<{ readonly what: CallTrouble; readonly contact: string; readonly video: boolean }>();
// Rings put out of sight in this window alone, by their call's id.
// calls of every sandbox, by ids no two share
const hushed = shallowRef<ReadonlySet<string>>(new Set());

/** Whether this browser can be in a call at all: a page without a secure origin has no microphone to give. */
const callsWork = (): boolean => `RTCPeerConnection` in globalThis && typeof globalThis.navigator?.mediaDevices?.getUserMedia === `function`;

/* THE WAY TO THE OTHERS: servers and passes, kept while they are good, so a call starts with them in hand. */

const ICE_KEPT_MS = 30 * 60_000;
const ICE_WAIT_MS = 1_000;
interface Way {
    readonly ice: LiveIce;
    readonly readAt: number;
}
// a way per sandbox, by its id
const ways = new Map<string, Way>();
const asking = new Map<string, Promise<void>>();
const goodWay = (sandbox: string): Way | undefined => {
    const way = ways.get(sandbox);
    const now = Date.now();
    return way !== undefined && now - way.readAt < ICE_KEPT_MS && (way.ice.until ?? Number.POSITIVE_INFINITY) > now + ICE_KEPT_MS ? way : undefined;
};
const findWay = (sandbox: string, contact?: string): Promise<void> => {
    const under = `${sandbox} ${contact ?? ``}`;
    const held =
        asking.get(under) ??
        callsApiAt(sandbox)
            .ice(contact)
            .then((ice) => void ways.set(sandbox, { ice, readAt: Date.now() }))
            // a call without them still finds its way across one network, and the ring itself says what is wrong.
            .catch(() => undefined)
            .finally(() => asking.delete(under));
    asking.set(under, held);
    return held;
};
/** As a conversation opens: the way to its contact is opened too, so that calling it is quick. */
export const readyToCall = (contact: string): void => {
    const sandbox = activeSandboxId.value;
    if (sandbox !== undefined && callsWork()) {
        void findWay(sandbox, contact);
        void browserCodecs();
    }
};
const wayReady = async (sandbox: string): Promise<void> => {
    if (goodWay(sandbox) === undefined) {
        await within(findWay(sandbox), ICE_WAIT_MS, undefined);
    }
};
/** Whether the sandbox has a relay, as far as is known: what hiding this computer's address takes. */
export const relayAt = (sandbox: string): boolean => ways.get(sandbox)?.ice.relay === true;
const configAt = (sandbox: string): RTCConfiguration => ({
    iceServers: (ways.get(sandbox)?.ice.iceServers ?? []).map((server) => ({ ...server })),
    iceTransportPolicy: addressHidden.value === undefined ? `all` : `relay`,
    bundlePolicy: `max-bundle`,
    rtcpMuxPolicy: `require`,
});

/* RINGS MADE READY: a call that rings here has its answer waiting, by its id. */

interface Prepared {
    readonly session: CallSession;
    readonly media: OwnMedia;
}
// by a call's id, which no two sandboxes share
const prepared = new Map<string, Promise<Prepared>>();

const make = async (sandbox: string): Promise<Prepared> => {
    const cell: { session?: CallSession } = {};
    const media = createOwnMedia(() => cell.session?.refresh());
    const session = createCallSession({
        api: callsApiAt(sandbox),
        media,
        codecs: await browserCodecs(),
        config: () => configAt(sandbox),
        over: (how) => ended(session, how),
    });
    cell.session = session;
    return { session, media };
};
/** Reads the offer that rang, so that answering is one press and one crossing. */
export const prepareAnswer = (sandbox: string, call: LiveCall): void => {
    if (call.ring !== undefined && !prepared.has(call.id)) {
        void wayReady(sandbox);
        prepared.set(
            call.id,
            make(sandbox).then((made) => {
                made.session.prepare(call);
                return made;
            }),
        );
    }
};
/** Lets go of answers to calls that ring no more. */
export const keepPrepared = (ringing: ReadonlySet<string>): void => {
    for (const [id, making] of prepared) {
        if (!ringing.has(id)) {
            prepared.delete(id);
            void making.then(({ session }) => session.forget());
        }
    }
};

/* WHAT GOES ON AROUND A CALL, for as long as there is one. */

const around = effectScope(true);
const TROUBLE_SHOWN_MS = 8_000;
let forgetting: ReturnType<typeof setTimeout> | undefined;
const tellTrouble = (what: CallTrouble, contact: string, video: boolean): void => {
    clearTimeout(forgetting);
    trouble.value = { what, contact, video };
    forgetting = setTimeout(() => (trouble.value = undefined), TROUBLE_SHOWN_MS);
};
export const dismissTrouble = (): void => {
    clearTimeout(forgetting);
    trouble.value = undefined;
};

const ended = (session: CallSession, how: CallEnd): void => {
    const call = current.value;
    if (call?.session !== session) {
        return;
    }
    current.value = undefined;
    inCall.value = false;
    spread.value = false;
    if (how.kind === `failed`) {
        tellTrouble({ kind: `notTaken`, seats: how.seats }, call.contact, call.video);
    }
    soundOver();
};

let watching = false;
const watchAround = (): void => {
    if (watching) {
        return;
    }
    watching = true;
    around.run(() => {
        // The same call to whoever it rings: quiet once anybody is there.
        const waits = computed(() => current.value?.outgoing === true && current.value.session.connectedAt.value === undefined && !current.value.session.people.value.some((each) => each.seat.state === `in`));
        watch(waits, (on, _, done) => {
            if (on) {
                done(ringOut());
            }
        }, { immediate: true });

        const name = computed(() => current.value?.session.people.value.map((each) => each.seat.name ?? each.seat.sandbox).join(`, `));
        const shows = computed(() => current.value !== undefined && (current.value.media.camera.value !== undefined || current.value.session.people.value.some((each) => each.shows.camera || each.shows.screen)));
        watch([() => current.value !== undefined, name, shows], ([on, who, video]) => tellNativeCall(on ? { name: who ?? ``, video } : undefined));

        // Only while there is a call: with nobody to hear it, the app ends what it took for one by itself.
        watch(() => current.value !== undefined, (on, _, done) => {
            if (on) {
                done(onNativeHangUp(() => current.value?.session.hangUp()));
            }
        }, { immediate: true });

        // A picture is looked at without a hand on anything, which a screen takes for nobody being there.
        let lock: WakeLockSentinel | undefined;
        const awake = async (): Promise<void> => {
            if (shows.value && onScreen.value && `wakeLock` in navigator) {
                // refused on a low battery, and the screen dims as it would.
                lock = await navigator.wakeLock.request(`screen`).catch(() => undefined);
            } else {
                await lock?.release().catch(() => undefined);
                lock = undefined;
            }
        };
        // The system takes it back from a page out of sight, so it is asked for again on the return.
        watch([shows, onScreen], () => void awake());
        watch([current, onScreen], ([call, seen]) => call?.media.stepAway(nativeKeepsCalls() && !seen));

        watch(chosenMic, () => void current.value?.media.openVoice().catch(() => undefined));
        watch(chosenCamera, () => void current.value?.media.turnCamera().catch(() => undefined));
        watch(addressHidden, () => current.value?.session.heal());

        const heal = (): void => current.value?.session.heal();
        globalThis.addEventListener(`online`, heal);
        // Wi-Fi left for the phone's own network and back. Chrome's, ahead of the types.
        const network = (navigator as { connection?: EventTarget & { type?: string } }).connection;
        let kind = network?.type;
        network?.addEventListener(`change`, () => {
            if (network.type !== kind) {
                kind = network.type;
                heal();
            }
        });
        // Said straight to the others' browsers; the sandbox gives the seat up by itself if its word does not arrive.
        globalThis.addEventListener(`pagehide`, () => current.value?.session.hangUp());
        globalThis.addEventListener(`beforeunload`, (event) => {
            if (current.value !== undefined) {
                event.preventDefault();
            }
        });
    });
};

/* DOING. */

const refusedMic = (error: unknown): boolean => error instanceof Error && (error.name === `NotAllowedError` || error.name === `NotFoundError` || error.name === `SecurityError`);
// Whether the microphone opens without asking: then nothing waits for it.
const micGranted = async (): Promise<boolean> => {
    try {
        return (await navigator.permissions.query({ name: `microphone` })).state === `granted`;
    } catch {
        return false;
    }
};
const camera = async (media: OwnMedia, contact: string, on: boolean): Promise<void> => {
    try {
        await media.showCamera(on);
    } catch {
        tellTrouble({ kind: `noCamera` }, contact, true);
    }
};

const hidesInVain = async (sandbox: string): Promise<boolean> => {
    await wayReady(sandbox);
    return addressHidden.value !== undefined && !relayAt(sandbox);
};

const enter = (call: Omit<CurrentCall, `known`>): void => {
    watchAround();
    dismissTrouble();
    current.value?.session.hangUp();
    const known = shallowRef<readonly S2sContact[]>([]);
    // without them everybody wears their initials.
    void callsApiAt(call.sandbox).contacts().then((contacts) => (known.value = contacts), () => undefined);
    current.value = { ...call, known };
    inCall.value = true;
    // Pictures want the room; a voice is a card at the side of whatever the person was doing.
    spread.value = call.video;
};

/** Calls contacts of the sandbox on screen, all of them into one call. */
export const startCall = async (contacts: readonly string[], video: boolean): Promise<void> => {
    const sandbox = activeSandboxId.value;
    const [contact] = contacts;
    if (sandbox === undefined || contact === undefined) {
        return;
    }
    if (await hidesInVain(sandbox)) {
        tellTrouble({ kind: `needsRelay` }, contact, video);
        return;
    }
    const { session, media } = await make(sandbox);
    enter({ sandbox, contact, session, media, video, outgoing: true });
    const voice = media.openVoice();
    if (video) {
        void camera(media, contact, true);
    }
    try {
        // Nobody is rung to hear nothing: asked for the first time, the microphone comes before the ring.
        if (await micGranted()) {
            voice.catch(() => undefined);
        } else {
            await voice;
        }
        await session.start(contacts, video);
    } catch (error) {
        if (current.value?.session === session) {
            session.forget();
            tellTrouble(refusedMic(error) ? { kind: `noMicrophone` } : { kind: `refused`, words: daemonErrorMessage(error) }, contact, video);
        }
    }
};

/** Answers a call that rings here, or comes into one going on. */
export const joinCall = async (sandbox: string, call: LiveCall, video: boolean): Promise<void> => {
    if (await hidesInVain(sandbox)) {
        tellTrouble({ kind: `needsRelay` }, call.contact, video);
        return;
    }
    const ready = prepared.get(call.id);
    prepared.delete(call.id);
    const { session, media } = await (ready ?? make(sandbox));
    enter({ sandbox, contact: call.contact, session, media, video: video || call.video, outgoing: false });
    // They are heard whether or not this microphone opens, so nothing waits for it.
    void media.openVoice().catch(() => tellTrouble({ kind: `noMicrophone` }, call.contact, video));
    if (video) {
        void camera(media, call.contact, true);
    }
    try {
        await session.join(call);
    } catch (error) {
        if (current.value?.session === session) {
            session.forget();
            tellTrouble({ kind: `refused`, words: daemonErrorMessage(error) }, call.contact, video);
        }
    }
};

/** Turns a ringing call away for everybody here. */
export const declineCall = async (sandbox: string, call: LiveCall): Promise<void> => {
    hushed.value = new Set([...hushed.value, call.id]);
    // it rings out by itself where this does not arrive.
    await callsApiAt(sandbox).decline(call.id).catch(() => undefined);
};

/** Mutes, and speaks again; a microphone that did not open is asked for once more. */
export const toggleVoice = async (): Promise<void> => {
    const call = current.value;
    if (call?.media.unheard.value === true) {
        call.media.mute(false);
        await call.media.openVoice().catch(() => tellTrouble({ kind: `noMicrophone` }, call.contact, call.video));
    } else {
        call?.media.mute(!call.media.muted.value);
    }
};
export const toggleCamera = async (): Promise<void> => {
    const call = current.value;
    if (call !== undefined) {
        const on = call.media.camera.value === undefined;
        await camera(call.media, call.contact, on);
        spread.value = spread.value || on;
    }
};
export const toggleScreen = async (): Promise<void> => {
    const call = current.value;
    if (call === undefined) {
        return;
    }
    try {
        await call.media.shareScreen(call.media.screen.value === undefined);
    } catch (error) {
        // NotAllowedError is the picker closed without a pick, which is an answer.
        if (!(error instanceof Error) || error.name !== `NotAllowedError`) {
            tellTrouble({ kind: `noScreen` }, call.contact, true);
        }
    }
};
export const inviteToCall = async (contact: string): Promise<void> => {
    const call = current.value;
    try {
        await call?.session.invite(contact);
    } catch (error) {
        tellTrouble({ kind: `refused`, words: daemonErrorMessage(error) }, contact, call?.video ?? false);
    }
};
/** Whom the call's own sandbox could ring into it now. */
export const callableInto = (call: CurrentCall): readonly S2sContact[] => {
    const there = new Set(call.session.people.value.map((each) => each.seat.contact));
    return call.known.value.filter((contact) => mayCall(contact) && !there.has(contact.id));
};

/** Whether a contact can be called as far as this side knows: messages may go both ways between the two. */
export const mayCall = (contact: S2sContact | undefined): boolean =>
    contact?.state === `accepted` && contact.grants.message && contact.theirGrants?.message !== false;

export interface Calls {
    readonly current: typeof current;
    readonly spread: typeof spread;
    readonly trouble: typeof trouble;
    /** Calls that ring at the sandbox on screen and that this window has not put away. */
    readonly rings: ComputedRef<readonly LiveCall[]>;
    /** Calls going on there that this window is not in, by the contact whose conversation they are in. */
    readonly goingOn: ComputedRef<ReadonlyMap<string, LiveCall>>;
    readonly served: ComputedRef<boolean>;
}

/** The calls of the sandbox on screen, as it pushes them, and this window's own. */
export const useCalls = (): Calls => {
    const { isGuest } = useTier();
    const served = computed(() => !isGuest.value && supportsRoute(`liveCalls.start`) && callsWork());
    const { query } = useSandboxQuery({
        queryKey: S2S_LIVE_CALLS.of(UNPERSISTED),
        queryFn: async () => (await callsApiAt(undefined).list()).calls,
        enabled: served,
    });
    const elsewhere = computed(() => (query.data.value ?? []).filter((call) => call.id !== current.value?.session.call.value?.id));
    return {
        current,
        spread,
        trouble,
        rings: computed(() => elsewhere.value.filter((call) => call.ring !== undefined && !hushed.value.has(call.id))),
        goingOn: computed(() => new Map(elsewhere.value.filter((call) => call.ring === undefined && call.seats.some((seat) => seat.state === `in`)).map((call) => [call.contact, call]))),
        served,
    };
};
