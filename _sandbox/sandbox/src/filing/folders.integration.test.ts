import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sh } from "../git/git.testing.js";
import { diskTree } from "../workspace/disk-tree.testing.js";
import { askedOf, placesIn } from "./folders.js";

const paths = (places: readonly { path: string }[]): string[] => places.map(({ path }) => path);

test("the folders that hold somebody's files, and an empty one they just made", async () => {
    const root = await diskTree({
        "money/invoices/2026-10.pdf": "x",
        "money/invoices/2026-11.pdf": "x",
        "travel/README.md": "# Travel\n\nTickets and bookings for our trips. More about it.\n",
        "travel/ticket.pdf": "x",
        "clients/": "",
        "downloads/a.pdf": "x",
        "downloads/kept/b.pdf": "x",
        "refs/paper/a.pdf": "x",
        ".intentic/config/x.pdf": "x",
        "public/shared.pdf": "x",
        "scripts/run.py": "x",
        "scripts/photo.png": "x",
        "scripts/other.py": "x",
    });
    const places = await placesIn(root, {});
    expect(paths(places)).toEqual(["travel", "clients", "money/invoices"]);
    expect(places[0]).toMatchObject({ line: "Tickets and bookings for our trips.", from: "readme", holds: ["ticket.pdf"] });
    expect(places[2]?.holds).toHaveLength(2);
});

test("of a project only what is not its code, its tests or its build", async () => {
    const root = await diskTree({
        "shop/.git/": "",
        "shop/.gitignore": "generated/\n",
        "shop/README.md": "A shop.",
        "shop/src/main.ts": "x",
        "shop/src/logo.png": "x",
        "shop/art/a.psd": "x",
        "shop/art/b.png": "x",
        "shop/public/images/hero.webp": "x",
        "shop/public/images/team.jpg": "x",
        "shop/tests/fixtures/a.pdf": "x",
        "shop/tests/fixtures/b.pdf": "x",
        "shop/generated/a.png": "x",
        "shop/generated/b.png": "x",
        "shop/docs/guide.md": "x",
        "shop/docs/more.md": "x",
        "shop/new/": "",
    });
    const places = await placesIn(root, { "shop/docs": { line: "What we tell customers" } });
    expect(paths(places)).toEqual(["shop/docs", "shop/art", "shop/public/images"]);
    expect(places[0]).toMatchObject({ line: "What we tell customers", from: "here" });
    expect(places[2]?.asks).toBe("published");
});

test("a folder whose files go to a repository's remote asks first, one git leaves out does not", async () => {
    const root = await diskTree({ "work/.gitignore": "private/\n", "work/papers/": "", "work/private/": "", "home/": "" });
    await sh(join(root, "work"), "init", "-q");
    const folders = ["work/papers", "work/private", "home"];
    expect(await askedOf(root, folders)).toEqual(new Map());
    await sh(join(root, "work"), "remote", "add", "origin", "https://example.com/work.git");
    expect(await askedOf(root, folders)).toEqual(new Map([["work/papers", "backed-up"]]));
    // the workspace's own repository, once it is backed up, is one too.
    await sh(root, "init", "-q");
    await sh(root, "remote", "add", "origin", "https://example.com/all.git");
    await mkdir(join(root, "home/letters"));
    await writeFile(join(root, ".gitignore"), "home/letters/\n");
    expect(await askedOf(root, ["home", "home/letters"])).toEqual(new Map([["home", "backed-up"]]));
});
