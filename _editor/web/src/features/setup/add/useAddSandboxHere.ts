import type { HostedTierId } from "@intentic/constants";
import { useDevice } from "@intentic/ui";
import { usePoll } from "@intentic/ui/async";
import { computed, type InjectionKey, watch } from "vue";
import { desktopVersion, openDesktopLink } from "../../../app/environments/desktop";
import { environment } from "../../../app/environments/environment";
import { sellsPlans } from "../../../app/environments/nativeApp";
import { scriptSource } from "../../../app/environments/scriptCommand";
import { useGoogleIdentity } from "../../../client/auth/useGoogleIdentity";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { apiClient } from "../../../lib/useApi";
import { useHostedPlan } from "../../../models/hosted-plan/useHostedPlan";
import { POLL_EVERY_MS, RETURN_WAIT_MS } from "../../settings/hosted-plan/stripeErrand";
import { useStripeErrand } from "../../settings/hosted-plan/useStripeErrand";
import { listHereQuietly } from "../../../models/messages/listedOn";
import { markJustSetUp } from "../../../models/sandbox/live/justSetUp";
import { onScreen } from "../../../workbench/window/onScreen";
import { useDesktopSetup } from "../desktopSetup";
import { platformUrlOf } from "../flow/installCommand";
import { probeDaemon } from "../setupAttach";
import type { AddPlans } from "./useAddPlan";
import { useAddSandbox } from "./useAddSandbox";

// THE ADD SANDBOX RUN AS THIS WINDOW STARTS IT: the platform, this computer's app, the connected machines and the
// browser's own credential, wired once for the two places that draw it. Home's new sandbox (features/home/newSandbox/)
// on a desktop, and the dialog (AddSandboxDialog.vue) on a phone or in a guest's window, which has no Home to stand on.

export interface AddSandboxHereOptions {
    /**
     * Whether this page draws the app's install itself, so the app runs it out of sight instead of swapping This device
     * in over the page (desktop.ts `DesktopSetupArgs.stay`). Home does; the dialog leaves the app its card.
     */
    readonly appStays: boolean;
    /**
     * Whether the row, once it reports in, becomes the active sandbox. The dialog's always does; Home's only while the
     * reader is watching it, since a reader who went back to another sandbox's chat must not be pulled off it.
     */
    readonly selects: () => boolean;
    /** The row reported in, and was selected when `selects` said so. */
    readonly reportedIn: (sandboxId: string) => void;
    /** The tier a machine of ours is asked for, where the address named one (the pricing page's). */
    readonly tier?: HostedTierId | undefined;
    /** Stripe sent the browser back from selling that tier (`plan=welcome`): the plan is read until it shows as bought. */
    readonly paid?: boolean;
}

export const useAddSandboxHere = (options: AddSandboxHereOptions) => {
    const sandbox = useSandbox();
    const { mobile } = useDevice();
    const { getIdToken, warmIdToken } = useGoogleIdentity();
    const platformUrl = platformUrlOf(environment.api.url);
    // The account's plans, for a machine of ours made on a paid one: reserved by an account already paying, bought on
    // Stripe's page first by anyone else (the browser comes back to the cloud entry, which opens this dialog on the plan).
    const plan = useHostedPlan();
    const errand = useStripeErrand();
    // BACK FROM STRIPE'S PAGE WITH THE PLAN BOUGHT (2026-12-20). The plan this window last read, kept across the trip (the
    // query is persisted, and fresh for a minute), still says nothing is paid for, and the webhook that changes that may
    // land a few seconds after the browser does: read once, the press offered the same payment again. So the plan is read
    // at once and every few seconds until it shows as bought, for as long as Billing waits on the same return, and the
    // press waits with it.
    // allow(product-polling): Stripe's webhook reaches the platform, which pushes nothing to a page; bounded, and paused out of sight
    const confirm = usePoll({
        everyMs: POLL_EVERY_MS,
        visible: onScreen,
        check: async () => {
            await plan.refetch();
            return plan.onPlan.value;
        },
    });
    if (options.paid === true) {
        confirm.start(RETURN_WAIT_MS);
    }

    // None where no plan may be sold (the Android app): a machine of ours is then made on Free, whatever tier was named.
    const plans: AddPlans | undefined = sellsPlans()
        ? {
              state: () => plan.state.value,
              reserve: async (tier) => {
                  await plan.reserve(tier);
              },
              // allow(route-literal): the contract takes this one return address as a literal, not any path a builder makes.
              checkout: (tier) => errand.open(`checkout`, () => apiClient.hostedPlan.checkout({ tier, returnTo: `/start/hosted` })),
              confirming: () => confirm.polling.value && !plan.onPlan.value,
          }
        : undefined;

    const add = useAddSandbox({
        sandbox: {
            ...sandbox,
            select: (id) => {
                if (options.selects()) {
                    sandbox.select(id);
                }
            },
        },
        platform: apiClient.sandbox,
        inApp: () => desktopVersion() !== undefined,
        machines: () => true,
        buildsFromCheckout: platformUrl !== undefined && scriptSource.value === `checkout`,
        platformUrl,
        appStays: options.appStays,
        mobile,
        openDesktopLink,
        ...(plans === undefined ? {} : { plans, tier: options.tier }),
        getIdToken: () => getIdToken(),
        probe: probeDaemon,
        listHere: (sandboxId) => void listHereQuietly(sandboxId),
        warmCredential: async () => {
            await warmIdToken();
            if ((await getIdToken({ interactive: false })) === undefined) {
                await getIdToken({ silent: true });
            }
        },
        enter: async () => {
            const id = add.created.value?.id;
            if (id === undefined) {
                return;
            }
            // The workspace's first quiet seconds are a connection on its way, not a setup left unfinished (justSetUp.ts).
            markJustSetUp(id);
            options.reportedIn(id);
        },
    });

    // A machine of ours made: the account's plans read again, so a plan reserved for it is shown on it, not waiting.
    watch(
        () => add.hostedRow.value !== null,
        (made) => {
            if (made) {
                void plan.refetch();
            }
        },
    );

    const desktop = useDesktopSetup();
    // The app's report, while it is about this sandbox: its module state may still hold an earlier install's last word.
    const desktopReport = computed(() => {
        const report = desktop.report.value;
        return report !== undefined && (report.name === undefined || report.name === add.created.value?.name) ? report : undefined;
    });

    return { add, desktop, desktopReport };
};

export type AddSandboxHere = ReturnType<typeof useAddSandboxHere>;

/** The run a host starts, injected so a suite hands it one over a platform of its own; the one wired above otherwise. */
export const ADD_SANDBOX_HERE: InjectionKey<(options: AddSandboxHereOptions) => AddSandboxHere> = Symbol.for(`intentic.add-sandbox-here`);
