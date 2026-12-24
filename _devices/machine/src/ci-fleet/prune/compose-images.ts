import { wslPathOf } from "@intentic/sandbox-contract/schemas/hosts";

/* THE COMPOSE STACKS ON THIS ENGINE, AND THE IMAGES THEY NAME (2026-12-24). A stack can name an image it has not started:
   radarsu-server holds the platform's hot standby, whose `api` and `web` sit behind a profile and start only when it takes
   over. No container was ever made from them, so by containers alone they are two unused ghcr.io/intentic images, gone
   after 48 hours or on the first short pass, and a failover that cannot reach the registry has nothing to start. A stack
   says where its compose file is on each of its containers, and compose itself says which images that file names. */

const label = (name: string): string => `{{index .Config.Labels "com.docker.compose.project${name}"}}`;

/** `docker container inspect --format`: the image a container was made from, then the stack it belongs to, if any. */
export const MADE_FROM_FORMAT = ["{{.Image}}", label(""), label(".working_dir"), label(".config_files"), label(".environment_file")].join("\t");

export interface ComposeStack {
    readonly project: string;
    // `docker compose … config --images`: every image the stack names, those of services behind a profile too.
    readonly imagesArgs: readonly string[];
}

// Docker Desktop's stacks may have been started from Windows, whose paths a WSL distro reads under /mnt.
const pathHere = (path: string): string => wslPathOf(path) ?? path;

const paths = (list: string): string[] =>
    list
        .split(",")
        .filter((path) => path !== "")
        .map(pathHere);

/** What MADE_FROM_FORMAT's rows say: the ids of the images in use, and each stack once per set of files it was started from. */
export const readMadeFrom = (rows: readonly string[]): { readonly used: Set<string>; readonly stacks: ComposeStack[] } => {
    const used = new Set<string>();
    const stacks = new Map<string, ComposeStack>();
    for (const row of rows) {
        const [image = "", project = "", folder = "", files = "", envFiles = ""] = row.split("\t").map((cell) => cell.trim());
        used.add(image);
        if (project !== "" && files !== "") {
            const from = [
                ...(folder === "" ? [] : ["--project-directory", pathHere(folder)]),
                ...paths(files).flatMap((file) => ["-f", file]),
                ...paths(envFiles).flatMap((file) => ["--env-file", file]),
            ];
            const imagesArgs = ["compose", "-p", project, ...from, "--profile", "*", "config", "--images"];
            stacks.set(imagesArgs.join("\t"), { project, imagesArgs });
        }
    }
    return { used, stacks: [...stacks.values()] };
};
