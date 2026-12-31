#!/usr/bin/env node
// `pnpm tests:worth`: what the tests of a folder notice when its code is broken, and what they have caught so far.
import { main } from "../src/worth/cli.ts";

process.exit(await main(process.argv.slice(2)));
