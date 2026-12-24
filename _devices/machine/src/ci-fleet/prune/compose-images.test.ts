import { readMadeFrom } from "./compose-images.js";

/* What the containers say about the stacks on an engine. The rows are omen's and radarsu-server's. */

test("each stack once per set of files, with the env file it was started with, and Windows' paths as a distro reads them", () => {
    const { used, stacks } = readMadeFrom([
        "sha256:a\tturbo-cache\t/home/me/turbo-cache\t/home/me/turbo-cache/docker-compose.yml\t/home/me/.config/turbo-cache/env",
        "sha256:b\tturbo-cache\t/home/me/turbo-cache\t/home/me/turbo-cache/docker-compose.yml\t/home/me/.config/turbo-cache/env",
        String.raw`sha256:c${"\t"}runner${"\t"}C:\Users\me\.runner${"\t"}C:\Users\me\.runner\compose.yaml,C:\Users\me\.runner\more.yaml${"\t"}`,
        "sha256:d\t\t\t\t",
        "sha256:a",
    ]);
    expect([...used]).toEqual(["sha256:a", "sha256:b", "sha256:c", "sha256:d"]);
    expect(stacks.map((stack) => [stack.project, stack.imagesArgs.join(" ")])).toEqual([
        [
            "turbo-cache",
            "compose -p turbo-cache --project-directory /home/me/turbo-cache -f /home/me/turbo-cache/docker-compose.yml --env-file /home/me/.config/turbo-cache/env --profile * config --images",
        ],
        ["runner", "compose -p runner --project-directory /mnt/c/Users/me/.runner -f /mnt/c/Users/me/.runner/compose.yaml -f /mnt/c/Users/me/.runner/more.yaml --profile * config --images"],
    ]);
});
