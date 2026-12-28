import type { ExtensionModule } from "@intentic/extension-api";
import type { ExtensionManifest } from "@intentic/extension-manifest";
import { extensionIdOf } from "@intentic/extension-manifest";
import * as activity from "@intentic/ext-activity";
import * as approvals from "@intentic/ext-approvals";
import * as automations from "@intentic/ext-automations";
import * as forgeInbox from "@intentic/ext-forge-inbox";
import * as gitHistory from "@intentic/ext-git-history";
import * as onlyoffice from "@intentic/ext-onlyoffice";
import * as operations from "@intentic/ext-operations";
import * as pipelines from "@intentic/ext-pipelines";
import * as preview from "@intentic/ext-preview";
import * as productHealth from "@intentic/ext-product-health";
import * as viewers from "@intentic/ext-viewers";

// First-party extensions whose code is compiled into this bundle, keyed by the id the daemon lists them under. Each
// activates through the same manifest-gated createExtensionApi path as a git-installed bundle; only its module is
// statically imported here instead of blob-loaded. Their manifests ship baked into the sandbox image, so `GET
// /extensions` lists them alongside daemon-side and git-installed ones with one on/off switch. A builtin can only touch
// the public IntenticApi, never app internals.
// Only the INCLUDED first-party set: a sandbox is not itself without these. They are the extensions
// _extensions/delivery.json marks `image` whose package exports a module (tests/builtins.test.ts holds the list to it).
// Those it marks `registry`, and the first-party ones in repositories of their own (acceptance, documentation, e-urzad,
// knowledge, deployments, issues, prawo, workflows), arrive blob-loaded like any install.

// The package namespace of a compiled-in extension: an ExtensionModule that also exports the manifest the daemon lists
// it under. Typed on the array below so a package that stops exporting one fails here.
export type BuiltinModule = ExtensionModule & { readonly manifest: ExtensionManifest };

const modules: readonly BuiltinModule[] = [automations, approvals, activity, pipelines, forgeInbox, gitHistory, onlyoffice, operations, preview, productHealth, viewers];

export const builtinModules: ReadonlyMap<string, BuiltinModule> = new Map(modules.map((module) => [extensionIdOf(module.manifest), module]));
