import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { AppRecipeSchema } from "@intentic/sandbox-contract/schemas/app-recipe";
import { AppFitSchema, AppListingSchema } from "@intentic/sandbox-contract/schemas/native-apps";
import { fetchSteps, vendorBuildsFor, vendorOf } from "../../../bin/vendor-packages.mjs";
import { fitFor } from "./fits.js";
import { commandOf, linuxCatalog, listingOf, packageHere } from "./linux-catalog.js";

const RECIPES = join(packageRoot(import.meta.url), "app-recipes");
const files = readdirSync(RECIPES).filter((name) => name.endsWith(".json"));
const app = (id: string) => linuxCatalog().find((each) => each.id === id)!;

// Reading leaves out what the schema does not know, so a misspelt field is one that is gone once read.
test("every recipe is named after its app and says nothing the schema does not know", () => {
    const refused = files.filter((name) => {
        const written: unknown = JSON.parse(readFileSync(join(RECIPES, name), "utf8"));
        const read = AppRecipeSchema.safeParse(written);
        return !read.success || name !== `${read.data.id}.json` || !Bun.deepEquals(read.data, written);
    });
    expect(refused).toEqual([]);
});

test("every picture is one a recipe shows", () => {
    const shown = files.flatMap((name) => readFileSync(join(RECIPES, name), "utf8").match(/images\/[a-z0-9.-]+/g) ?? []);
    expect(new Set(shown)).toEqual(new Set(readdirSync(join(RECIPES, "images")).map((name) => `images/${name}`)));
});

// One bad row fails the whole Apps view's answer, so every row is read as the contract reads it.
test("every listing and its fit here is one the contract accepts, and no two apps claim one desktop entry or package", () => {
    const refused = linuxCatalog().filter(
        (each) => !AppListingSchema.safeParse(listingOf(each)).success || !AppFitSchema.safeParse(fitFor(each, { gpu: true, arch: "amd64" }, undefined)).success,
    );
    expect(refused.map(({ id }) => id)).toEqual([]);
    const claimed = linuxCatalog().flatMap((each) => [
        ...new Set([...(each.sandbox?.desktop ?? []), ...(each.packages.flatpak === undefined ? [] : [each.packages.flatpak])]),
        `package ${packageHere(each) ?? each.id}`,
    ]);
    expect(claimed.filter((name, at) => claimed.indexOf(name) !== at)).toEqual([]);
    expect(linuxCatalog().filter((each) => "kind" in each)).toEqual([]);
});

// Discord's entry ends its command with `--`, after which an argument is a link to open.
test("Discord installs here from its maker, and the catalog's arguments come before its entry's own", () => {
    expect(packageHere(app("discord"))).toBe("discord");
    expect(vendorOf("discord")?.from.kind).toBe("url");
    expect(commandOf(["/usr/bin/discord", "--url", "--"], app("discord"))).toEqual(["/usr/bin/discord", "--disable-dev-shm-usage", "--url", "--"]);
    expect(commandOf(["/usr/bin/xterm"], undefined)).toEqual(["/usr/bin/xterm"]);
});

// ArtCraft's apps are the one maker's here that also come for ARM; its file names carry the processor as `uname -m` says it.
test("WordCraft installs from its maker on either processor, where Discord comes for one alone", () => {
    expect(packageHere(app("wordcraft"))).toBe("wordcraft");
    expect(["amd64", "arm64", "riscv64"].map((arch) => vendorBuildsFor("wordcraft", arch))).toEqual([true, true, false]);
    expect(["amd64", "arm64"].map((arch) => vendorBuildsFor("discord", arch))).toEqual([true, false]);
    expect(fetchSteps("wordcraft").join("\n")).toContain("/releases/download/v${version}/wordcraft-${version}-linux-$(uname -m).deb");
});

test("an app that refuses to run as root is started as an ordinary user", () => {
    expect(commandOf(["/usr/bin/slack", "-s"], app("slack"))).toEqual(["unshare", "--user", "--map-user=1000", "--map-group=1000", "--", "/usr/bin/slack", "--disable-dev-shm-usage", "-s"]);
});

// Debian's entries for these two list none, though both take them.
test("Firefox and Chromium have the commands their packages leave out", () => {
    expect(["firefox", "chromium"].map((id) => app(id).sandbox?.commands?.map(({ args }) => args.join(" ")))).toEqual([
        ["--new-window", "--private-window"],
        ["--new-window", "--incognito"],
    ]);
});
