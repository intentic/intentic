// The recovery panel: what the machine checked, ONE thing to press picked by where the reader is, and everything else
// one fold away under one shell choice.
import "@intentic/testing/dom";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { installI18n } from "@intentic/ui/i18n";
import PrimeVue from "primevue/config";
import { computed, defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { listedDevice } from "../../../testing/listedDevice";
import { sandboxSummary } from "../../../testing/sandboxSummary";
import type { DiagnosisNotice } from "../diagnosis/presentation";
import { mounting } from "../../../testing/mounting";
import { provided } from "../../../testing/inSetup";

const draw = mounting();

const SLUG = `sandbox-3c469e9d6c58`;
const active = ref(sandboxSummary({ id: `quiet`, name: `Quiet`, tier: `owner` }));
const lab = sandboxSummary({ id: `lab`, name: `Lab`, tier: `owner` });
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ active, sandboxes: computed(() => [active.value, lab]), select: jest.fn(), refresh: jest.fn(async () => []) }) }));
jest.doMock(`../../../models/sandbox/environment/servingSlug`, () => ({ useServingSlug: () => computed(() => SLUG) }));
// The owner's machine found nothing yet and the diagnosis hands out the fix: the case every rule below varies.
const stuck: DiagnosisNotice = {
    title: `Quiet isn't answering`,
    body: ``,
    waiting: false,
    tone: `warning`,
    chain: [],
    action: `fix`,
    otherActions: [],
    findings: [],
    passed: [],
    sayAtOnce: false,
    awaits: `answer`,
};
const notice = ref<DiagnosisNotice>(stuck);
jest.doMock(`./useVisibleOutage`, () => ({ useDiagnosisNotice: () => computed(() => notice.value), useVisibleOutage: () => ({ elapsed: ref(0) }) }));
const takeOver = jest.fn(async (_input: { sandboxId: string }) => ({ ok: true }));
jest.doMock(`../../../lib/useApi`, () => ({ apiClient: { sandbox: { takeOver } } }));
// Inside the desktop app, where the app's own fix, Repair and an agent on this computer can be offered.
const openDesktopLink = jest.fn();
const desktopActual = await import(`../../../app/environments/desktop`);
jest.doMock(`../../../app/environments/desktop`, () => ({ ...desktopActual, desktopVersion: () => `1.0.0`, openDesktopLink }));
const relays = ref<{ sandboxId: string; devices: Device[] }[]>([]);
jest.doMock(`../live/useDeviceRelays`, () => ({ useDeviceRelays: () => ({ relays: computed(() => relays.value), looking: ref(false), look: async () => {} }) }));
const manageDeviceSandbox = jest.fn(async () => `Restarted.`);
jest.doMock(`../../../models/sandbox/devices/useDevices`, () => ({ manageDeviceSandbox }));
jest.doMock(`../overview/version/HostedRollbackDialog.vue`, () => ({ default: defineComponent({ render: () => null }) }));

const { scriptSource } = await import("../../../app/environments/scriptCommand");
// Where this window last reached a sandbox over loopback, it is on this very computer (onThisComputer.ts).
const { rememberRoute } = await import("../../../client/endpoint/onThisComputer");
const reachedHere = (yes: boolean): void =>
    rememberRoute(`quiet`, yes ? { kind: `local`, base: `https://local.example:41234` } : { kind: `public`, base: `https://${SLUG}.sbx.intentic.dev` });
const { useOsPreference } = await import("@intentic/ui");
const { FIX_CODE_MINT } = await import("../diagnosis/fixCommand");
const { default: SandboxRecovery } = await import("./SandboxRecovery.vue");
const mintFake = async (): Promise<{ code: string; expiresAt: string }> => ({ code: `FIXCODE1234`, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });

const rogWith = (running: boolean): Device =>
    listedDevice({ key: `rog`, label: `rog`, hostId: `rog`, online: true, sandboxes: [{ slug: SLUG, container: `intentic-sandbox-${SLUG}`, running, image: `img` }] });

const mount = async (): Promise<HTMLElement> => {
    const page = defineComponent({ render: () => h(`div`) });
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:any(.*)*`, component: page }] });
    await router.push(`/`);
    const el = draw(SandboxRecovery, {}, { plugins: [(app) => app.use(router), (app) => app.use(PrimeVue), installI18n], provides: [provided(FIX_CODE_MINT, mintFake)] });
    // The fix code is minted on mount, a promise away.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    return el;
};
const words = (buttons: Iterable<HTMLElement>): string[] => [...buttons].map((button) => button.textContent?.trim() ?? ``);
// What is pressed or read without opening anything, and what waits behind "Other options".
const upFront = (el: HTMLElement): HTMLElement[] =>
    [...el.querySelectorAll<HTMLElement>(`button, pre`)].filter((node) => node.closest(`details`) === null && node.textContent?.trim() !== `Copy`);
const folded = (el: HTMLElement): HTMLButtonElement[] =>
    [...el.querySelectorAll<HTMLButtonElement>(`details button`)].filter((button) => button.textContent?.trim() !== `Copy`);

beforeEach(() => {
    scriptSource.value = `published`;
    useOsPreference().cmdOs.value = `unix`;
});

const quiet = active.value;
afterEach(() => {
    active.value = quiet;
    relays.value = [];
    reachedHere(false);
    notice.value = stuck;
    manageDeviceSandbox.mockClear();
    openDesktopLink.mockClear();
});

describe(`the one press`, () => {
    it(`is the app's own fix where this window runs on the sandbox's computer, with the command only behind the fold`, async () => {
        reachedHere(true);
        const el = await mount();
        expect(words(upFront(el))).toEqual([`Fix it`]);
        upFront(el)[0]?.click();
        expect(openDesktopLink).toHaveBeenCalledWith(`intentic://fix?slug=${SLUG}&code=FIXCODE1234`);
        expect(el.querySelector(`details pre`)?.textContent).toBe(`curl -fsSL https://intentic.dev/fix/FIXCODE1234 | sh`);
        expect(el.querySelector(`details`)?.textContent).toContain(`Or type it in a terminal on its computer:`);
        // The app's press already leads, so it is not offered twice.
        expect(words(folded(el))).not.toContain(`Fix it on this computer`);
    });

    // The app runs the fix out of sight, and its first report can be minutes away (2026-12-31).
    it(`says the app's fix was asked for, and sends it once however often it is pressed`, async () => {
        reachedHere(true);
        const el = await mount();
        const fix = el.querySelector<HTMLButtonElement>(`[data-recovery-fix-here]`);
        expect(el.textContent).not.toContain(`Sent to the app.`);
        fix?.click();
        await nextTick();
        fix?.click();
        expect(openDesktopLink).toHaveBeenCalledTimes(1);
        expect(el.textContent).toContain(`Sent to the app. It asks before it restarts anything.`);
    });

    it(`is a restart pressed through a sibling that reaches the machine, never a command to paste`, async () => {
        relays.value = [{ sandboxId: `lab`, devices: [rogWith(false)] }];
        const el = await mount();
        expect(words(upFront(el))).toEqual([`Restart it on rog`]);
        expect(el.textContent).toContain(`Through Lab, which reaches rog:`);
        upFront(el)[0]?.click();
        await nextTick();
        expect(manageDeviceSandbox).toHaveBeenCalledWith(`rog`, SLUG, `restart`, expect.objectContaining({ at: `lab` }));
    });
});

describe(`other options`, () => {
    it(`ask before a rollback through the sibling, and send nothing on the first press`, async () => {
        relays.value = [{ sandboxId: `lab`, devices: [rogWith(false)] }];
        const el = await mount();
        folded(el)
            .find((button) => button.textContent?.trim() === `Revert on rog`)
            ?.click();
        await nextTick();
        expect(document.body.textContent).toContain(`Revert on rog?`);
        expect(manageDeviceSandbox).toHaveBeenCalledTimes(0);
    });

    // A sandbox asleep and waking (or a machine mending it) is a wait, not a fault: nothing beside it says "repair".
    it(`are not there while the diagnosis is still a wait`, async () => {
        notice.value = { ...stuck, title: `Waking Quiet`, waiting: true, tone: `info`, action: undefined };
        const el = await mount();
        expect(el.textContent).not.toContain(`Repair`);
        expect(el.querySelector(`details`)).toBeNull();
        expect(upFront(el)).toEqual([]);
    });
});

// Its owner named another computer for the day this one is lost.
describe(`the way over to a second computer`, () => {
    const now = Date.now();
    const second = { host: `omen`, heardAt: new Date(now).toISOString(), here: true, backupAt: new Date(now - 7 * 3_600_000).toISOString() };
    const silence = { since: `2026-12-31T10:00:00.000Z`, toldAt: `2026-12-31T10:05:00.000Z`, tag: `silence-1`, title: ``, body: `` };

    it(`leads where only a command could be typed, says how old the backup is, and asks before it is sent`, async () => {
        active.value = { ...quiet, silence, secondHost: second };
        const el = await mount();
        expect(words(upFront(el))).toEqual([`Let omen take over`]);
        expect(el.textContent).toContain(`From the backup made 7h ago.`);
        // The command for its own computer is still there, one fold away.
        expect(el.querySelector(`details pre`)?.textContent).toContain(`FIXCODE1234`);
        upFront(el)[0]?.click();
        await nextTick();
        expect(takeOver).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain(`Work done since then stays on`);
        [...document.body.querySelectorAll<HTMLButtonElement>(`[role="alertdialog"] button, [role="dialog"] button`)]
            .find((button) => button.textContent?.trim() === `Take over`)
            ?.click();
        await nextTick();
        expect(takeOver).toHaveBeenCalledWith({ sandboxId: `quiet` });
    });

    it(`stands behind a press that mends the first computer`, async () => {
        active.value = { ...quiet, silence, secondHost: second };
        relays.value = [{ sandboxId: `lab`, devices: [rogWith(false)] }];
        const el = await mount();
        expect(words(upFront(el))).toEqual([`Restart it on rog`]);
        expect(words(folded(el))).toContain(`Let omen take over`);
    });

    it(`says what that computer does once pressed for, and offers no second press`, async () => {
        active.value = { ...quiet, silence, secondHost: { ...second, takingSince: new Date(now).toISOString() } };
        const el = await mount();
        expect(el.textContent).toContain(`omen is restoring the backup`);
        expect(words(upFront(el))).toEqual([]);
    });

    it(`is not there while no computer is named`, async () => {
        active.value = { ...quiet, silence, secondHost: null };
        const el = await mount();
        expect(el.querySelector(`[data-take-over]`)).toBeNull();
    });
});
