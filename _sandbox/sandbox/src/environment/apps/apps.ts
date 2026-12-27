import { join } from "node:path";
import type { AppManager } from "@intentic/sandbox-contract/schemas/environment";
import type { Services } from "../../composition.js";
import { debPath, fetchSteps, installTargets, vendorOf } from "../../../bin/vendor-packages.mjs";
import { draftFileName, draftFiles, draftTool, stepFor } from "../auto-drafts.js";
import { draftsDir, removeFromEnvironment } from "../environment.js";
import { customPath } from "../overlay.js";
import { splitBlocks } from "../overlay-blocks.js";

// Apps installed by name (`environment install <package>`, bin/environment): the CLI installs the package into the
// running container itself, then asks with `app` instead of steps, and the daemon writes the steps here and files them
// through the same draft, card, approval and rebuild an `environment propose` takes. Being asked for by name is the
// recurrence the auto-drafter otherwise waits for, so the ledger marks it explicit (runtime-installs.ts `declare`) and
// the drafter leaves it alone. Debian packages only: AppManagerSchema says why Flathub is not offered. An app Debian does
// not carry but its maker packages for it (Discord, Slack) installs by its package's name all the same, from the maker:
// bin/vendor-packages.mjs says where each one is.

// First line of every block this writes: which manager installs which package. `intentic:` keeps it off the card's
// prose (overlay-blocks.ts isDirective); bin/environment reads the same line for `environment list` and `remove`.
export const APP_MARKER = "# intentic:app";

// Debian's own rule for a package name (Policy §5.6.1): what apt-get would accept, and nothing a shell could read twice.
const DEBIAN_PACKAGE = /^[a-z0-9][a-z0-9+.-]+$/;

// Why `name` cannot be installed with `manager`, or undefined when it can.
export const appProblem = (manager: AppManager, name: string): string | undefined =>
    manager === "apt" && DEBIAN_PACKAGE.test(name) && name.length <= 64
        ? undefined
        : `"${name}" is not a Debian package name: lowercase letters, digits, "+", "-" and "." only`;

// A vendor's package in the image: fetched from its maker, or its maker's repository added, then installed with apt under
// the same cache mounts. Each rebuild takes the maker's current release, as a fresh install would.
const vendorStep = (name: string): string => {
    const targets = installTargets(name);
    const steps = [
        "set -eu",
        ...fetchSteps(name),
        "apt-get update",
        `apt-get install -y --no-install-recommends ${targets.join(" ")}`,
        ...(targets.includes(debPath(name)) ? [`rm -f ${debPath(name)}`] : []),
    ];
    return (
        `RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\\n` +
        `    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \\\n` +
        `    ${steps.join(" \\\n    && ")}`
    );
};

// The block an app is declared with: its marker, one line saying why it is there, and the very apt step the
// auto-drafter writes, both cache mounts included, so the rebuilt image installs it exactly as the CLI just did.
export const appSteps = (manager: AppManager, name: string): string =>
    `${APP_MARKER} ${manager} ${name}\n` +
    `# ${name}, installed by name with \`environment install ${name}\` and declared here so every rebuild brings it back.\n` +
    `${vendorOf(name) === undefined ? stepFor({ kind: manager, tool: name }) : vendorStep(name)}\n`;

// The app a block declares, read off its first line; undefined for a block anything else wrote.
export const appOf = (body: string): { readonly manager: AppManager; readonly name: string } | undefined => {
    const [marker, manager, name] = (body.trimStart().split("\n", 1)[0] ?? "").split(/\s+/).slice(1);
    return marker === APP_MARKER.slice(2) && manager === "apt" && name !== undefined && appProblem(manager, name) === undefined
        ? { manager, name }
        : undefined;
};

// Where an app's steps stand: approved into the custom section (what a removal has to ask for), or only a draft still
// waiting (which its asker may simply withdraw). `steps` are that block's, and `app` says whether `environment install`
// wrote them: a block someone wrote by hand under the same name is the Environment card's to take out, not this one's.
export interface AppDeclaration {
    readonly standing: "approved" | "proposed";
    readonly steps: string;
    readonly app: boolean;
}

export const appDeclaration = async (services: Services, name: string): Promise<AppDeclaration | undefined> => {
    const file = draftFileName(name);
    if (file === undefined) {
        return undefined;
    }
    const block = draftTool(file);
    const approved = splitBlocks(((await services.files.read(customPath(services))) ?? "").trim()).findLast((entry) => entry.name === block);
    if (approved !== undefined) {
        return { standing: "approved", steps: approved.body, app: appOf(approved.body)?.name === name };
    }
    const draft = ((await services.files.read(join(draftsDir(services), file))) ?? "").trim();
    return draft === "" ? undefined : { standing: "proposed", steps: draft, app: appOf(draft)?.name === name };
};

// Takes an app out of the environment (its approved block, its draft, its line in a standing proposal: the Environment
// card's own removal) and drops its explicit mark, so later runtime installs of it count as plain ones again.
export const removeApp = async (services: Services, name: string): Promise<void> => {
    const file = draftFileName(name);
    if (file !== undefined) {
        await removeFromEnvironment(services, draftTool(file));
    }
    await services.runtimeInstalls.undeclare(name);
};

// Records an app asked for by name in the runtime-install ledger, as the conversation that asked: none, for an app a
// person installed from the Apps view (native-apps/sources/debian-source.ts).
export const declareApp = async (services: Services, manager: AppManager, name: string, conversationId: string | undefined): Promise<void> => {
    await services.runtimeInstalls.declare({ kind: manager, tool: name }, `environment install ${name}`, conversationId, Date.now());
};

// Every app `environment install` declared, approved into the custom section or a draft still waiting: what
// bin/environment-apps.mjs `declaredApps` lists for `environment list`, read once for the Apps view's dock.
export const declaredAppNames = async (services: Services): Promise<ReadonlySet<string>> => {
    const names = new Set<string>();
    for (const block of splitBlocks(((await services.files.read(customPath(services))) ?? "").trim())) {
        const app = appOf(block.body);
        if (app !== undefined) {
            names.add(app.name);
        }
    }
    for (const file of await draftFiles(services.workspace.root)) {
        const app = appOf((await services.files.read(join(draftsDir(services), file))) ?? "");
        if (app !== undefined) {
            names.add(app.name);
        }
    }
    return names;
};
