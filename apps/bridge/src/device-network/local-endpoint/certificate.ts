import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "../../config/runtime/paths";
import { writePrivateFile } from "../../config/access/write-private";

/**
 * This computer's TLS identity for its own endpoint: a self-signed ECDSA P-256 certificate built here with
 * Node's crypto (no OpenSSL process, so it works the same on macOS, Linux and Windows). Phones never trust it
 * through a certificate authority; they accept only the certificate whose SHA-256 the sealed record names.
 */
export type EndpointIdentity = { key: string; cert: string; tlsSha256: string };

const DAY = 86_400_000;
const VALID_DAYS = 825;
const RENEW_BEFORE_DAYS = 30;
export const ENDPOINT_HOSTNAME = "granttap.local";

// Minimal DER (X.690) encoding, enough for one X.509 v3 certificate.
function length(size: number): Buffer {
  if (size < 0x80) return Buffer.from([size]);
  const bytes: number[] = [];
  for (let rest = size; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};
const sequence = (...parts: Buffer[]) => tlv(0x30, ...parts);
function oid(text: string): Buffer {
  const [first, second, ...rest] = text.split(".").map(Number) as [number, number, ...number[]];
  const bytes = [first * 40 + second];
  for (const value of rest) {
    const chunk = [value & 0x7f];
    for (let next = value >> 7; next > 0; next >>= 7) chunk.unshift(0x80 | (next & 0x7f));
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}
function time(at: number): Buffer {
  const iso = new Date(at).toISOString().replace(/[-:T]/g, "").slice(0, 14);
  // RFC 5280: UTCTime through 2049, GeneralizedTime from 2050.
  return new Date(at).getUTCFullYear() < 2050
    ? tlv(0x17, Buffer.from(`${iso.slice(2)}Z`, "ascii")) : tlv(0x18, Buffer.from(`${iso}Z`, "ascii"));
}
const extension = (id: string, critical: boolean, value: Buffer) =>
  sequence(oid(id), ...(critical ? [tlv(0x01, Buffer.from([0xff]))] : []), tlv(0x04, value));

/** A fresh key pair and self-signed certificate, PEM encoded. */
export function createSelfSignedCertificate(now = Date.now()): { key: string; cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x40; // positive and minimally encoded
  const ecdsaWithSha256 = sequence(oid("1.2.840.10045.4.3.2"));
  const name = sequence(tlv(0x31, sequence(oid("2.5.4.3"), tlv(0x0c, Buffer.from("GrantTap computer endpoint")))));
  const extensions = tlv(0xa3, sequence(
    extension("2.5.29.19", true, sequence()), // basicConstraints: not a CA
    extension("2.5.29.15", true, tlv(0x03, Buffer.from([0x07, 0x80]))), // keyUsage: digitalSignature
    extension("2.5.29.37", false, sequence(oid("1.3.6.1.5.5.7.3.1"))), // extKeyUsage: serverAuth
    extension("2.5.29.17", false, sequence(tlv(0x82, Buffer.from(ENDPOINT_HOSTNAME, "ascii")))),
  ));
  const tbs = sequence(
    tlv(0xa0, tlv(0x02, Buffer.from([0x02]))), tlv(0x02, serial), ecdsaWithSha256, name,
    sequence(time(now - 3_600_000), time(now + VALID_DAYS * DAY)), name,
    publicKey.export({ type: "spki", format: "der" }), extensions,
  );
  const signature = sign("sha256", tbs, privateKey); // DER-encoded ECDSA signature, as X.509 expects
  const der = sequence(tbs, ecdsaWithSha256, tlv(0x03, Buffer.from([0]), signature));
  const body = der.toString("base64").match(/.{1,64}/g)!.join("\n");
  return { key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    cert: `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n` };
}

/** Lowercase hex SHA-256 over the certificate's DER bytes: what `tlsSha256` carries and phones compare. */
export function certificateSha256(certPem: string): string {
  return createHash("sha256").update(new X509Certificate(certPem).raw).digest("hex");
}

function usable(key: string, cert: string, now: number): boolean {
  try {
    const x509 = new X509Certificate(cert);
    return x509.checkPrivateKey(createPrivateKey(key))
      && new Date(x509.validTo).getTime() - now > RENEW_BEFORE_DAYS * DAY
      && new Date(x509.validFrom).getTime() <= now;
  } catch { return false; }
}

export const endpointDirectory = () => join(configDir(), "device-network");

/** Created once and kept private (0600 files in a 0700 folder); replaced only when damaged or close to expiry. */
export function loadEndpointIdentity(directory = endpointDirectory(), now = Date.now()): EndpointIdentity {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(directory, 0o700);
  const keyPath = join(directory, "endpoint-tls-key.pem");
  const certPath = join(directory, "endpoint-tls-cert.pem");
  if (existsSync(keyPath) && existsSync(certPath)) {
    const key = readFileSync(keyPath, "utf8"), cert = readFileSync(certPath, "utf8");
    if (usable(key, cert, now)) {
      // A copied or restored key may have arrived readable by others; it never stays that way.
      if (process.platform !== "win32") { chmodSync(keyPath, 0o600); chmodSync(certPath, 0o600); }
      return { key, cert, tlsSha256: certificateSha256(cert) };
    }
  }
  const fresh = createSelfSignedCertificate(now);
  writePrivateFile(keyPath, fresh.key);
  writePrivateFile(certPath, fresh.cert);
  return { ...fresh, tlsSha256: certificateSha256(fresh.cert) };
}
