import { errorMessage } from "@intentic/base/errors";
import { useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";
import { osMark, platformName } from "../../../../models/sandbox/devices/deviceFacts";
import { screenRoute } from "../../../../models/sandbox/devices/deviceLinks";
import type { DeviceRow } from "../../../../models/sandbox/devices/deviceRows";
import { type RemoteTerminalInfo, useRemoteApi, useRemoteStatus } from "../../../../models/sandbox/devices/remote/remoteApi";
import { primaryMonitor, type RemoteSide, remoteSide, type StatusRead, statusWanted, terminalTitle } from "../../../../models/sandbox/devices/remote/remoteOffers";
import { closeDeviceTerminal, deviceTabName } from "../../../../models/terminal/deviceTerminals";
import { environmentTitle } from "../machineEnvironments";
import { attachDeviceTerminal, openDeviceTerminal } from "./remoteActions";

// ONE SIDE OF A COMPUTER, READ AND PRESSED: what remote access can offer there now (remoteOffers.ts), and the presses that
// open its screen, start a shell, and go to or end one already running. Read by the side's row on Remote access
// (RemoteSideRow.vue) and by a phone's computer, which opens the same things from its own tiles (mobile/).

export const useRemoteSide = (row: () => DeviceRow, machine: () => { readonly key: string; readonly name: string }) => {
    const t = useT();
    const router = useRouter();
    const { mobile } = useDevice();
    const api = useRemoteApi();

    const query = useRemoteStatus(() => (statusWanted(row()) ? row().device.hostId : undefined));
    const read = computed<StatusRead | undefined>(() => {
        if (!statusWanted(row())) {
            return undefined;
        }
        if (query.data.value !== undefined) {
            return { kind: `answered`, status: query.data.value };
        }
        return query.error.value === null ? { kind: `waiting` } : { kind: `refused`, reason: errorMessage(query.error.value) };
    });
    const side = computed<RemoteSide | undefined>(() => remoteSide(row(), read.value));
    // The switches live on the computer's card (its form, an agent, another window can flip them), so a status whose `allow`
    // no longer matches the card is read again at once rather than at the next poll.
    const { capabilities } = useCapabilities();
    const stale = computed(() => {
        const config = capabilities.value.find((capability) => capability.id === row().device.card)?.config;
        const allow = query.data.value?.allow;
        if (config === undefined || allow === undefined) {
            return false;
        }
        return (
            (config[`remoteView`] === `on`) !== allow.view ||
            (config[`remoteControl`] === `on`) !== allow.control ||
            (config[`remoteTerminal`] === `on`) !== allow.terminal
        );
    });
    watch(
        stale,
        (now) => {
            if (now && !query.isFetching.value) {
                void query.refetch();
            }
        },
        { immediate: true },
    );
    const mark = computed(() => osMark(row().device));
    const title = computed(() => environmentTitle(row()));
    // The one line under the name: why nothing here opens, else why one of the two does not, else nothing.
    const note = computed(() => {
        const now = side.value;
        if (now === undefined) {
            return undefined;
        }
        if (now.checking) {
            return t(`sandbox.deviceRemote.checking`);
        }
        if (now.blocked !== undefined) {
            return now.blocked;
        }
        const reasons = [now.screen, now.terminal].flatMap((offer) => (offer !== undefined && !offer.ready ? [offer.reason] : []));
        return reasons.length === 0 ? undefined : reasons.join(` `);
    });

    // A tab names the computer and the side's short name ("rog · Windows", "rog · archlinux"), not the OS's full one.
    const tabTitle = (environment: string): string => terminalTitle(machine().name, environment, platformName(row().device) ?? title.value);
    const failure = ref<string | undefined>();
    const opening = ref(false);
    const openTerminal = async (): Promise<void> => {
        const now = side.value;
        if (now === undefined || opening.value) {
            return;
        }
        failure.value = undefined;
        opening.value = true;
        try {
            await openDeviceTerminal({ device: now.device, environment: now.environment, title: tabTitle(now.environment) }, api, mobile.value, router);
        } catch (error) {
            failure.value = errorMessage(error);
        } finally {
            opening.value = false;
        }
    };
    const openScreen = (): void => {
        const now = side.value;
        if (now !== undefined) {
            void router.push(screenRoute(machine().key, now.device, primaryMonitor(now.monitors)?.id));
        }
    };
    const attach = (terminal: RemoteTerminalInfo): void => {
        const now = side.value;
        if (now !== undefined) {
            attachDeviceTerminal({ device: now.device, session: terminal.session, environment: terminal.environment, title: tabTitle(terminal.environment) }, mobile.value, router);
        }
    };
    const close = async (terminal: RemoteTerminalInfo): Promise<void> => {
        const now = side.value;
        if (now !== undefined) {
            await closeDeviceTerminal(deviceTabName(now.device, terminal.session), api);
            await query.refetch();
        }
    };
    return { side, mark, title, note, failure, opening, openTerminal, openScreen, attach, close };
};
