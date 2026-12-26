import { readonly, ref, type Ref } from "vue";
import { track } from "../../app/analytics";
import { DESKTOP_SETUP_EVENT, readDesktopSetupReport, type DesktopSetupReport } from "../../app/environments/desktopSetupReport";
import { downloadMb, type DownloadMb } from "./desktopRun";

/* The setup page remains available while setup runs in the background. */
// the desktop app's own setup report
const report = ref<DesktopSetupReport | undefined>(undefined);
// when that report was last heard
const heardAt = ref<number | undefined>(undefined);
// when the step the app last reported was first heard, which is how long a download has run
const stepSince = ref<number | undefined>(undefined);
// The step `stepSince` dates.
let lastStep: string | undefined;
let listening = false;
// What this page last told the funnel, so a bar ticking every second, or a heartbeat re-sending what it already said, is
// one event per change of state, not sixty.
let lastTold = ``;
// Whether the slow download's way out was told to the funnel: once a visit, however often it comes and goes.
let slowOfferTold = false;

// The app's reports on this page's own record, so the replay's timeline holds what the app's window was saying: the
// app's own events go out under its install id, beside this session rather than in it (desktop-app analytics.ts).
const tell = (heard: DesktopSetupReport): void => {
    const told = `${heard.state}|${heard.waitingFor ?? ``}|${heard.requirements?.join(`,`) ?? ``}`;
    if (told === lastTold) {
        return;
    }
    lastTold = told;
    track(`desktop_setup_report`, {
        state: heard.state,
        percent: heard.percent,
        ...(heard.step === undefined ? {} : { step: heard.step }),
        ...(heard.waitingFor === undefined ? {} : { waitingFor: heard.waitingFor }),
        ...(heard.requirements === undefined ? {} : { requirements: heard.requirements }),
        ...downloadMb(heard),
    });
};

export const useDesktopSetup = (): {
    readonly report: Readonly<Ref<DesktopSetupReport | undefined>>;
    readonly heardAt: Readonly<Ref<number | undefined>>;
    readonly stepSince: Readonly<Ref<number | undefined>>;
} => {
    if (!listening) {
        listening = true;
        window.addEventListener(DESKTOP_SETUP_EVENT, (event) => {
            const next = readDesktopSetupReport((event as CustomEvent<unknown>).detail);
            if (next === undefined) {
                return;
            }
            const now = Date.now();
            heardAt.value = now;
            tell(next);
            // Dated by the step's first report, not by its card: a run whose card was put away is still in it.
            if (next.state !== `closed` && (next.step !== lastStep || stepSince.value === undefined)) {
                lastStep = next.step;
                stepSince.value = now;
            }
            // The card was put away: nothing left to draw, and nothing to be stale about.
            report.value = next.state === `closed` ? undefined : next;
        });
    }
    return {
        report: readonly(report),
        heardAt: readonly(heardAt),
        stepSince: readonly(stepSince),
    };
};

// How far a slow download had got: in whole MB, and how long it still had to go where the app said.
const slowFigures = (slow: DesktopSetupReport | undefined): { remainingSeconds: number | null } & DownloadMb => ({
    remainingSeconds: slow?.remainingSeconds ?? null,
    ...downloadMb(slow),
});

// The slow download's way out went up (desktopRun.ts `slowDownload`): told once a visit, however often it comes and goes.
export const tellSlowDownloadOffered = (offered: DesktopSetupReport): void => {
    if (slowOfferTold) {
        return;
    }
    slowOfferTold = true;
    track(`setup_slow_download_offered`, slowFigures(offered));
};

// The reader took it: told on each press, with the same figures, so the offer's take-up reads off the two events.
export const tellSlowDownloadHosted = (offered: DesktopSetupReport | undefined): void => {
    track(`setup_slow_download_hosted`, slowFigures(offered));
};
