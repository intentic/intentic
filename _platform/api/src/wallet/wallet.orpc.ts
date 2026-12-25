import { apiContract } from "@intentic/api-contract";
import { normalizeHostPattern } from "@intentic/sandbox-contract/policy/secret-hosts";
import { normalizeUsd } from "@intentic/sandbox-contract/x402";
import { implement, ORPCError } from "@orpc/server";
import type { Config } from "../config.js";
import type { OrpcContext } from "../context.js";
import { requireUser } from "../guards.js";
import { approve, approversOf, pinApprover } from "./wallet-approvals.js";
import { type ChainReader, chainReader } from "./wallet-chain.js";
import { cdpOnrampUrl } from "./wallet-cdp.js";
import { type CustodyGateway, custodyGateway, walletEnabled } from "./wallet-custody.js";
import { fundingOf } from "./wallet-fund.js";
import { paymentsOf, signerStatusOf } from "./wallet-ledger.js";
import { catchUpWallet } from "./wallet-reconcile.js";
import { ensureWallet, storedPolicyOf, walletSelect } from "./wallet-store.js";
import { cardUser, type WalletCardOrpcDeps, walletCardRoutes } from "./cards/wallet-cards.orpc.js";
import { withdraw } from "./wallet-withdraw.js";

const os = implement(apiContract).$context<OrpcContext>();

/* THE OWNER'S SIDE OF THE SIGNER, over their session and nowhere else (wallet.routes.ts states why the signer re-checks
 * everything on every signature: the container is not a trust boundary). (2026-12-21) The whole policy, the wallet as
 * the signer sees it, its history, the passkeys that may approve, a yes on one payment or withdrawal, the withdrawal and
 * where to add money. */

export interface WalletOrpcDeps extends WalletCardOrpcDeps {
    // Injectable so tests drive the routes without a custody provider, a chain or Coinbase's onramp.
    readonly custody?: CustodyGateway;
    readonly chain?: ChainReader;
    readonly onramp?: (config: Config, address: string) => Promise<string>;
    readonly now?: () => Date;
}

const enabledUser = (context: OrpcContext) => {
    const user = requireUser(context);
    if (!walletEnabled(context.config)) {
        throw new ORPCError(`NOT_FOUND`, { message: `wallet signing is not enabled on this platform` });
    }
    return user;
};

// The owner's host list as stored patterns, normalized and deduplicated, or BAD_REQUEST naming what is no host.
const hostsOrRefuse = (entries: readonly string[] | undefined, list: string): string[] | undefined => {
    if (entries === undefined) {
        return undefined;
    }
    const invalid = entries.filter((entry) => normalizeHostPattern(entry) === undefined);
    if (invalid.length > 0) {
        throw new ORPCError(`BAD_REQUEST`, { message: `the ${list} holds what is no host name: ${invalid.join(`, `)}` });
    }
    return [...new Set(entries.flatMap((entry) => normalizeHostPattern(entry) ?? []))];
};

export const walletRoutes = (deps: WalletOrpcDeps = {}) => {
    const gateway = (config: Config): CustodyGateway => deps.custody ?? custodyGateway(config);
    const chain = deps.chain ?? chainReader();
    const now = deps.now ?? (() => new Date());
    const onramp = deps.onramp ?? ((config: Config, address: string) => cdpOnrampUrl(config, address));
    return {
        ...walletCardRoutes(deps),
        setPolicy: os.wallet.setPolicy.handler(async ({ context, input }) => {
            const user = enabledUser(context);
            const allowHosts = hostsOrRefuse(input.allowHosts, `allow list`);
            const denyHosts = hostsOrRefuse(input.denyHosts, `deny list`);
            const wallet = await ensureWallet(context.prisma, gateway(context.config), user.id, input.network);
            // A passkey asked for on every approval with none pinned would leave nothing able to approve.
            if (input.requirePasskey === true && (await context.prisma.walletApprover.count({ where: { userId: user.id } })) === 0) {
                throw new ORPCError(`PRECONDITION_FAILED`, { message: `pin a passkey as a wallet approver before asking for one on every approval` });
            }
            const updated = await context.prisma.wallet.update({
                where: { id: wallet.id },
                // Absent fields leave the stored value as it is (Prisma reads undefined as "unchanged").
                data: {
                    perPaymentMaxUsd: normalizeUsd(input.perPaymentMaxUsd),
                    dailyCapUsd: normalizeUsd(input.dailyCapUsd),
                    unaskedMaxUsd: input.unaskedMaxUsd === undefined ? undefined : normalizeUsd(input.unaskedMaxUsd),
                    allowHosts,
                    denyHosts,
                    requirePasskey: input.requirePasskey,
                },
                select: walletSelect,
            });
            return storedPolicyOf(updated);
        }),
        status: os.wallet.status.handler(async ({ context, input }) => {
            const user = enabledUser(context);
            const wallet = await ensureWallet(context.prisma, gateway(context.config), user.id, input.network);
            // Today's spend as the next signature will count it: a row past its window settled or lapsed first (wallet-reconcile.ts).
            await catchUpWallet(context.prisma, chain, context.logger, wallet.id, `overdue`, now());
            const [signer, approvers] = await Promise.all([signerStatusOf(context.prisma, chain, wallet, now()), approversOf(context.prisma, user.id)]);
            return { ...signer, approvers };
        }),
        history: os.wallet.history.handler(async ({ context, input }) => {
            const user = enabledUser(context);
            const wallet = await context.prisma.wallet.findUnique({ where: { userId_network: { userId: user.id, network: input.network } }, select: { id: true } });
            if (wallet === null) {
                return { payments: [] };
            }
            await catchUpWallet(context.prisma, chain, context.logger, wallet.id, `open`, now());
            return { payments: await paymentsOf(context.prisma, { userId: user.id, walletId: wallet.id, limit: input.limit }) };
        }),
        pinApprover: os.wallet.pinApprover.handler(async ({ context, input }) => {
            const user = enabledUser(context);
            return pinApprover(context.prisma, context.config, user.id, input);
        }),
        unpinApprover: os.wallet.unpinApprover.handler(async ({ context, input }) => {
            const user = enabledUser(context);
            // The last approver of a wallet that asks for a passkey stays: without it nothing could approve.
            const held = await context.prisma.walletApprover.count({ where: { userId: user.id } });
            const asking = await context.prisma.wallet.count({ where: { userId: user.id, requirePasskey: true } });
            if (held <= 1 && asking > 0) {
                throw new ORPCError(`PRECONDITION_FAILED`, { message: `this is the last passkey able to approve, and a wallet asks for one; turn that off first` });
            }
            await context.prisma.walletApprover.deleteMany({ where: { userId: user.id, credentialId: input.credentialId } });
            return { ok: true as const };
        }),
        approve: os.wallet.approve.handler(async ({ context, input }) => {
            // (2026-12-21) A card purchase needs a card rail, not the USDC signer.
            const user = input.subject.kind === `card` ? cardUser(context) : enabledUser(context);
            return approve(context.prisma, context.config, user.id, input, now());
        }),
        withdraw: os.wallet.withdraw.handler(async ({ context, input }) => {
            const user = enabledUser(context);
            return withdraw({ prisma: context.prisma, custody: gateway(context.config), chain, logger: context.logger, now: now() }, user.id, input);
        }),
        fund: os.wallet.fund.handler(async ({ context, input }) => {
            const user = enabledUser(context);
            const wallet = await ensureWallet(context.prisma, gateway(context.config), user.id, input.network);
            return fundingOf(context.config, wallet, (address) => onramp(context.config, address));
        }),
    };
};
