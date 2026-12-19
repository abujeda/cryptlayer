import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, pbkdf2Sync } from "node:crypto";
import { derive, header, seal, unseal } from "../public/codec.js";
import { Workflow, sizeLimit } from "../public/workflow.js";
import { Drive, folderType } from "../public/drive.js";

const text = (s) => new TextEncoder().encode(s);
const password = "test 🐳";
const secret = await derive(password);
const original = text("spreadsheet");
test("independent v1 vector and non-exportable key", async () => {
  const data = Buffer.from(
    "474352590101000102030405060708090a0b0c0d0e0f101112131415161718191a1b",
    "hex",
  );
  const k = pbkdf2Sync(password, data.subarray(6, 22), 600000, 32, "sha256");
  const cipher = createCipheriv("aes-256-gcm", k, data.subarray(22));
  cipher.setAAD(data);
  const vector = Buffer.concat([
    data,
    cipher.update(original),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  assert.deepEqual(
    await unseal(vector, await derive(password, header(vector))),
    original,
  );
  console.log("v1", vector.toString("hex"));
  assert.equal(secret.key.extractable, false);
});
test("round trip, fresh IV, wrong key, truncation and tampering", async () => {
  for (const data of [
    original,
    new Uint8Array(),
    new Uint8Array([0, 255, 1]),
  ]) {
    const encoded = await seal(data, secret);
    assert.deepEqual(await unseal(encoded, secret), data);
    assert.notDeepEqual(await seal(data, secret), encoded);
    for (const i of [0, 5, 7, 23, 34, encoded.length - 1]) {
      const bad = encoded.slice();
      bad[i] ^= 1;
      await assert.rejects(unseal(bad, secret));
    }
    await assert.rejects(unseal(encoded.slice(0, -1), secret));
  }
  await assert.rejects(
    unseal(await seal(original, secret), await derive("wrong", secret.salt)),
  );
});

class Memory {
  files = new Map();
  n = 0;
  async write(metadata, bytes, key) {
    const before = this.files.get(key);
    const file = {
      id: key || String(++this.n),
      mimeType: "application/octet-stream",
      ownedByMe: true,
      shared: false,
      capabilities: { canDownload: true, canDelete: true },
      ...before?.file,
      ...metadata,
      appProperties: {
        ...before?.file.appProperties,
        ...metadata.appProperties,
      },
      size: String(bytes.length),
      version: String(Number(before?.file.version || 0) + 1),
    };
    this.files.set(file.id, { file, bytes: bytes.slice() });
    return file;
  }
  async folder() {
    return this.write(
      { mimeType: folderType, appProperties: { gcKind: "folder" } },
      text(""),
    );
  }
  async meta(key) {
    return this.files.get(key).file;
  }
  async list() {
    return [...this.files.values()].map((v) => v.file);
  }
  async read(f) {
    return this.files.get(f.id).bytes.slice();
  }
  async remove(key) {
    this.files.delete(key);
  }
}
async function fixture() {
  const d = new Memory(),
    w = new Workflow(d);
  const src = await d.write({ name: "file.xlsx" }, original);
  const { saved } = await w.encrypt(src, secret);
  const open = () => w.unlock(saved, { secret, bytes: original.slice() });
  return { d, w, src, saved, open };
}
test("size policy and native files", async () => {
  const { w, src } = await fixture();
  for (const limit of [50, 1]) {
    w.limit = sizeLimit(limit);
    for (const encrypted of [true, false]) {
      const size = limit * 1000000 + (encrypted ? 50 : 0);
      for (const n of [size - 1, size])
        w.validate({ ...src, size: n }, encrypted);
      assert.throws(() => w.validate({ ...src, size: size + 1 }, encrypted));
    }
  }
  assert.throws(() =>
    w.validate({ ...src, mimeType: "application/vnd.google-apps.document" }),
  );
  assert.throws(() => sizeLimit(-1));
});
test("explicit deletion, edit, recovery and verified lock", async () => {
  const { d, w, src, saved, open } = await fixture();
  assert(d.files.has(src.id));
  await w.cleanup({ source: src, saved });
  assert(!d.files.has(src.id));
  const { work } = await open();
  await d.write({}, text("changes"), work.id);
  await assert.rejects(w.authenticate(saved, "wrong"));
  const session = await w.unlock(
    saved,
    await w.authenticate(saved, password),
    work.id,
  );
  assert.equal((await w.outstanding()).length, 1);
  const result = await w.lock(session);
  assert.deepEqual(
    (await w.authenticate(result.saved, password)).bytes,
    text("changes"),
  );
  assert(d.files.has(work.id));
  const resumed = await w.unlock(
    result.saved,
    await w.authenticate(result.saved, password),
    work.id,
  );
  assert.equal(resumed.work.id, work.id);
  await w.cleanup(result);
  assert(!d.files.has(work.id));
});
test("conflicts, failed transfers, verification errors and cleanup preserve plaintext", async () => {
  for (const issue of [
    "conflict",
    "oversize",
    "shared",
    "upload",
    "corruption",
    "late edit",
    "denied",
    "duplicate",
  ]) {
    const { d, w, saved, open } = await fixture();
    const session = await open();
    const key = session.work.id;
    if (issue === "conflict") await d.write({}, original, saved.id);
    if (issue === "oversize") w.limit = 1;
    if (issue === "shared")
      (await d.meta(session.work.parents[0])).shared = true;
    if (issue === "upload")
      d.write = async () => {
        throw Error("offline");
      };
    if (issue === "corruption")
      d.write = (m, b, k) => {
        b[34] ^= 1;
        return Memory.prototype.write.call(d, m, b, k);
      };
    if (issue === "duplicate")
      await d.write({ appProperties: session.work.appProperties }, original);
    if (issue === "late edit" || issue === "denied") {
      const result = await w.lock(session);
      if (issue === "late edit") await d.write({}, text("more"), key);
      else
        d.remove = async () => {
          throw Error("denied");
        };
      await assert.rejects(w.cleanup(result));
    } else await assert.rejects(w.lock(session), issue);
    assert(d.files.has(key));
  }
});
test("expired authorization clears token and fails closed", async (t) => {
  const drive = new Drive();
  drive.token = "expired";
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 401 }),
  );
  await assert.rejects(drive.meta("abc"), /Reconnect/);
  assert.equal(drive.token, null);
});

test("Lock tolerates Drive metadata churn but blocks changed bytes or permissions", async () => {
  for (const change of [
    "metadata",
    "bytes",
    "sharing",
    "relinked",
    "unknown",
  ]) {
    const { d, w, saved, open } = await fixture();
    saved.sha256Checksum = "a".repeat(64);
    const session = await open();
    const snapshot = d.files.get(saved.id);
    const updated = { ...saved, version: "22" };
    if (change === "bytes") updated.sha256Checksum = "b".repeat(64);
    if (change === "unknown") delete updated.sha256Checksum;
    if (change === "sharing") updated.shared = true;
    if (change === "relinked") updated.appProperties = { gcSaved: "other" };
    snapshot.file = updated;
    if (change === "metadata") {
      const result = await w.lock(session);
      await w.cleanup(result);
      assert(!d.files.has(session.work.id));
    } else {
      await assert.rejects(w.lock(session), /encrypted file/i);
      assert(d.files.has(session.work.id));
      assert.equal(await d.meta(saved.id), updated);
    }
  }
});

test("pre-upgrade recovery requires matching plaintext when the base version changed", async () => {
  const { d, w, saved, open } = await fixture();
  const { work } = await open();
  const current = { ...saved, version: "42" };
  d.files.get(saved.id).file = current;
  const recovered = await w.unlock(
    current,
    await w.authenticate(current, password),
    work.id,
  );
  assert.equal(recovered.work.id, work.id);
  await d.write({}, text("later edit"), work.id);
  await assert.rejects(
    w.unlock(current, await w.authenticate(current, password), work.id),
    /differs/,
  );
  assert(d.files.has(work.id));
});
