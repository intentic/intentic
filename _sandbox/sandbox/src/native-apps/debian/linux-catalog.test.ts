import { AppFitSchema, AppListingSchema } from "@intentic/sandbox-contract/schemas/native-apps";
import { fetchSteps, vendorBuildsFor, vendorOf } from "../../../bin/vendor-packages.mjs";
import { SANDBOX_CHECKS } from "./checked.js";
import { commandOf, LINUX_CATALOG, listingOf, packageHere } from "./linux-catalog.js";

// One bad row here fails the whole Apps view's answer, so every row is read as the contract reads it.
test("every listing and every sandbox check is one the contract accepts, each id once", () => {
    const ids = LINUX_CATALOG.map((app) => app.id);
    expect(new Set(ids).size).toBe(ids.length);
    const refused = LINUX_CATALOG.flatMap((app) => {
        const vendor = app.sandbox?.vendor;
        const installable =
            app.builds.includes("linux") &&
            (app.packages.debian ?? app.packages.flatpak ?? vendor) !== undefined &&
            (vendor === undefined || (vendorOf(vendor) !== undefined && app.packages.debian === undefined));
        return installable && AppListingSchema.safeParse(listingOf(app)).success ? [] : [app.id];
    });
    expect(refused).toEqual([]);
    const refusedChecks = Object.entries(SANDBOX_CHECKS).flatMap(([id, { verdict, note, facts, at, shots }]) => {
        const fit = { listing: id, place: "sandbox", source: "debian", build: "linux", how: "Debian package", verdict, note, facts, checked: { at, on: "Debian trixie" }, shots };
        return ids.includes(id) && AppFitSchema.safeParse(fit).success ? [] : [id];
    });
    expect(refusedChecks).toEqual([]);
});

// Discord's entry ends its command with `--`, after which an argument is a link to open.
test("Discord installs here from its maker, and the catalog's arguments come before its entry's own", () => {
    const discord = LINUX_CATALOG.find((app) => app.id === "discord")!;
    expect(packageHere(discord)).toBe("discord");
    expect(commandOf(["/usr/bin/discord", "--url", "--"], discord)).toEqual(["/usr/bin/discord", "--disable-dev-shm-usage", "--url", "--"]);
    expect(commandOf(["/usr/bin/xterm"], undefined)).toEqual(["/usr/bin/xterm"]);
});

// ArtCraft's apps are the one maker's here that also come for ARM; its file names carry the processor as `uname -m` says it.
test("WordCraft installs from its maker on either processor, where Discord comes for one alone", () => {
    const wordcraft = LINUX_CATALOG.find((app) => app.id === "wordcraft")!;
    expect(packageHere(wordcraft)).toBe("wordcraft");
    expect(["amd64", "arm64", "riscv64"].map((arch) => vendorBuildsFor("wordcraft", arch))).toEqual([true, true, false]);
    expect(["amd64", "arm64"].map((arch) => vendorBuildsFor("discord", arch))).toEqual([true, false]);
    expect(fetchSteps("wordcraft").join("\n")).toContain("/releases/download/v${version}/wordcraft-${version}-linux-$(uname -m).deb");
});

// With OpenGL on a real graphics chip it ends as it first starts unless its maker's flag keeps it on the CPU.
test("PhotoCraft is started on the CPU, ahead of the file it is asked to open", () => {
    const photocraft = LINUX_CATALOG.find((app) => app.id === "photocraft");
    expect(commandOf(["/usr/bin/photocraft", "photo.png"], photocraft)).toEqual(["/usr/bin/photocraft", "--safe-gpu", "photo.png"]);
});

test("an app that refuses to run as root is started as an ordinary user", () => {
    const slack = LINUX_CATALOG.find((app) => app.id === "slack")!;
    expect(commandOf(["/usr/bin/slack", "-s"], slack)).toEqual(["unshare", "--user", "--map-user=1000", "--map-group=1000", "--", "/usr/bin/slack", "--disable-dev-shm-usage", "-s"]);
});
