/**
 * The short Node example of "Cómo verificar la firma": the same check the sender's
 * `signBody` makes (`ocicat-signature: t=<seconds>,v1=<hex HMAC-SHA256 of "t.body">`),
 * in constant time and with a 5-minute window. Code, so the same in every language.
 */
export const SIGNATURE_EXAMPLE = `import { createHmac, timingSafeEqual } from "node:crypto";

function verify(secret, req, rawBody) {
  const sig = new URLSearchParams(
    String(req.headers["ocicat-signature"]).replaceAll(",", "&"),
  );
  const t = sig.get("t") ?? "";
  const given = Buffer.from(sig.get("v1") ?? "", "hex");
  const expected = createHmac("sha256", secret)
    .update(\`\${t}.\${rawBody}\`)
    .digest();
  return (
    Math.abs(Date.now() / 1000 - Number(t)) < 300 &&
    given.length === expected.length &&
    timingSafeEqual(given, expected)
  );
}`;
