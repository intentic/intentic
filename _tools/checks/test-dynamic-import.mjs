#!/usr/bin/env node
// The test-dynamic-import check: its rule, and why, is lib/test-rules.mjs's `test-dynamic-import` entry.
import { runDoorRule } from "./lib/doors.mjs";
import { testRule } from "./lib/test-rules.mjs";

runDoorRule(testRule(`test-dynamic-import`));
