#!/usr/bin/env node
// leash — read-only Leash vault CLI (Stellar testnet). See `leash help`.
import { run } from "../lib/cli.mjs";

process.exitCode = await run(process.argv.slice(2));
