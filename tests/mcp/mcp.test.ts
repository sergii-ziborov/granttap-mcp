import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("published CLI starts the MCP server and exposes all GrantTap tools", async (t) => {
  const configDir = await mkdtemp(join(tmpdir(), "granttap-mcp-"));
  let parkedPath = "";
  let parkedBody = "";
  let pairingWrites = 0;
  const relayServer = createServer((request, response) => {
    if (request.method !== "PUT" || !request.url?.startsWith("/pair/")) {
      response.statusCode = 404;
      response.end();
      return;
    }
    parkedPath = request.url;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      pairingWrites += 1;
      parkedBody = Buffer.concat(chunks).toString("utf8");
      response.statusCode = 201;
      response.end();
    });
  });
  await new Promise<void>((resolve) => relayServer.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => {
    relayServer.close((error) => error ? reject(error) : resolve());
  }));
  const address = relayServer.address();
  assert(address && typeof address === "object");
  const relayUrl = `ws://127.0.0.1:${address.port}`;
  const cursorDir = join(configDir, "cursor");
  const claudeDir = join(configDir, "claude");
  const codexDir = join(configDir, "codex");
  const agentsDir = join(configDir, "LaunchAgents");

  const inheritedEnv = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] != null),
  );
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["bin/granttap-mcp.mjs"],
    cwd: process.cwd(),
    env: {
      ...inheritedEnv,
      GRANTTAP_CONFIG_DIR: configDir,
      GRANTTAP_TEST_RELAY_URL: relayUrl,
      GRANTTAP_CURSOR_DIR: cursorDir,
      GRANTTAP_CLAUDE_DIR: claudeDir,
      GRANTTAP_CODEX_DIR: codexDir,
      GRANTTAP_LAUNCH_AGENTS_DIR: agentsDir,
      GRANTTAP_PINNED_MONITOR_BIN: join(configDir, "missing-nodvox-monitor"),
      GRANTTAP_PINNED_MONITOR_ROOT: join(configDir, "missing-nodvox-root"),
      GRANTTAP_SKIP_LAUNCHCTL: "1",
      GRANTTAP_NODE: process.execPath,
    },
    stderr: "pipe",
  });
  const client = new Client({ name: "granttap-test", version: "1.0.0" });
  await client.connect(transport);
  t.after(() => client.close());

  const tools = await client.listTools();
  assert.deepEqual(tools.tools.map((tool) => tool.name).sort(), [
    "ask", "ask_yes_no", "computer_load", "connect", "connect_with_passkey", "connection_status", "notify",
    "offload_task", "reconnect", "remove_phones", "request_sign_in", "set_runtime_auto_update", "sign_in",
  ]);
  for (const tool of tools.tools) {
    assert.equal(tool.annotations?.readOnlyHint, ["computer_load", "connection_status"].includes(tool.name));
    // A sign-in page is on the internet; everything else stays between this computer and the phone.
    assert.equal(tool.annotations?.openWorldHint, tool.name === "request_sign_in");
    // False promises an additive change only: replacing a setting, an account or a Task's computer is not one.
    assert.equal(tool.annotations?.destructiveHint, ["connect_with_passkey", "offload_task", "reconnect",
      "remove_phones", "set_runtime_auto_update", "sign_in"].includes(tool.name), tool.name);
    assert.equal(tool.annotations?.idempotentHint,
      ["computer_load", "connection_status", "set_runtime_auto_update"].includes(tool.name));
  }
  const connectTool = tools.tools.find((tool) => tool.name === "connect");
  assert.deepEqual(Object.keys(connectTool?.inputSchema.properties ?? {}), []);
  const connectMeta = connectTool?._meta as { ui?: { resourceUri?: string } } | undefined;
  assert.equal(connectMeta?.ui?.resourceUri, "ui://granttap/connection/v8.html");
  const reconnectTool = tools.tools.find((tool) => tool.name === "reconnect");
  assert.deepEqual(Object.keys(reconnectTool?.inputSchema.properties ?? {}), ["confirmed", "mode"]);
  const removePhones = tools.tools.find((tool) => tool.name === "remove_phones");
  assert.deepEqual(Object.keys(removePhones?.inputSchema.properties ?? {}).sort(), ["notSeenForDays", "phoneIds"]);
  assert.match(removePhones?.description ?? "", /answers yes on a phone/);
  const notifyTool = tools.tools.find((tool) => tool.name === "notify");
  assert.equal(
    (notifyTool?.inputSchema.properties?.message as { maxLength?: number })?.maxLength,
    2_000,
  );
  assert.ok(notifyTool?.inputSchema.properties?.meshEvent);
  const resources = await client.listResources();
  assert.deepEqual(resources.resources.map((resource) => resource.uri), [
    "granttap://mesh/current",
    "granttap://mesh/map",
    "ui://granttap/connection/v8.html",
  ]);
  const widget = await client.readResource({ uri: "ui://granttap/connection/v8.html" });
  const widgetResource = widget.contents[0] as {
    mimeType?: string;
    text?: string;
    _meta?: { ui?: { prefersBorder?: boolean } };
  };
  assert.equal(widgetResource.mimeType, "text/html;profile=mcp-app");
  assert.equal(widgetResource._meta?.ui?.prefersBorder, true);
  assert.match(widgetResource.text ?? "", /Add a phone/);
  assert.match(widgetResource.text ?? "", /GrantTap pairing QR/);
  const templates = await client.listResourceTemplates();
  assert.deepEqual(templates.resourceTemplates.map((template) => template.uriTemplate), [
    "granttap://mesh/{capability}",
    "granttap://mesh/{capability}/map",
    "granttap://mesh/{capability}/skills/{skill}",
  ]);
  // The unscoped URI must never carry Project state: it is readable by any
  // session on this computer, including one running an injected prompt.
  // (This test may itself run inside a Claude Code chat; that chat's id
  // must not leak into the server under test.)
  delete process.env.CLAUDE_CODE_SESSION_ID;
  const mesh = await client.readResource({ uri: "granttap://mesh/current" });
  const meshState = JSON.parse((mesh.contents[0] as { text?: string }).text ?? "{}");
  assert.equal(meshState.scoped, false);
  assert.equal(meshState.identity, "unbound");
  assert.equal("projects" in meshState, false);
  assert.equal("tasks" in meshState, false);
  const forged = await client.readResource({ uri: "granttap://mesh/not-a-capability" });
  const forgedState = JSON.parse((forged.contents[0] as { text?: string }).text ?? "{}");
  assert.equal(forgedState.scoped, false);
  assert.equal("project" in forgedState, false);

  const emptyNotify = await client.callTool({ name: "notify", arguments: {} });
  assert.equal(emptyNotify.isError, true);

  const result = await client.callTool({ name: "notify", arguments: { message: "hello" } });
  const content = result.content as Array<{ type: string; text?: string }>;
  const text = content.find((item) => item.type === "text");
  assert.equal(text?.type, "text");
  if (text?.text) assert.match(text.text, /not connected on this computer yet\. Call connect/);

  const initialStatus = await client.callTool({ name: "connection_status", arguments: {} });
  assert.equal((initialStatus.structuredContent as { status: string }).status, "disconnected");
  assert.equal(pairingWrites, 0);
  assert.equal(existsSync(join(configDir, "machine.json")), false);

  const pairingResult = await client.callTool({ name: "connect", arguments: {} });
  assert.notEqual(pairingResult.isError, true);
  const pairingContent = pairingResult.content as Array<{
    type: string;
    text?: string;
    data?: string;
    mimeType?: string;
    annotations?: { audience?: string[] };
  }>;
  const pairingText = pairingContent.find((item) => item.type === "text")?.text ?? "";
  assert.doesNotMatch(pairingText, /manual secure token:/i);
  assert.match(pairingText, /GrantTap card/i);
  assert.equal(pairingContent.some((item) => item.type === "image"), false);
  assert.match(parkedPath, /^\/pair\/[a-f0-9]{32}$/);
  assert.doesNotThrow(() => JSON.parse(parkedBody));
  assert.deepEqual(Object.fromEntries(Object.entries(pairingResult.structuredContent as object).filter(([key]) => ["status", "relay", "expiresInMinutes"].includes(key))), {
    status: "pairing",
    relay: `127.0.0.1:${address.port}`,
    expiresInMinutes: 15,
  });
  const pairingMeta = pairingResult._meta as {
    granttap?: { qrDataUrl?: string; pairingUri?: string };
  };
  assert.match(pairingMeta.granttap?.qrDataUrl ?? "", /^data:image\/png;base64,/);
  assert.match(pairingMeta.granttap?.pairingUri ?? "", /^granttap:\/\/pair-v2\?/);

  const phoneConfig = await readFile(join(configDir, "phone.pairing.json"), "utf8");
  const machineConfig = await readFile(join(configDir, "machine.json"), "utf8");
  const phoneSecret = JSON.parse(phoneConfig).mySecretKey as string;
  assert.ok(phoneSecret);
  assert.equal(pairingText.includes(phoneSecret), false);
  assert.equal((pairingMeta.granttap?.qrDataUrl ?? "").includes(phoneSecret), false);
  const mailboxId = parkedPath.split("/").at(-1)!;
  // Pair-v2 intentionally carries the public one-time mailbox id in its URI;
  // the independent transfer key, never the mailbox id, protects the payload.
  assert.equal(pairingText.includes(mailboxId), false);
  assert.equal(parkedBody.includes(mailboxId), false);

  const reusedResult = await client.callTool({ name: "connect", arguments: {} });
  const reusedContent = reusedResult.content as Array<{ type: string; text?: string }>;
  const reusedText = reusedContent.find((item) => item.type === "text")?.text ?? "";
  assert.match(reusedText, /GrantTap card/i);
  assert.doesNotMatch(reusedText, /granttap:\/\/pair-v2/i);
  assert.equal(reusedContent.some((item) => item.type === "image"), false);
  assert.equal(pairingWrites, 1);
  const pendingStatus = await client.callTool({ name: "connection_status", arguments: {} });
  assert.equal((pendingStatus.structuredContent as { status: string }).status, "pairing");
  assert.equal((pendingStatus._meta as typeof pairingMeta).granttap?.pairingUri, pairingMeta.granttap?.pairingUri);
  assert.equal(await readFile(join(configDir, "machine.json"), "utf8"), machineConfig);
  assert.equal(await readFile(join(configDir, "phone.pairing.json"), "utf8"), phoneConfig);

  const refusedReconnect = await client.callTool({ name: "reconnect", arguments: { confirmed: false } });
  assert.equal(refusedReconnect.isError, true);
  assert.equal(pairingWrites, 1);
  const reconnected = await client.callTool({ name: "reconnect", arguments: { confirmed: true } });
  assert.notEqual(reconnected.isError, true);
  assert.equal(pairingWrites, 2);
  assert.equal((reconnected.structuredContent as { status?: string }).status, "pairing");

  const cursorHooks = JSON.parse(await readFile(join(cursorDir, "hooks.json"), "utf8")) as {
    hooks: Record<string, Array<{ command: string; failClosed?: boolean }>>;
  };
  assert.match(cursorHooks.hooks.beforeShellExecution?.[0]?.command ?? "", /internal hook cursor$/);
  assert.match(cursorHooks.hooks.afterShellExecution?.[0]?.command ?? "", /internal hook cursor-after$/);
  assert.match(cursorHooks.hooks.beforeMCPExecution?.[0]?.command ?? "", /internal hook cursor-mcp$/);
  assert.equal(cursorHooks.hooks.beforeMCPExecution?.[0]?.failClosed, false);
  assert.match(await readFile(join(claudeDir, "settings.json"), "utf8"), /Skill\|mcp__\.\*\|skill__\.\*/);
  assert.match(await readFile(join(codexDir, "config.toml"), "utf8"), /hook codex-policy/);
  assert.equal(existsSync(join(configDir, "mcp-oauth.json")), false);
  assert.equal(existsSync(join(cursorDir, "mcp.json")), false);
});
