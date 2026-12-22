import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, X509Certificate } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSelfSignedCertificate, certificateSha256, loadEndpointIdentity } from "../certificate";

const DAY = 86_400_000;

test("a generated certificate is a valid self-signed P-256 server certificate", () => {
  const now = Date.UTC(2026, 11, 21);
  const { cert, key } = createSelfSignedCertificate(now);
  const x509 = new X509Certificate(cert);
  assert.equal(x509.verify(x509.publicKey), true);
  assert.equal(x509.checkPrivateKey(createPrivateKey(key)), true);
  assert.equal(x509.publicKey.asymmetricKeyDetails?.namedCurve, "prime256v1");
  assert.match(x509.subject, /GrantTap/);
  assert.equal(x509.subject, x509.issuer);
  assert.equal(x509.ca, false);
  assert.match(x509.subjectAltName ?? "", /DNS:granttap\.local/);
  assert.ok(new Date(x509.validFrom).getTime() <= now);
  assert.ok(new Date(x509.validTo).getTime() >= now + 800 * DAY);
  assert.equal(certificateSha256(cert), createHash("sha256").update(x509.raw).digest("hex"));
  assert.match(certificateSha256(cert), /^[0-9a-f]{64}$/);
  assert.equal(certificateSha256(cert), x509.fingerprint256.replaceAll(":", "").toLowerCase());
  assert.notEqual(createSelfSignedCertificate(now).cert, cert);
});

test("a certificate after 2049 uses GeneralizedTime and stays parseable", () => {
  const x509 = new X509Certificate(createSelfSignedCertificate(Date.UTC(2049, 6, 1)).cert);
  assert.equal(new Date(x509.validTo).getUTCFullYear(), 2051);
});

test("the endpoint identity is created once, kept private and keeps its fingerprint", () => {
  const directory = join(mkdtempSync(join(tmpdir(), "granttap-endpoint-identity-")), "device-network");
  const now = Date.UTC(2026, 11, 21);
  const first = loadEndpointIdentity(directory, now);
  assert.match(first.tlsSha256, /^[0-9a-f]{64}$/);
  const keyPath = join(directory, "endpoint-tls-key.pem");
  const certPath = join(directory, "endpoint-tls-cert.pem");
  assert.ok(existsSync(keyPath) && existsSync(certPath));
  if (process.platform !== "win32") {
    assert.equal(statSync(keyPath).mode & 0o777, 0o600);
    assert.equal(statSync(directory).mode & 0o777, 0o700);
  }
  assert.equal(readFileSync(keyPath, "utf8"), first.key);
  if (process.platform !== "win32") chmodSync(keyPath, 0o644);
  const again = loadEndpointIdentity(directory, now + 30 * DAY);
  assert.equal(again.tlsSha256, first.tlsSha256);
  if (process.platform !== "win32") assert.equal(statSync(keyPath).mode & 0o777, 0o600, "a widened key is narrowed again");
  assert.equal(again.cert, first.cert);
  // Close to expiry, a fresh certificate replaces it and the fingerprint changes.
  const renewed = loadEndpointIdentity(directory, now + 820 * DAY);
  assert.notEqual(renewed.tlsSha256, first.tlsSha256);
  // A damaged pair is replaced rather than served.
  writeFileSync(certPath, "damaged");
  assert.match(loadEndpointIdentity(directory, now).tlsSha256, /^[0-9a-f]{64}$/);
  writeFileSync(keyPath, createSelfSignedCertificate(now).key);
  const mismatched = loadEndpointIdentity(directory, now);
  assert.equal(new X509Certificate(mismatched.cert).checkPrivateKey(createPrivateKey(mismatched.key)), true);
});

test("OpenSSL, when present, reads the same certificate and fingerprint", (context) => {
  let available = true;
  try { execFileSync("openssl", ["version"], { stdio: "ignore" }); } catch { available = false; }
  if (!available) { context.skip("openssl is not installed"); return; }
  const directory = mkdtempSync(join(tmpdir(), "granttap-endpoint-openssl-"));
  const { cert, tlsSha256 } = loadEndpointIdentity(directory);
  const output = execFileSync("openssl", ["x509", "-noout", "-fingerprint", "-sha256", "-in",
    join(directory, "endpoint-tls-cert.pem")], { encoding: "utf8" });
  assert.equal(output.split("=")[1]!.trim().replaceAll(":", "").toLowerCase(), tlsSha256);
  assert.ok(cert.startsWith("-----BEGIN CERTIFICATE-----"));
});
