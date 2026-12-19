import { test } from "node:test";
import assert from "node:assert/strict";
import { Session, storageKey } from "../public/session.js";
const pass = "test session secret";
const response = { access_token: "private token", expires_in: "3600" };

function store() {
  const map = new Map();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key),
  };
}

test("session authentication rejects altered data and never overwrites it", async () => {
  const storage = store();
  const first = new Session(storage);
  await first.unlock(pass);
  const initial = JSON.parse(storage.getItem(storageKey));
  await first.saveDrive("client", response);
  const record = JSON.parse(storage.getItem(storageKey));
  assert.notEqual(record.iv, initial.iv);
  assert(!storage.getItem(storageKey).includes(response.access_token));
  record.data = (record.data[0] === "A" ? "B" : "A") + record.data.slice(1);
  const damaged = JSON.stringify(record);
  storage.setItem(storageKey, damaged);
  await assert.rejects(new Session(storage).unlock(pass), /damaged/);
  assert.equal(storage.getItem(storageKey), damaged);
});
test("reset in another tab prevents stale writes and preserves unrelated data", async () => {
  const storage = store();
  storage.setItem("other", "keep");
  const tab = new Session(storage);
  await tab.unlock(pass);
  await tab.saveDrive("client", response);
  new Session(storage).reset();
  await assert.rejects(tab.saveDrive("client", response), /another tab/);
  assert.equal(storage.getItem(storageKey), null);
  assert.equal(storage.getItem("other"), "keep");
});
test("a change of OAuth client discards the old grant", async () => {
  const storage = store();
  const session = new Session(storage);
  await session.unlock(pass);
  await session.saveDrive("client", response);
  assert.equal(await session.restoreDrive("different"), null);
  const next = new Session(storage);
  await next.unlock(pass);
  assert.equal(await next.restoreDrive("client"), null);
});
