import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const repositoryRoot = join(import.meta.dirname, "../..");

function readJson(relativePath: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(repositoryRoot, relativePath), "utf8")) as Record<string, unknown>;
}

test("Grok marketplace indexes the GrantTap plugin", () => {
  const marketplace = readJson(".grok-plugin/marketplace.json");
  const plugins = marketplace.plugins as Array<{ name: string; source: { type: string; path: string } }>;
  assert.equal(marketplace.name, "granttap");
  assert.equal(plugins.length, 1);
  assert.equal(plugins[0]?.name, "granttap");
  assert.equal(plugins[0]?.source.type, "local");
  assert.equal(plugins[0]?.source.path, "./plugins/granttap");
  assert.equal(existsSync(join(repositoryRoot, "plugins/granttap/.grok-plugin/plugin.json")), true);
  assert.equal(existsSync(join(repositoryRoot, "plugins/granttap/.mcp.json")), true);
});

test("Claude Code plugin is stdio because Claude Desktop refuses a non-https sign-in page", () => {
  const plugin = readJson("plugins/granttap/.claude-plugin/plugin.json");
  const marketplace = readJson(".claude-plugin/marketplace.json");
  const servers = plugin.mcpServers as Record<string, {
    command?: string; args?: string[]; url?: string; env?: Record<string, string>;
  }>;
  const cursor = readJson("cursor-plugin/mcp.json") as { mcpServers: { granttap: { command: string; args: string[] } } };
  assert.equal(servers.granttap?.command, cursor.mcpServers.granttap.command);
  assert.deepEqual(servers.granttap?.args, cursor.mcpServers.granttap.args, "one tested bootstrap serves both stdio plugins");
  assert.equal(servers.granttap?.url, undefined);
  assert.deepEqual(servers.granttap?.env, { PATH: "${PATH}:${HOME:-}/.granttap/bin" },
    "Claude Desktop's PATH omits version managers, so the monitor's Node link comes last");
  const listing = (marketplace.plugins as Array<{ name: string; version: string }>)[0];
  assert.equal(listing?.version, plugin.version, "the marketplace offers the version it ships");
});

test("Codex and Grok Build use the same OAuth HTTP service", () => {
  const codex = readJson("plugins/granttap/.codex-plugin/plugin.json");
  const servers = codex.mcpServers as Record<string, { type: string; url: string }>;
  assert.deepEqual(servers, {
    granttap: { type: "http", url: "http://127.0.0.1:17342/mcp" },
  });
  const otherHosts = readJson("plugins/granttap/.mcp.json").mcpServers;
  assert.deepEqual(otherHosts, servers);
});

test("Cursor plugin is stdio so Cloud does not fetch loopback", () => {
  const plugin = readJson("cursor-plugin/.cursor-plugin/plugin.json");
  const mcp = readJson("cursor-plugin/mcp.json") as {
    mcpServers: { granttap: { command?: string; args?: string[]; url?: string; type?: string } };
  };
  const hosts = readJson("plugins/granttap/.mcp.json") as {
    mcpServers: { granttap: { type?: string; url?: string } };
  };
  assert.equal(plugin.name, "granttap");
  assert.equal(typeof plugin.version, "string");
  assert.match(String(plugin.version), /^0\.1\.\d+$/);
  assert.equal(plugin.logo, "assets/logo.svg");
  assert.equal(hosts.mcpServers.granttap.url, "http://127.0.0.1:17342/mcp");
  assert.equal(mcp.mcpServers.granttap.command, "node");
  assert.equal(mcp.mcpServers.granttap.args?.[0], "-e");
  const bootstrap = mcp.mcpServers.granttap.args?.[1] ?? "";
  assert.equal(bootstrap, readFileSync(join(repositoryRoot, "cursor-plugin/stdio-bootstrap.cjs"), "utf8")
    .replace(/^#![^\n]*\n/, ""));
  const runtime = bootstrap.match(/granttap-mcp@\d+\.\d+\.\d+/)?.[0];
  assert.ok(runtime, "Cursor pins an exact published runtime");
  for (const file of ["cursor-plugin/stdio-bootstrap.cjs", "cursor-plugin/README.md"]) {
    assert.ok(readFileSync(join(repositoryRoot, file), "utf8").includes(runtime), `${file} uses the same runtime`);
  }
  assert.equal(mcp.mcpServers.granttap.url, undefined);
  assert.equal(existsSync(join(repositoryRoot, "cursor-plugin/.cursor-plugin/plugin.json")), true);
  assert.equal(existsSync(join(repositoryRoot, "cursor-plugin/mcp.json")), true);
});

test("Cursor publishes one GrantTap listing, never a second marketplace plugin", () => {
  const marketplace = readJson(".cursor-plugin/marketplace.json");
  const plugin = readJson("cursor-plugin/.cursor-plugin/plugin.json");
  const plugins = marketplace.plugins as Array<{ name: string; source: string; logo: string; version: string }>;
  assert.equal(marketplace.name, "granttap");
  assert.equal(plugins.length, 1, "a second plugins[] row becomes a second Marketplace card");
  assert.equal(plugins[0]?.name, "granttap");
  assert.equal(plugins[0]?.name, plugin.name);
  assert.equal(plugins[0]?.source, "cursor-plugin");
  assert.equal(plugins[0]?.version, plugin.version);
  assert.match(plugins[0]?.logo ?? "", /cursor-plugin\/assets\/logo\.svg/);
  assert.equal(existsSync(join(repositoryRoot, "cursor-plugin/.cursor-plugin/marketplace.json")), false);
  assert.equal(existsSync(join(repositoryRoot, ".cursor-plugin/plugin.json")), false);
});

test("each host directs the person to the actual connection card", () => {
  const cursorSkill = readFileSync(join(repositoryRoot, "cursor-plugin/skills/connect/SKILL.md"), "utf8");
  const cursorCommand = readFileSync(join(repositoryRoot, "cursor-plugin/commands/connect.md"), "utf8");
  const hostSkill = readFileSync(join(repositoryRoot, "plugins/granttap/skills/granttap-connect/SKILL.md"), "utf8");
  const codex = readJson("plugins/granttap/.codex-plugin/plugin.json");
  const face = (codex.interface ?? {}) as { longDescription?: string; websiteURL?: string };
  for (const text of [cursorSkill, cursorCommand, hostSkill]) {
    assert.match(text, /Call `connection_status`/);
    assert.match(text, /connection card/);
    assert.match(text, /granttap\.com\/connect/);
    assert.doesNotMatch(text, /Show the returned QR image directly in the conversation/);
  }
  assert.match(face.longDescription ?? "", /connection card/);
  assert.match(face.longDescription ?? "", /granttap\.com\/connect/);
  assert.equal(face.websiteURL, "https://granttap.com/connect");
});

function readText(relativePath: string): string {
  return readFileSync(join(repositoryRoot, relativePath), "utf8");
}

const CONNECT_DOCS = [
  "README.md",
  "plugins/granttap/README.md",
  "plugins/granttap/skills/granttap-connect/SKILL.md",
  "cursor-plugin/README.md",
  "cursor-plugin/skills/connect/SKILL.md",
  "cursor-plugin/commands/connect.md",
  "docs/cursor-authorize.md",
];

test("connect docs and listings say the QR scan signs in, not that the QR is a fallback", () => {
  const codex = readJson("plugins/granttap/.codex-plugin/plugin.json");
  const longDescription = ((codex.interface ?? {}) as { longDescription?: string }).longDescription ?? "";
  const texts: Array<[string, string]> = [
    ...CONNECT_DOCS.map((file): [string, string] => [file, readText(file)]),
    ["codex listing", longDescription],
  ];
  for (const [name, text] of texts) {
    assert.match(text, /scan/i, `${name} tells the person to scan the QR`);
    assert.match(text, /signs (?:this computer )?in/, `${name} says the scan signs in`);
    assert.doesNotMatch(text, /QR fallback|is the fallback|as the fallback/i, `${name} no longer calls the QR a fallback`);
    assert.doesNotMatch(text, /admits only a signed-in computer/, `${name} drops the passkey-first relay rule`);
  }
  for (const file of ["README.md", "plugins/granttap/README.md", "plugins/granttap/skills/granttap-connect/SKILL.md",
    "cursor-plugin/skills/connect/SKILL.md"]) {
    assert.match(readText(file), /passkey or login is\s+optional/i, `${file} makes the passkey optional`);
  }
  assert.match(longDescription, /passkey or login is optional/i);
  for (const listing of [readJson("plugins/granttap/.claude-plugin/plugin.json"), readJson("cursor-plugin/.cursor-plugin/plugin.json")]) {
    assert.match(String(listing.description), /signs (?:this computer|it) in/);
  }
});

test("docs name one phone-app path for scanning a computer's QR, and the card's own labels", () => {
  // The shipped app has one button, "Add a device (Scan QR)", and its support text says Devices → Add a device (Scan QR).
  for (const file of CONNECT_DOCS) {
    const text = readText(file);
    assert.doesNotMatch(text, /Settings → Connections/, `${file} uses Devices → Add a device (Scan QR)`);
    assert.doesNotMatch(text, /Add a\s+device\s+→\s+Scan QR/, `${file} names the app's one button`);
    // The phone app's own label ("… add a passkey or login to keep it") is not the card's.
    assert.doesNotMatch(text, /Add another device|Signed in\s+automatically\s+·\s+add a passkey or\s+login(?!\s+to\s+keep it)/,
      `${file} quotes the card's buttons as they are`);
  }
  for (const file of ["README.md", "plugins/granttap/README.md", "plugins/granttap/skills/granttap-connect/SKILL.md",
    "cursor-plugin/README.md", "cursor-plugin/skills/connect/SKILL.md", "docs/cursor-authorize.md"]) {
    assert.match(readText(file), /Devices\s+→\s+Add a\s+device\s+\(Scan QR\)/, `${file} names the scan path`);
  }
  for (const file of ["README.md", "plugins/granttap/README.md", "plugins/granttap/skills/granttap-connect/SKILL.md"]) {
    assert.match(readText(file), /Add a passkey or\s+login/, `${file} names the card's button`);
  }
});

test("README does not offer QR sign-in as available in the released runtime or app", () => {
  const readme = readText("README.md");
  const availableNow = readme.slice(readme.indexOf("Available now,"), readme.indexOf("Coming with the next GrantTap MCP release"));
  assert.ok(availableNow.length > 0, "both sections exist");
  assert.doesNotMatch(availableNow, /QR scan signs in/);
  assert.match(readme, /With an older GrantTap app the scan only pairs: then run `granttap sign-in`/);
  assert.doesNotMatch(readme, /Coming in the next iPhone and iPad update \(1\.0\.3\)/, "1.0.3 is on the App Store");
});

test("README describes QR sign-in, relay coverage and the MCP contract rows", () => {
  const readme = readText("README.md");
  assert.match(readme, /computer signed in, phone not: the phone joins this computer's account/);
  assert.match(readme, /GrantTap's\s+relay serves an account that holds the app purchase/);
  assert.doesNotMatch(readme, /needs a subscription/, "the app is one purchase; the plans are retired");
  assert.match(readme, /With your own relay a QR alone is enough/);
  assert.match(readme, /granttap phone add\|reconnect/);
  assert.match(readme, /`granttap sign-in` is optional/);
  assert.match(readme, /\| `sign_in` \| Optional: give this computer's automatic GrantTap account its first passkey or login/);
  assert.doesNotMatch(readme, /add a passkey or a login (?:and password )?to this computer's GrantTap\s+account/,
    "a passkey or login is added only to an automatic account");
  assert.match(readme, /\| `connect` \| QR first:/);
  assert.match(readme, /\| `connect_with_passkey` \| Deprecated alias of `sign_in`/);
  assert.doesNotMatch(readme, /\| `reconnect` \| The QR fallback/);
  assert.match(readme, /sealed mailbox also carries a\s+one-time account grant/);
});

test("SECURITY.md describes the QR's account grant, automatic accounts and merges", () => {
  const security = readText("SECURITY.md");
  assert.match(security, /POST \/api\/account\/machines\/automatic/);
  assert.match(security, /one-time account grant inside the sealed mailbox payload/);
  assert.match(security, /stores only its hash; it lives 15\s+minutes, like the QR, works once/);
  assert.match(security, /is delegated: it cannot add or replace credentials/);
  assert.match(security, /A merge only ever folds an automatic account away/);
  assert.match(security, /Show the QR only to the person at this computer/);
});

test("public install docs distinguish Git plugins from approved listings", () => {
  const readme = readFileSync(join(repositoryRoot, "README.md"), "utf8");
  const pluginReadme = readFileSync(join(repositoryRoot, "plugins/granttap/README.md"), "utf8");
  const cursorReadme = readFileSync(join(repositoryRoot, "cursor-plugin/README.md"), "utf8");

  assert.match(readme, /grok plugin marketplace add sergii-ziborov\/granttap-mcp/);
  assert.match(readme, /grok plugin install granttap --trust/);
  assert.match(readme, /reviewed \*\*GrantTap\*\* Marketplace listing/);
  assert.match(pluginReadme, /grok plugin marketplace add sergii-ziborov\/granttap-mcp/);
  assert.match(pluginReadme, /grok plugin install granttap --trust/);
  assert.match(cursorReadme, /plugin source is public under the GrantTap Commercial Source License/);
  assert.match(cursorReadme, /Marketplace listings require Cursor's\s+review/);
  assert.match(cursorReadme, /Git import does not automatically receive marketplace updates/);
});
