#!/usr/bin/env node
// The unstubbed-home check: its rule, and why, is lib/test-rules.mjs's `unstubbed-home` entry.
import { runDoorRule } from "./lib/doors.mjs";
import { testRule } from "./lib/test-rules.mjs";

runDoorRule(testRule(`unstubbed-home`));
