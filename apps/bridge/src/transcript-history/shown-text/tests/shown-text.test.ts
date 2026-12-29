import assert from "node:assert/strict";
import test from "node:test";
import { redactSecrets } from "../../../sessions/telemetry/command-preview";
import { SHOWN_TEXT_LENGTH, shownText } from "..";

test("a text that fits is shown whole, without its secrets", () => {
  assert.deepEqual(shownText("TOKEN=abc plain"), { text: "TOKEN=[REDACTED] plain", truncated: false });
});

test("a long text shows the same beginning as if all of it had been searched", () => {
  const secret = `ghp_${"a1".repeat(18)}`;
  const raw = Array.from({ length: 4_000 }, (_, index) => `line ${index} ${index % 50 ? "ok" : secret}`).join("\n");
  const shown = shownText(raw);
  assert.equal(shown.text, redactSecrets(raw).slice(0, SHOWN_TEXT_LENGTH));
  assert.equal(shown.truncated, true);
});

test("a secret the cut runs through is never shown", () => {
  // Redaction removes nearly everything before it, which would bring the cut itself into view.
  const filler = `KEY="${"x ".repeat(16_350)}"\n`;
  for (const secret of [`ghp_${"Zq".repeat(18)}`, `PASSWORD="${"Zq zq ".repeat(200)}"`]) {
    for (let before = 0; before <= secret.length; before += 7) {
      const raw = filler + "-".repeat(Math.max(0, SHOWN_TEXT_LENGTH * 2 - filler.length - before)) + " " + secret + "tail".repeat(9_000);
      assert.ok(!shownText(raw).text.includes("Zq"), `cut ${before} characters into the secret`);
    }
  }
});

test("a megabyte of output costs about as much as its beginning", () => {
  const raw = "some ordinary output: value\n".repeat(400_000);
  const started = performance.now();
  shownText(raw);
  assert.ok(performance.now() - started < 1_000);
});
