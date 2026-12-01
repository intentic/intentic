#!/usr/bin/env node
// The crypto-primitives check: its rule, and why, is doors.rules.mjs's `crypto-primitives` entry.
import { doorRule } from "./doors.rules.mjs";
import { runDoorRule } from "./lib/doors.mjs";

runDoorRule(doorRule(`crypto-primitives`));
