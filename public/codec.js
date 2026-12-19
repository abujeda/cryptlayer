const prefix = new Uint8Array([71, 67, 82, 89, 1, 1]);
export const overhead = 50;
const random = (n) => crypto.getRandomValues(new Uint8Array(n));

export async function derive(password, salt = random(16)) {
  if (!password) throw Error("Enter a passphrase.");
  const bytes = new TextEncoder().encode(password);
  const base = await crypto.subtle.importKey("raw", bytes, "PBKDF2", false, [
    "deriveKey",
  ]);
  bytes.fill(0);
  const key = await crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt,
      iterations: 600000,
      hash: "SHA-256",
    },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  return { key, salt };
}

export function header(data) {
  if (data.length < overhead || !prefix.every((v, i) => data[i] === v))
    throw Error("Invalid or unsupported CryptLayer file.");
  return data.slice(6, 22);
}

function params(data) {
  return {
    name: "AES-GCM",
    iv: data.subarray(22, 34),
    additionalData: data.subarray(0, 34),
    tagLength: 128,
  };
}

export async function seal(bytes, secret) {
  const out = new Uint8Array(bytes.length + overhead);
  out.set(prefix);
  out.set(secret.salt, 6);
  out.set(random(12), 22);
  out.set(
    new Uint8Array(await crypto.subtle.encrypt(params(out), secret.key, bytes)),
    34,
  );
  return out;
}

export async function unseal(data, secret) {
  header(data);
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt(params(data), secret.key, data.subarray(34)),
    );
  } catch {
    throw Error("Incorrect passphrase or damaged encrypted file.");
  }
}

export async function digest(data) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
}
