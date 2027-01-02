import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import { authStateRelPath, providerAccountEntry } from "../../agent/providers/provider-module.js";
import type { AnswerWatch } from "../../usage/drift/answer-vocabulary.js";
import type { HeadroomSource } from "../../usage/headroom.js";
import type { AcpConnections } from "../acp/acp-connection.js";
import type { AcpLaunch } from "../acp/acp-spawn.js";
import { cliAccess, type ReadCliAccess } from "./vendor-cli-access.js";
import { type CliCatalog, createCliCatalog } from "./vendor-cli-catalog.js";
import { type CliStore, cliStoreDir, fileCliStore, liveCliAccounts, readCliAccounts } from "./vendor-cli-store.js";
import { cliHeadroom } from "./vendor-cli-usage.js";
import type { VendorCli } from "./vendor-cli.js";

// What a provider module holds for its CLI loop, built once at composition: the account store, the model catalog and the
// reader of what each account has left, and the module-facing answers read from them (readiness, packs, secrets rows).

// What of a CLI's accounts a runner's turns read, which is their parent's to answer (runners/sign-ins/lent-stores.ts).
export type LentCli = Pick<CliStore, "accounts" | "list" | "read"> & Pick<CliCatalog, "models"> & { readonly access: ReadCliAccess };

// How this daemon's turns run on a parent's accounts, for a CLI that can (VendorCli.lending).
export interface CliBorrowing {
    // This daemon's own accounts, or on a runner its parent's.
    readonly lent: (own: LentCli) => LentCli;
    // The command that gives the CLI an account's access tokens; undefined where the account's home is here.
    readonly commandFor: (accountId: string) => Promise<string | undefined>;
}

// One account's process for a turn: how it starts, and what to say when the vendor refused it as signed out.
export interface CliSignIn {
    readonly launch: AcpLaunch;
    readonly refused: () => Promise<string>;
}

export interface CliParts {
    readonly store: CliStore;
    readonly models: CliCatalog;
    readonly access: ReadCliAccess;
    // Undefined for an account whose sign-in is gone, which only a new one helps.
    readonly signIn: (binary: string, accountId: string) => Promise<CliSignIn | undefined>;
    // What the CLI's accounts have left, for the headroom service.
    readonly headroom: (watch: AnswerWatch) => HeadroomSource;
}

export const signInGone = (cli: Pick<VendorCli, "name">): string =>
    `${cli.name} could no longer renew this account's sign-in. Sign in again in Sandbox ▸ Models.`;

// How a turn's process signs in: from the account's home here, or on a runner with access tokens its parent hands over.
export const cliSignIn =
    (deps: {
        readonly cli: VendorCli;
        readonly store: Pick<CliStore, "homeOf" | "read" | "write">;
        readonly access: ReadCliAccess;
        readonly borrowing?: Pick<CliBorrowing, "commandFor">;
    }): CliParts["signIn"] =>
    async (binary, accountId) => {
        const { cli, store, access, borrowing } = deps;
        const home = store.homeOf(accountId);
        const launch = cli.launch(binary, home);
        const command = await borrowing?.commandFor(accountId);
        if (command === undefined || cli.lending === undefined) {
            return {
                launch,
                refused: async () => {
                    const stored = await store.read(accountId);
                    if (stored !== undefined) {
                        await store.write({ ...stored, refusedAt: Date.now() });
                    }
                    return signInGone(cli);
                },
            };
        }
        // Asked before the program starts: a parent out of reach, or a sign-in that is gone, is said in those words, where
        // the program would open a sign-in of its own that nobody here can finish.
        if ((await access(accountId)) === undefined) {
            return undefined;
        }
        await mkdir(home, { recursive: true, mode: 0o700 });
        return {
            launch: cli.lending.borrowed(launch, command),
            // The parent marks a sign-in that is really gone as it answers this; a token late or lost on the way is no such thing.
            refused: async () => ((await access(accountId)) === undefined ? signInGone(cli) : `${cli.name} lost its sign-in on the way from the sandbox. Send again.`),
        };
    };

export const createCliParts = (
    cli: VendorCli,
    input: { readonly authRoot: string; readonly logger: Logger; readonly acpConnections: () => AcpConnections; readonly borrowing?: CliBorrowing },
): CliParts => {
    const dir = cliStoreDir(input.authRoot, cli);
    const store = fileCliStore(dir, cli, input.logger);
    const probe = { cli, store, connections: input.acpConnections, probeDir: join(tmpdir(), `intentic-${cli.runtime}-probe`) };
    const catalog = createCliCatalog({ ...probe, persistPath: join(dir, "models.json") });
    const own: LentCli = { accounts: store.accounts, list: store.list, read: store.read, models: catalog.models, access: cliAccess(probe) };
    // The accounts, their model list and their tokens; the homes, and all that writes an account, stay this daemon's.
    const { models, access, ...accounts } = input.borrowing?.lent(own) ?? own;
    return {
        store: { ...store, ...accounts },
        models: { models, forget: catalog.forget, withModels: catalog.withModels },
        access,
        signIn: cliSignIn({ cli, store, access, ...opt("borrowing", input.borrowing) }),
        // This daemon's own accounts alone: a parent reads what its accounts have left itself.
        headroom: (watch) => cliHeadroom(probe, watch),
    };
};

// Whether a turn on the CLI's loop could be served from what is on disk: a sign-in it has not refused.
export const cliReady = async (parts: Pick<CliParts, "store">): Promise<boolean> => (await liveCliAccounts(parts.store)).length > 0;

// The pack an account on disk asks the owner's next rebuild to bake; read from the file-backed store, never a probe.
export const cliPacks = async (cli: VendorCli, authRoot: string): Promise<readonly string[]> =>
    (await readCliAccounts(cliStoreDir(authRoot, cli))).length > 0 ? [cli.engine] : [];

// One secrets-inventory row per account, filed under the provider and named for the program.
export const cliSecretEntries = async (cli: VendorCli, parts: Pick<CliParts, "store">) =>
    (await parts.store.list()).map((account) =>
        providerAccountEntry(cli.provider, cli.name, account.id, account.label, authStateRelPath(cli.authDir, `${account.id}.json`)),
    );
