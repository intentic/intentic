import { config } from "zod";

// The daemon's schemas are parsed by zod's interpreter, never by the code zod would generate for each on its first parse.
// The contract holds over a thousand, and the generated functions cost 19 to 34 MB once each route had answered (2026-12-29,
// the shipped image, three pairs), with no difference in latency or CPU. Zod reads this as a schema is built, so main.ts
// imports it before anything that holds one.
config({ jitless: true });
