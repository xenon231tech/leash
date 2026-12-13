// Refresh dashboard/vendor/stellar-sdk.min.js from the pinned npm
// dependency (@stellar/stellar-sdk in package.json). The browser bundle
// is served same-origin: esm.sh split-module loading broke class
// identity in Mises ("r.clone is not a function", 2026-12-13).
//   npm install && node scripts/vendor-sdk.mjs
import { copyFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const src = new URL("../node_modules/@stellar/stellar-sdk/dist/stellar-sdk.min.js", import.meta.url);
const dst = new URL("../dashboard/vendor/stellar-sdk.min.js", import.meta.url);
copyFileSync(src, dst);
const sha = createHash("sha256").update(readFileSync(dst)).digest("hex");
const version = JSON.parse(
  readFileSync(new URL("../node_modules/@stellar/stellar-sdk/package.json", import.meta.url), "utf8"),
).version;
console.log(`vendored @stellar/stellar-sdk@${version} sha256=${sha}`);
