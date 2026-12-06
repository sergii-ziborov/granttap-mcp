import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  abandonDelivery,
  acknowledgeProcessingDelivery,
  processingDeliveryAcknowledged,
  beginDelivery,
  completeDelivery,
  hasAcceptedDelivery,
} from "../../apps/bridge/src/delivery";

test("delivery ledger makes phone retries idempotent and expires old ids", async (t) => {
  const configDir = await mkdtemp(join(tmpdir(), "granttap-delivery-"));
  const previous = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = configDir;
  t.after(() => {
    if (previous == null) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = previous;
  });

  const now = Date.now();
  assert.equal(hasAcceptedDelivery("message-a", now), false);
  assert.equal(beginDelivery("message-a", now), "started");
  assert.equal(beginDelivery("message-a", now + 1), "processing");
  assert.equal(hasAcceptedDelivery("message-a", now + 1), false);
  completeDelivery("message-a", now + 2);
  assert.equal(hasAcceptedDelivery("message-a", now + 3), true);
  assert.equal(beginDelivery("message-a", now + 3), "completed");
  assert.equal(hasAcceptedDelivery("message-a", now + 8 * 24 * 60 * 60_000), false);

  assert.equal(beginDelivery("message-b", now), "started");
  abandonDelivery("message-b", now + 1);
  assert.equal(beginDelivery("message-b", now + 2), "started");

  assert.equal(beginDelivery("message-c", now), "started");
  assert.equal(beginDelivery("message-c", now + 6 * 60_000), "processing");
  assert.equal(beginDelivery("message-c", now + 12 * 60_000), "started");
  acknowledgeProcessingDelivery("absent", now);
  assert.equal(processingDeliveryAcknowledged("absent"), false);
  assert.equal(beginDelivery("message-d", now), "started");
  assert.equal(processingDeliveryAcknowledged("message-d"), false);
  acknowledgeProcessingDelivery("message-d", now + 1);
  assert.equal(processingDeliveryAcknowledged("message-d"), true);
  completeDelivery("message-d", now + 2);
  acknowledgeProcessingDelivery("message-d", now + 3);
  assert.equal(processingDeliveryAcknowledged("message-d"), false);
  assert.equal(hasAcceptedDelivery("message-d", now + 3), true);
});


test("an interrupted ledger write preserves earlier receipts and leaves no partial file", async t => {
  const directory = await mkdtemp(join(tmpdir(), "granttap-delivery-atomic-"));
  const previous = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = directory;
  t.after(async () => {
    if (previous == null) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  });
  completeDelivery("earlier-delivery");
  const write = fs.writeFileSync;
  const failed = t.mock.method(fs, "writeFileSync", ((file, data, options) => {
    write(file, typeof data === "string" ? data.slice(0, 8) : data, options);
    throw Object.assign(new Error("Synthetic storage failure"), { code: "ENOSPC" });
  }) as typeof write);
  syncBuiltinESMExports();
  try {
    assert.throws(() => beginDelivery("interrupted-delivery"), { code: "ENOSPC" });
    assert.equal(hasAcceptedDelivery("earlier-delivery"), true);
    assert.deepEqual(await readdir(directory), ["delivery-ledger.json"]);
  } finally {
    failed.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(beginDelivery("interrupted-delivery"), "started");
  assert.equal(beginDelivery("earlier-delivery"), "completed");
});
