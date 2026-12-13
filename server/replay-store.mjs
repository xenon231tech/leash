// Persistent replay guard: redeemed Leash payment tx hashes survive
// server restarts. JSON file with atomic replace; fine for a single
// merchant process (documented limit — multi-instance needs a real DB).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export class ReplayStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.hashes = new Set();
    if (filePath && existsSync(filePath)) {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      for (const h of parsed.redeemed ?? []) this.hashes.add(h);
    }
  }
  has(hash) {
    return this.hashes.has(hash);
  }
  add(hash) {
    this.hashes.add(hash);
    if (!this.filePath) return;
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${process.pid}`;
    writeFileSync(
      tmp,
      JSON.stringify({ redeemed: [...this.hashes].sort() }, null, 2) + "\n",
    );
    renameSync(tmp, this.filePath);
  }
  get size() {
    return this.hashes.size;
  }
}
