import { readFileSync } from "node:fs";
import { StackOperationAskSchema } from "@intentic/sandbox-contract/schemas/device-stacks";
import { z } from "zod";
import { takeOverCommandLedger } from "../../command-ledger.js";
import { machineStackOperations } from "./operations.js";
import { ended, GRANTED, pushed, SANDBOX } from "./operations-testing.js";

/* AN AGENT'S PROCESS, for operations-docker.integration.test.ts to kill: the real operations over the real docker, started
   the way the resident starts them, and the sandbox's side of one operation. Prints how that ended, once it has. Run with
   the file the operation is in; not part of the build. */

const { ask: asked, files } = z.object({ ask: StackOperationAskSchema, files: z.record(z.string(), z.string()) }).parse(JSON.parse(readFileSync(process.argv[2] ?? "", "utf8")));
if (asked.op !== "begin") {
    throw new Error("only an operation to begin is run here");
}
// Pushed into this computer's own home, which is this process's.
const ask = { ...asked, deploy: { ...asked.deploy, source: pushed(files) } };
const log = (message: string): void => void process.stderr.write(`${message}\n`);
await takeOverCommandLedger(log);
const operations = machineStackOperations(log);
await operations.start();
let operation = await ended(operations, ask.id, ask.deploy.name);
if (operation === undefined) {
    log("handed over");
    await operations.ask(ask, GRANTED, SANDBOX);
    operation = await ended(operations, ask.id, ask.deploy.name);
}
// Until it is tidied, which is when it can be collected.
// allow(product-polling): a test's own process, asking as the sandbox does, which is refused until then and told nothing
for (let collected = operation === undefined; !collected; ) {
    collected = await operations.ask({ op: "collect", id: ask.id, name: ask.deploy.name }, GRANTED, SANDBOX).then(
        () => true,
        async () => await new Promise<false>((resolve) => setTimeout(() => resolve(false), 20)),
    );
}
process.stdout.write(JSON.stringify(operation));
process.exit(0);
