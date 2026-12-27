import { machinesOf } from "@intentic/sandbox-contract/schemas/devices";
import { shellQuote } from "@intentic/sandbox-run/quote";
import type { Tip } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { runSeveringDeviceCommand, useDevices, useHostHolding } from "../../../../models/sandbox/devices/useDevices";
import { useOperation } from "../../../../workbench/operations/operations";

// THE QUICK RESTART ONTO THE CHECKOUT'S CODE, as the two rows that offer it draw it (VersionDrift where the page and the
// sandbox disagree, CheckoutFreshnessRow where only the checkout moved; RestartControl.vue is its press). A dev sandbox
// runs the code straight off the checkout, not out of the image: a restart picks a change up, a full image rebuild is
// not needed for one.

export const useDevRestart = (slug: () => string | undefined, root: () => string | undefined) => {
    const t = useT();

    // Whole in itself, as the machine is asked it (device-commands.ts `dev-restart`): pasted anywhere on that computer it
    // finds the checkout, where there is one recorded.
    const command = computed(() => {
        const script = `_sandbox/sandbox/scripts/dev-restart.sh`;
        const at = root();
        return [`sh`, at === undefined ? script : shellQuote(`${at}/${script}`), ...(slug() === undefined ? [] : [slug()])].join(` `);
    });

    // The environment holding this sandbox's checkout, when it is a connected device: then the restart is a button here
    // and the command only for a checkout nothing can reach. The checkout, not merely the machine — a PC reports this
    // container through its Windows side too, and the restart is a `sh` line in a folder only one side has.
    const holding = useHostHolding(slug, root);
    const { devices, loaded } = useDevices({ poll: false });
    const online = computed(() => devices.value.filter((device) => device.hostId !== undefined && device.online === true));
    // dev-restart.sh is a unix line whatever else is true, so a door that runs one itself is the first choice; a Windows
    // door is still offered when it is the only one, since the daemon crosses into that PC's distro from there.
    const unixDoors = computed(() => online.value.filter((device) => device.platform !== `windows`));
    // Which machine runs this sandbox is itself read off the daemon's fleet payload, so a daemon far enough behind to
    // disagree about that payload answers "none" — and the one button that fixes it would vanish with the field it was
    // gated on, exactly when this row is on screen. A single online machine is not a guess, so it is offered: the restart's
    // argv names this sandbox's own slug on the far side, so a machine that doesn't hold it refuses rather than restarting
    // something else. Two of them is a guess, and stays the command; two doors onto one PC (Windows and a distro on it)
    // are one machine, and the distro's door is the one that can run the script.
    const hostId = computed(
        () => holding.value ?? (machinesOf(online.value).length === 1 ? (unixDoors.value[0] ?? online.value[0])?.hostId : undefined),
    );

    // The restart is this sandbox's, not one row's: kept in the operations ledger, so a reader who opens another section
    // while it runs comes back to it still running (and both rows' buttons still held), then to how it ended.
    const operation = useOperation(`sandbox/dev-restart`);
    const busy = operation.busy;
    const done = computed(() => operation.operation.value?.state === `done`);

    // What the button does, on hover rather than as two lines under it. The note heads off the other button on the same
    // card: "Rebuild from checkout" builds a whole new image and takes minutes, and this gap doesn't need it.
    const tip = computed<Tip | undefined>(() =>
        hostId.value === undefined || busy.value || done.value
            ? undefined
            : {
                  title: t(`sandbox.sandboxBehindCard.restartTipTitle`),
                  rows: [
                      { label: t(`sandbox.sandboxBehindCard.restartTipOn`), value: hostId.value },
                      { label: t(`sandbox.sandboxBehindCard.restartTipTakes`), value: t(`sandbox.sandboxBehindCard.restartTipAboutMinute`) },
                      { label: t(`sandbox.sandboxBehindCard.restartTipKeeps`), value: t(`sandbox.sandboxBehindCard.restartTipKeepsWhat`) },
                  ],
                  note: t(`sandbox.sandboxBehindCard.restartTipNote`),
              },
    );

    const start = async (): Promise<void> => {
        const id = hostId.value;
        if (id === undefined || busy.value) {
            return;
        }
        const what = t(`sandbox.sandboxBehindCard.restartingTheSandbox`);
        await operation.run({
            what,
            failed: (error) => noticeFrom(error, t(`sandbox.sandboxBehindCard.couldntRestart`), { tone: `warning` }),
            // The silence this causes is the restart, said so by every surface rather than read as a fault: from the ask, since
            // the machine can take the sandbox down before its answer arrives, until the sandbox answers again.
            endsInRestart: { quiet: { title: what, detail: t(`sandbox.sandboxBehindCard.restartingOn`, { hostId: id }) }, untilAnswered: true },
            task: async () => {
                // Undefined is the expected ending: the container being restarted is the one answering this request.
                await runSeveringDeviceCommand(id, `dev-restart`);
            },
        });
    };

    return {
        slug: computed(slug),
        hostId,
        command,
        /** The device list has not answered yet, so no door is not "no computer". */
        reading: computed(() => hostId.value === undefined && loaded.value.state === `waiting`),
        busy,
        done,
        /** The machine's refusal: an older container with no checkout recorded, a device with commands switched off. */
        failed: computed(() => operation.failure.value),
        tip,
        start,
    };
};

export type DevRestart = ReturnType<typeof useDevRestart>;
