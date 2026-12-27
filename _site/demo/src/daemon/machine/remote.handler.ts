import { refuse } from "@intentic/contract-serve";
import type { SandboxHandlerOutput } from "@intentic/sandbox-contract/protocol/procedure-types";
import { DEFAULT_REMOTE_ICE_SERVERS } from "@intentic/sandbox-contract/schemas/remote-access";
import { demoDeviceReach, demoFixableReach, demoServiceInstalled, finishDemoReachCheck, setDemoService } from "../../deviceReach";
import { capabilityList } from "../account/capabilities";
import type { Doors } from "../doors";

// A person's screen and terminals on the owner's PC (fixture/devices.ts `ada-pc`, and its Arch Linux side): what each
// environment can open, as the PC's card's three switches allow (flipped on that card's form, written to the capability
// store, read back here), two monitors on the Windows side, and the shells already running on each. A screen and a
// terminal open with a path and a token as the sandbox hands them out, and the demo answers both paths as the PC's
// remoted would: deviceScreen.ts draws its monitors, deviceTerminal.ts its shells.

type RemoteStatus = SandboxHandlerOutput<`remote`, `status`>;
type RemoteTerminal = RemoteStatus[`terminals`][number];

const MONITORS: RemoteStatus[`monitors`] = [
    { id: `0`, name: `DELL U2720Q`, x: 0, y: 0, width: 3840, height: 2160, scale: 1.5, primary: true },
    { id: `1`, name: `LG 24MK600`, x: 3840, y: 0, width: 1920, height: 1080, scale: 1, primary: false },
];

const STARTED = Date.now();
// The shells each side holds, by its connection: one Windows terminal someone left open, and a distro shell in the shop.
const terminals = new Map<string, RemoteTerminal[]>([
    [`ada-pc`, [{ session: `t-7Fq2pX`, title: `pwsh`, environment: `native`, createdAt: STARTED - 25 * 60_000, viewers: 1 }]],
    [`ada-pc::wsl:archlinux`, [{ session: `t-9Hk1mR`, title: `zsh · ~/shop`, environment: `wsl:archlinux`, createdAt: STARTED - 3 * 3_600_000, viewers: 0 }]],
]);

// Each side's own environment, as the sandbox names it: each connection's own remoted serves its own (the sandbox's
// hosts/remote/remote-environments.ts), so the Windows side offers no `wsl:archlinux`, which has a connection of its own.
const SIDES = new Map([
    [`ada-pc`, `native`],
    [`ada-pc::wsl:archlinux`, `wsl:archlinux`],
]);
const known = (device: string): void => {
    if (!SIDES.has(device) && !isDemoPhone(device)) {
        refuse(`No remote access on ${device}.`, 404);
    }
};

/** What a card's switches allow now: watching its screens, driving them, and its terminals; the PC's unless one is named. */
export const remoteAllowed = (card = `ada-pc`): RemoteStatus[`allow`] => {
    const config = capabilityList().capabilities.find((capability) => capability.id === card)?.config ?? {};
    return { view: config[`remoteView`] === `on`, control: config[`remoteControl`] === `on`, terminal: config[`remoteTerminal`] === `on` };
};

/** Whether a connection is one of the phones (phoneScreen.ts draws their screens). */
export const isDemoPhone = (device: string): boolean => capabilityList().capabilities.some((card) => card.kind === `phone` && card.id === device);

// A phone's one screen, known once it has been opened, as its app says it.
const PHONE_SCREEN: RemoteStatus[`monitors`] = [{ id: `0`, name: `Phone`, x: 0, y: 0, width: 1080, height: 2400, scale: 2.625, primary: true }];
const phoneStatus = (phone: string): RemoteStatus => {
    const allow = remoteAllowed(phone);
    const status: RemoteStatus = { available: allow.view, allow, monitors: allow.view ? PHONE_SCREEN : [], environments: [], terminals: [] };
    if (!allow.view) {
        status.reason = `Watching the screen is off on "${phone}".`;
    }
    return status;
};

const token = (): SandboxHandlerOutput<`remote`, `refresh`> => ({ token: `demo.${Math.random().toString(36).slice(2)}`, expiresAt: Date.now() + 5 * 60_000 });
const segment = (device: string): string => device.replaceAll(/[^A-Za-z0-9_-]/gu, `-`);
const knownNative = (device: string): void => {
    if (device !== `ada-pc`) {
        refuse(`No Windows reachability settings on ${device}.`, 404);
    }
};
const serviceStatus = () => ({ supported: true, installed: demoServiceInstalled(), outOfDate: false });
const waitForDemoFix = async (ms: number): Promise<void> => await new Promise((resolve) => setTimeout(resolve, ms));

export const remoteDoors = {
    status: ({ device }) => {
        known(device);
        if (isDemoPhone(device)) {
            return phoneStatus(device);
        }
        const allow = remoteAllowed();
        const native = device === `ada-pc`;
        const status: RemoteStatus = {
            available: allow.view || allow.control || allow.terminal,
            allow,
            monitors: native ? MONITORS : [],
            environments: [SIDES.get(device) ?? `native`],
            terminals: terminals.get(device) ?? [],
        };
        if (!status.available) {
            status.reason = `Every remote switch on ada-pc is off.`;
        }
        return status;
    },
    openScreen: ({ device, monitor }) => {
        known(device);
        const session = `screen-${monitor ?? `0`}`;
        return {
            ...token(),
            session,
            path: `/system/device-media/${segment(device)}/${session}`,
            readOnly: !remoteAllowed(isDemoPhone(device) ? device : undefined).control,
            iceServers: DEFAULT_REMOTE_ICE_SERVERS.map((server) => ({ ...server, urls: [...server.urls] })),
        };
    },
    openTerminal: ({ device, environment }) => {
        known(device);
        const session = `t-${Math.random().toString(36).slice(2, 8)}`;
        const held = terminals.get(device) ?? [];
        const where = environment ?? SIDES.get(device) ?? `native`;
        terminals.set(device, [...held, { session, title: where === `native` ? `pwsh` : `zsh`, environment: where, createdAt: Date.now(), viewers: 1 }]);
        return { ...token(), session, path: `/system/device-terminal/${segment(device)}/${session}` };
    },
    attachTerminal: ({ device, session }) => {
        known(device);
        if (!(terminals.get(device) ?? []).some((terminal) => terminal.session === session)) {
            refuse(`No terminal ${session} on ${device}.`, 404);
        }
        return { ...token(), session, path: `/system/device-terminal/${segment(device)}/${session}` };
    },
    refresh: ({ device }) => {
        known(device);
        return token();
    },
    closeTerminal: ({ device, session }) => {
        known(device);
        terminals.set(
            device,
            (terminals.get(device) ?? []).filter((terminal) => terminal.session !== session),
        );
        return { ok: true as const };
    },
    service: ({ device }) => {
        knownNative(device);
        return serviceStatus();
    },
    changeService: async ({ device, action }) => {
        knownNative(device);
        await waitForDemoFix(900);
        setDemoService(action === `install`);
        return serviceStatus();
    },
    fixReach: async ({ device, checks, password }) => {
        knownNative(device);
        const fixable = new Map(demoFixableReach().map((check) => [check.id, check]));
        if (password === undefined && checks.some((id) => fixable.get(id)?.fix === `password`)) {
            refuse(`Enter the Windows account's password to set up automatic sign-in.`, 400);
        }
        await waitForDemoFix(3500);
        const outcomes = checks.map((id) => {
            if (!fixable.has(id)) {
                return { id, done: false, error: `This setting does not need a reachability fix.` };
            }
            finishDemoReachCheck(id);
            return { id, done: true };
        });
        return { outcomes, reach: demoDeviceReach() };
    },
} satisfies Doors<`remote`>;
