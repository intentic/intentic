#!/usr/bin/env node
// The real-failures check: its rule, and why, is lib/test-rules.mjs's `real-failures` entry.
import { runDoorRule } from "./lib/doors.mjs";
import { testRule } from "./lib/test-rules.mjs";

runDoorRule(testRule(`real-failures`));
