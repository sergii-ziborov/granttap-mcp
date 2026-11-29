import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { submissionManifest } from "../../../scripts/openai-submission/index.mjs";

test("OpenAI listing has supported copy, support and desktop execution metadata", () => {
  const path = join(import.meta.dirname, "../../../plugins/granttap/.codex-plugin/plugin.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  const face = manifest.interface;
  assert.ok(face.shortDescription.length <= 30, "public subtitle is at most 30 characters");
  assert.ok(face.defaultPrompt.length <= 3, "public listing has at most three starters");
  for (const field of ["websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"]) {
    assert.equal(new URL(face[field]).protocol, "https:");
  }
  assert.equal(manifest.requires_local_executor, true);
});

test("OpenAI listing says the card's QR scan signs this computer in, with no passkey", () => {
  const path = join(import.meta.dirname, "../../../plugins/granttap/.codex-plugin/plugin.json");
  const listing = submissionManifest(JSON.parse(readFileSync(path, "utf8"))) as {
    extensions: { "com.openai": { onboardingSkill: string; interface: { longDescription: string } } };
  };
  const openai = listing.extensions["com.openai"];
  assert.match(openai.interface.longDescription, /private connection card for pairing and status/);
  assert.match(openai.interface.longDescription,
    /scanning its one-time QR with a GrantTap app that has QR sign-in also signs this computer in, with no passkey/);
  assert.equal(openai.onboardingSkill, "./skills/granttap-connect/SKILL.md");
});
