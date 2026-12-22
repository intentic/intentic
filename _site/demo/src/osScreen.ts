import type { SandboxSummary } from "@intentic/api-contract";

// INTENTIC OS'S SCREEN IN THE DEMO, from `?os=`, sticky per tab like the mode. The editor draws Intentic OS's system bar
// (`@intentic/web` shell/os/) only inside that machine's app, which says so on the window (`__INTENTIC_DESKTOP__.osShell`);
// this stands in for the app so the bar can be looked at here:
// - `?os=on` the bar over the demo's own account;
// - `?os=crowd` the same with fourteen more sandboxes, some waiting on the reader and some working, which is what the
//   bar's overflow and the clock's inbox are for;
// - `?os=off` ends it.
// The app's links (`intentic://…`, desktop.ts `openDesktopLink`) are taken here instead of leaving the page, where the
// browser would stop to ask which program opens them and take no more input until answered. The machine's state the app
// would push (the network, the sound, the battery) is pushed as the app answers the bar's `status=hello`.

const OS_KEY = `intentic.demo.os`;
type OsScreen = `on` | `crowd`;

const resolveOs = (): OsScreen | undefined => {
    const url = new URL(window.location.href);
    const asked = url.searchParams.get(`os`);
    if (asked !== null) {
        url.searchParams.delete(`os`);
        window.history.replaceState(window.history.state, ``, url);
        if (asked === `on` || asked === `crowd`) {
            window.sessionStorage.setItem(OS_KEY, asked);
        } else {
            window.sessionStorage.removeItem(OS_KEY);
        }
    }
    const held = window.sessionStorage.getItem(OS_KEY);
    return held === `on` || held === `crowd` ? held : undefined;
};

const osScreen = resolveOs();

// The crowd, which the roster sorts by name among the account's own: past the ninth (`ops` on), two wait on the reader and
// one works, so the bar has something to bring forward out of its overflow.
interface CrowdSeed {
    readonly slug: string;
    readonly color: string;
    readonly needsYou: number;
    readonly working: number;
}
const CROWD_SEEDS: readonly CrowdSeed[] = [
    { slug: `marketing`, color: `#c2703d`, needsYou: 2, working: 0 },
    { slug: `infra`, color: `#5b7fa6`, needsYou: 0, working: 1 },
    { slug: `mobile-app`, color: `#8a6fb0`, needsYou: 0, working: 0 },
    { slug: `docs-site`, color: `#4f9a7a`, needsYou: 0, working: 0 },
    { slug: `billing`, color: `#b5545c`, needsYou: 1, working: 0 },
    { slug: `design-system`, color: `#a39050`, needsYou: 0, working: 0 },
    { slug: `data-pipeline`, color: `#4d8fb5`, needsYou: 0, working: 0 },
    { slug: `support-bot`, color: `#9b6f4f`, needsYou: 1, working: 0 },
    { slug: `research`, color: `#6f7fb0`, needsYou: 2, working: 0 },
    { slug: `video`, color: `#b06f98`, needsYou: 0, working: 1 },
    { slug: `blog`, color: `#5f9a5a`, needsYou: 3, working: 0 },
    { slug: `ops`, color: `#8f8f8f`, needsYou: 0, working: 0 },
    { slug: `analytics`, color: `#c0894a`, needsYou: 0, working: 0 },
    { slug: `playground`, color: `#7a6fa6`, needsYou: 0, working: 0 },
];

const originOf = (seed: CrowdSeed): string => `https://${seed.slug}.crowd.demo.invalid`;

/** The crowd's rows as the platform lists them, after `template` (the demo's own sandbox): none unless `?os=crowd`. */
export const crowdRows = (template: SandboxSummary): SandboxSummary[] =>
    osScreen !== `crowd`
        ? []
        : CROWD_SEEDS.map((seed): SandboxSummary => ({
              ...template,
              id: `crowd-${seed.slug}`,
              name: seed.slug,
              image: null,
              color: seed.color,
              daemonUrl: originOf(seed),
              tier: `owner`,
              hosted: { state: `awake`, region: `arn`, warm: true, canRollBack: false },
              hostReport: null,
          }));

/** What one of the crowd's daemons answers `agents.attentionMine` with, by the address asked; undefined for any other. */
export const crowdAttention = (at: URL): { needsYou: number; working: number } | undefined => {
    const seed = CROWD_SEEDS.find((each) => originOf(each) === at.origin);
    return seed === undefined ? undefined : { needsYou: seed.needsYou, working: seed.working };
};

// What the app would say about this machine: on Wi-Fi, the sound up, the battery most of the way.
const MACHINE_STATUS = {
    network: { connected: true, kind: `wifi`, name: `studio`, signal: 82 },
    sound: { volume: 64, muted: false, output: `Speakers` },
    power: { battery: true, percent: 78, charging: false },
    updateStaged: false,
};

const pushMachineStatus = (): void => {
    window.dispatchEvent(new CustomEvent(`intentic-os-status`, { detail: MACHINE_STATUS }));
};

// The Navigation API's view of a navigation, as far as this reads it (lib.dom has no types for it yet).
interface NavigateEvent extends Event {
    readonly destination: { readonly url: string };
    readonly cancelable: boolean;
}

const takeAppLinks = (): void => {
    const navigation = (window as { navigation?: EventTarget }).navigation;
    navigation?.addEventListener(`navigate`, (event) => {
        const { destination, cancelable } = event as NavigateEvent;
        if (!destination.url.startsWith(`intentic:`) || !cancelable) {
            return;
        }
        event.preventDefault();
        if (destination.url.startsWith(`intentic://shell?status=hello`)) {
            // A beat later, as the app's answer arrives after the ask.
            setTimeout(pushMachineStatus, 0);
        }
    });
};

/** Says the window is Intentic OS's app when `?os=` asked for it; before the app's entry, which reads it as it draws. */
export const installOsScreen = (): void => {
    if (osScreen === undefined) {
        return;
    }
    window.__INTENTIC_DESKTOP__ = {
        version: `0.0.0-demo`,
        installId: `demo`,
        update: null,
        osShell: true,
        osDesktop: true,
        osPanels: true,
        osDock: true,
        osCards: true,
        osSettings: true,
        osPages: true,
    };
    takeAppLinks();
    console.info(`[demo] drawn as Intentic OS's screen${osScreen === `crowd` ? `, with a crowd of sandboxes` : ``} (?os=off ends it)`);
};
