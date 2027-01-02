import { createPrivateKey, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";

/** Apple refuses a token over an hour old, and one renewed more than once in 20 minutes. */
const RENEW_AFTER_MS = 50 * 60_000;

export interface ProviderTokenConfig {
  teamId: string;
  keyId: string;
  /** The PEM text of the `.p8` push key. */
  privateKey: string;
  now: () => number;
}

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

function signToken(key: KeyObject, keyId: string, teamId: string, issuedAtMs: number): string {
  const header = encode({ alg: "ES256", kid: keyId });
  const claims = encode({ iss: teamId, iat: Math.floor(issuedAtMs / 1000) });
  const signed = `${header}.${claims}`;
  const signature = sign("sha256", Buffer.from(signed), { key, dsaEncoding: "ieee-p1363" });
  return `${signed}.${signature.toString("base64url")}`;
}

/** The key is parsed here so a bad one throws when the sender is built, not at the first push. */
export function providerTokenSource({ teamId, keyId, privateKey, now }: ProviderTokenConfig): () => string {
  const key = createPrivateKey(privateKey);
  let cached: { token: string; issuedAtMs: number } | undefined;
  return () => {
    const at = now();
    if (cached === undefined || at - cached.issuedAtMs > RENEW_AFTER_MS) {
      cached = { token: signToken(key, keyId, teamId, at), issuedAtMs: at };
    }
    return cached.token;
  };
}
