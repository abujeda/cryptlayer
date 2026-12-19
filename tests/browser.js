import { createHash } from "node:crypto";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { createServer } from "node:http";

const server = createServer(async (req, res) => {
  const path =
    new URL(req.url, "http://localhost").pathname.slice(1) || "index.html";
  if (!/^[a-z]+\.(js|css|html|json|svg)$/.test(path))
    return res.writeHead(404).end();
  const mime = {
    svg: "image/svg+xml",
    js: "text/javascript",
    html: "text/html",
    css: "text/css",
    json: "application/json",
  };
  res.setHeader("content-type", mime[path.split(".")[1]]);
  res.end(await readFile("public/" + path));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err));
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const pass = async (confirm = false) => {
    await page.fill("#pass", "browser test");
    if (confirm) await page.fill("#confirm", "browser test");
    await page.click("#submit");
  };
  await page.route("**/config.json", (r) =>
    r.fulfill({ json: { maxFileSizeMB: 50 } }),
  );
  const sessionPass = "local session example";
  async function unlockSession(create = false, password = sessionPass) {
    await page.fill("#sessionPass", password);
    if (create) await page.fill("#sessionConfirm", password);
    await page.click("#sessionSubmit");
    await page.waitForSelector("#sessionForm", { state: "hidden" });
  }
  await page.goto(origin);
  assert.equal(await page.title(), "CryptLayer");
  assert.equal((await page.locator(".brand").innerText()).trim(), "CryptLayer");
  await page.waitForSelector("#sessionPass");
  assert(!(await page.isVisible("#controls button")));
  assert(!(await page.isVisible("#connect")));
  await page.fill("#sessionPass", sessionPass);
  await page.fill("#sessionConfirm", "different");
  await page.click("#sessionSubmit");
  await page.waitForSelector("#alert:visible");
  assert.equal(await page.evaluate(() => localStorage.length), 0);
  await unlockSession(true);
  await click("Lock session");
  await page.fill("#sessionPass", "wrong");
  await page.click("#sessionSubmit");
  await page.waitForSelector("#alert:visible");
  assert(!(await page.isVisible("#controls button")));
  await unlockSession();
  await page.waitForSelector("#controls button");
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  const data = Buffer.from([1, 0, 254, 12]);
  async function local(name, buffer, encrypt) {
    await page.setInputFiles("#local", {
      name,
      mimeType: "application/octet-stream",
      buffer,
    });
    const file = page.waitForEvent("download");
    await pass(encrypt);
    const result = await file;
    await click("Done");
    return readFile(await result.path());
  }
  const encrypted = await local("sample", data, true);
  assert.deepEqual(await local("sample.enc", encrypted, false), data);
  console.log("Mobile local file round trip passed");
  const cdp = await page.context().newCDPSession(page);
  let peak = 0;
  const timer = setInterval(async () => {
    const { backingStorageSize } = await cdp
      .send("Runtime.getHeapUsage")
      .catch(() => ({}));
    peak = Math.max(peak, backingStorageSize || 0);
  }, 20);
  timer.unref();
  const metrics = await page.evaluate(async () => {
    const codec = await import("./codec.js");
    const key = await codec.derive("large test");
    const data = new Uint8Array(50000000);
    data[49999999] = 123;
    const enc = await codec.seal(data, key);
    const dec = await codec.unseal(enc, key);
    await new Promise((resolve) => setTimeout(resolve, 150));
    return {
      match: (await codec.digest(data)) === (await codec.digest(dec)),
      bytes: enc.length,
    };
  });
  clearInterval(timer);
  console.log("Sampled Chromium backing storage (bytes)", peak);
  assert(metrics.match && metrics.bytes === 50000050);
  console.log("50 MB Web Crypto round trip passed");
  await page.route("**/config.json", (r) =>
    r.fulfill({
      json: {
        clientId: "test",
        projectNumber: "123",
        pickerApiKey: "test",
        maxFileSizeMB: 1,
      },
    }),
  );
  await page.route("https://accounts.google.com/**", (r) =>
    r.fulfill({
      contentType: "text/javascript",
      body: 'window.google={accounts:{oauth2:{initTokenClient:({callback,prompt})=>({requestAccessToken:()=>{if(prompt!=="")throw Error("unexpected prompt");callback({access_token:"mock-token-private",expires_in:3600})}})}}}',
    }),
  );
  const files = new Map();
  function put(id, meta, bytes) {
    const old = files.get(id)?.meta;
    files.set(id, {
      meta: {
        id,
        ownedByMe: true,
        shared: false,
        mimeType: "text/plain",
        capabilities: { canDelete: true, canDownload: true },
        ...old,
        ...meta,
        appProperties: { ...old?.appProperties, ...meta.appProperties },
        sha256Checksum: createHash("sha256").update(bytes).digest("hex"),
        size: String(bytes.length),
        version: String(Number(old?.version || 0) + 1),
      },
      bytes,
    });
    return files.get(id).meta;
  }
  put("original", { name: "sample.txt", parents: ["root"] }, data);
  let upload,
    seq = 0;
  let driveRequests = 0;
  await page.route("https://www.googleapis.com/**", async (route) => {
    driveRequests++;
    const req = route.request();
    const url = new URL(req.url());
    const key = url.pathname.split("/").pop();
    const reply = (json) => route.fulfill({ json });
    if (req.method() === "PUT")
      return reply(put(upload.id, upload, req.postDataBuffer()));
    if (url.pathname.startsWith("/upload/")) {
      upload = req.postDataJSON();
      if (req.method() === "PATCH") upload.id = key;
      return route.fulfill({
        headers: {
          "access-control-expose-headers": "Location",
          location: "https://www.googleapis.com/session",
        },
      });
    }
    if (req.method() === "POST")
      return reply(put("folder", req.postDataJSON(), Buffer.alloc(0)));
    if (key === "generateIds") return reply({ ids: ["new" + ++seq] });
    if (key === "files")
      return reply({
        files: [...files.values()]
          .map((v) => v.meta)
          .filter((f) => f.appProperties.gcKind),
      });
    if (req.method() === "DELETE") {
      files.delete(key);
      return route.fulfill({ status: 204 });
    }
    if (url.searchParams.has("alt"))
      return route.fulfill({ body: files.get(key).bytes });
    return reply(files.get(key).meta);
  });
  async function launch(id) {
    await page.goto(
      origin +
        "/?state=" +
        encodeURIComponent(JSON.stringify({ action: "open", ids: [id] })),
    );
    await unlockSession();
    if (id === "original") await click("Connect Drive");
  }
  await launch("original");
  await pass(true);
  await click("Permanently delete original");
  await page.waitForSelector("text=The verified encrypted copy");
  assert(!files.has("original"));
  await launch("new1");
  await pass();
  await page.waitForSelector("text=Download copy");
  assert.equal(files.get("folder").meta.name, "CryptLayer • Unlocked");
  // Drive can increment the encrypted file version without changing the bytes.
  files.get("new1").meta.version = "2";
  await click("Lock");
  await page.waitForSelector('h1:text("Locked")');
  assert(!files.has("new2"));
  await launch("new1");
  await pass();
  await page.waitForSelector("text=Download copy");
  put("new3", {}, Buffer.from("edited"));
  const requestsBeforeReload = driveRequests;
  await page.reload();
  await page.waitForSelector("#sessionPass");
  assert.equal(driveRequests, requestsBeforeReload);
  const stored = await page.evaluate(() => JSON.stringify(localStorage));
  for (const value of [
    "mock-token-private",
    sessionPass,
    "browser test",
    "expiresAt",
    "access_token",
  ])
    assert(!stored.includes(value));
  await unlockSession();
  await click("Lock");
  await pass();
  await page.waitForSelector('h1:text("Locked")');
  assert(!files.has("new3"));
  await launch("new1");
  await pass();
  await page.waitForSelector("text=Download copy");
  assert.equal(files.get("new4").bytes.toString(), "edited");
  await click("Lock");
  await page.waitForSelector('h1:text("Locked")');
  await click("Done");
  await page.waitForSelector("#uploadDrive:enabled");
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  const before = driveRequests;
  const deviceFile = {
    name: "private.txt",
    mimeType: "text/plain",
    buffer: data,
  };
  async function selectFile(selector, file) {
    const chooser = page.waitForEvent("filechooser");
    await page.click(selector);
    await (await chooser).setFiles(file);
  }
  await selectFile("#deviceOnly", deviceFile);
  const localDownload = page.waitForEvent("download");
  await pass(true);
  await localDownload;
  await click("Done");
  assert.equal(driveRequests, before);
  await selectFile("#uploadDrive", { ...deviceFile, name: "private.enc" });
  await page.waitForSelector("#alert:visible");
  assert.equal(driveRequests, before);
  await selectFile("#uploadDrive", deviceFile);
  assert.match(await page.textContent("#info"), /My Drive/);
  const count = files.size;
  await pass(true);
  await page.waitForSelector('h1:text("Saved to My Drive")');
  assert.equal(files.size, count + 1);
  const uploaded = files.get("new5");
  assert.equal(uploaded.meta.name, "private.txt.enc");
  assert.deepEqual(uploaded.meta.parents, ["root"]);
  assert.equal(uploaded.meta.appProperties.gcMime, "text/plain");
  assert.equal(uploaded.bytes.length, data.length + 50);
  await click("Done");
  await page.waitForSelector("#deviceOnly:enabled");
  assert.deepEqual(
    await local(uploaded.meta.name, uploaded.bytes, false),
    data,
  );
  console.log("Connected local-only and encrypted upload round trip passed");
  await click("Lock session");
  await page.waitForSelector("#sessionPass");
  await page.evaluate(() => {
    const now = Date.now();
    Date.now = () => now + 7200000;
  });
  await unlockSession();
  await page.waitForSelector("#connect:enabled");
  assert(!(await page.isVisible("#modes")));
  await click("Connect Drive");
  await page.waitForSelector("#uploadDrive:enabled");
  await click("Lock session");
  await page.route(
    "https://www.googleapis.com/drive/v3/files?*",
    (r) => r.fulfill({ status: 401 }),
    { times: 1 },
  );
  await unlockSession();
  await page.waitForSelector("#alert:visible");
  assert.match(await page.textContent("#alert"), /expired/);
  assert(!(await page.isVisible("#modes")));
  await click("Lock session");
  const beforeRetry = driveRequests;
  await unlockSession();
  await page.waitForSelector("#connect:enabled");
  assert.equal(driveRequests, beforeRetry);
  assert(!(await page.isVisible("#modes")));
  await click("Lock session");
  await page.waitForSelector("#resetSession");
  page.once("dialog", (dialog) => dialog.accept());
  await click("Reset session");
  await page.waitForSelector("#sessionConfirm");
  await unlockSession(true, "replacement passphrase");
  await page.waitForSelector("#connect:enabled");
  assert(!(await page.isVisible("#modes")));
  assert.deepEqual(await local("sample.enc", encrypted, false), data);
  console.log("Session gate, token restoration, expiry and reset passed");
  assert.deepEqual(errors, []);
  console.log(
    "Simulated Drive encryption, deletion, recovery, lock and reopen passed",
  );
} finally {
  await browser.close();
  server.close();
}
