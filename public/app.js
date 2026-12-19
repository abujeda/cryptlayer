import { Session, storageKey } from "./session.js";
import { Drive, id } from "./drive.js";
import { Workflow } from "./workflow.js";
import { derive, seal, unseal, header, overhead } from "./codec.js";

const el = (name) => document.getElementById(name);
const drive = new Drive();
let session,
  unlocked = false,
  expiryTimer;
let config,
  flow,
  active,
  selected,
  launch,
  pendingDeletion,
  busy = false;
const launchState = new URLSearchParams(location.search).get("state");
history.replaceState(null, "", location.pathname);

function warn(message = "") {
  el("alert").hidden = !message;
  el("alert").textContent = message;
}
async function run(message, job, sessionAction = false) {
  if (!unlocked && !sessionAction) return;
  if (busy) return;
  busy = true;
  warn();
  el("progress").textContent = message;
  document.querySelectorAll("button").forEach((b) => (b.disabled = true));
  try {
    await job();
  } catch (error) {
    warn(
      error.message +
        (active ? " The Drive working copy may still be readable." : ""),
    );
  } finally {
    busy = false;
    el("progress").textContent = "";
    document.querySelectorAll("button").forEach((b) => (b.disabled = false));
  }
}
function button(label, job, style = "", parent = el("controls")) {
  const b = document.createElement("button");
  b.textContent = label;
  b.className = style;
  b.onclick = () => run("Working…", job);
  parent.append(b);
}
function screen(label, title, info) {
  el("label").textContent = label;
  el("title").textContent = title;
  el("info").textContent = info;
  el("modes").hidden = true;
  el("controls").replaceChildren();
  el("form").hidden = true;
  el("form").reset();
  el("recovery").hidden = true;
}
function download(bytes, name) {
  const link = document.createElement("a");
  link.download = name;
  link.href = URL.createObjectURL(new Blob([bytes]));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
function returnFromLocal() {
  home();
  el("recovery").hidden = !drive.token || !el("recovery").childElementCount;
}
function home() {
  selected = null;
  pendingDeletion = false;
  const connected = !!drive.token;
  screen(
    connected ? "DRIVE CONNECTED" : "THIS DEVICE ONLY",
    "Protect your files",
    connected
      ? ""
      : "Encrypt or decrypt a file in your browser. The result downloads to your device and the original stays where it is.",
  );
  if (connected) el("modes").hidden = false;
  else button("Choose local file", () => el("local").click());
  if (!connected && !config.clientId) el("mode").textContent = "Local mode";
}
el("pickDrive").onclick = () => run("Opening Drive…", pick);
el("uploadDrive").onclick = () => el("upload").click();
el("deviceOnly").onclick = () => el("local").click();
async function refresh() {
  home();
  if (!drive.token) return;
  el("recovery").replaceChildren();
  const list = await flow.outstanding();
  if (!list.length) return;
  const panel = el("recovery");
  panel.hidden = false;
  panel.textContent = "Readable working copies in Drive";
  button("Refresh", refresh, "text", panel);
  for (const work of list) {
    const row = document.createElement("div");
    row.className = "row";
    const name = document.createElement("span");
    name.textContent = work.name;
    row.append(name);
    panel.append(row);
    for (const action of ["Resume", "Lock"]) {
      button(
        action,
        async () =>
          choose(
            await drive.meta(work.appProperties.gcSource),
            "drive",
            work.id,
            action,
          ),
        "outline",
        row,
      );
    }
  }
}
function choose(file, mode = "drive", resumeId, action) {
  const local = mode === "local";
  const encrypted = !!resumeId || /\.enc$/i.test(file.name);
  if (mode === "upload" && encrypted)
    throw Error(
      "Choose an unencrypted file to upload. To decrypt an .enc file, use This device only.",
    );
  if (mode !== "drive") {
    if (file.size > flow.limit + (encrypted ? overhead : 0))
      throw Error("File exceeds the configured size limit.");
  } else {
    flow.validate(file, encrypted);
    if (file.appProperties?.gcKind === "work")
      throw Error("Use Resume or Lock in the recovery list.");
  }
  const verb = action || (encrypted ? "Unlock" : "Encrypt");
  selected = { file, mode, resumeId, verb, encrypted };
  screen(
    mode === "upload"
      ? "THIS DEVICE → MY DRIVE"
      : verb.toUpperCase() +
          (local ? " • THIS DEVICE ONLY" : " • GOOGLE DRIVE"),
    file.name,
    mode === "upload"
      ? `Only ${file.name}.enc will be uploaded to the top of My Drive. The original stays on this device. Keep your passphrase safe.`
      : !encrypted
        ? "Use a strong, unique passphrase. If you forget it, the encrypted file cannot be recovered."
        : local
          ? "The decrypted file will download to this device."
          : verb === "Lock"
            ? "Finish saving and close the editor first. Lock permanently removes the working copy after verification."
            : "The working copy will be readable in Drive until you lock it here.",
  );
  el("repeat").hidden = encrypted;
  el("confirm").required = !encrypted;
  el("submit").textContent =
    mode === "upload"
      ? "Encrypt and upload to Drive"
      : local
        ? encrypted
          ? "Decrypt and download"
          : "Encrypt and download"
        : verb;
  el("form").hidden = false;
  el("pass").focus();
}
function editor() {
  const work = active.work;
  screen(
    "UNLOCKED • GOOGLE DRIVE",
    work.name,
    "Keep this tab open. Finish saving and close the editor before locking. Lock updates the encrypted file and permanently removes the verified working copy.",
  );
  if (work.webViewLink) {
    const url = new URL(work.webViewLink);
    if (
      ["https://docs.google.com", "https://drive.google.com"].includes(
        url.origin,
      )
    ) {
      const link = document.createElement("a");
      link.href = url.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Open in Drive ↗";
      el("controls").append(link);
    }
  }
  button("Lock", lock, "outline");
  button(
    "Download copy",
    async () => {
      const current = await drive.meta(work.id);
      download(await flow.read(current), current.name);
    },
    "text",
  );
}
function finished(title, info, done = refresh) {
  pendingDeletion = false;
  screen("COMPLETE", title, info);
  button("Done", done);
}
async function lock() {
  const result = await flow.lock(active);
  active = null;
  async function cleanup() {
    await flow.cleanup(result);
    finished(
      "Locked",
      "The encrypted file was verified and the readable working copy was deleted.",
    );
  }
  pendingDeletion = true;
  screen(
    "CLEANUP PENDING",
    "Encrypted",
    "The working copy may still be readable in Drive. Retry cleanup or check Drive before continuing.",
  );
  button("Retry cleanup", cleanup);
  button("Review files", refresh, "text");
  await cleanup();
}
async function submit() {
  const { file, mode, resumeId, verb, encrypted } = selected;
  let pass = el("pass").value;
  const matches = pass === el("confirm").value;
  el("form").reset();
  if (!encrypted && !matches) throw Error("Passphrases do not match.");
  if (mode === "upload") {
    const pending = derive(pass);
    pass = null;
    el("progress").textContent =
      "Encrypting, uploading and verifying the Drive copy…";
    const saved = await flow.uploadLocal(file, await pending);
    selected = null;
    finished(
      "Saved to My Drive",
      `${saved.name} was uploaded and verified. Your local original is unchanged.`,
    );
  } else if (mode === "local") {
    const data = new Uint8Array(await file.arrayBuffer());
    const key = await derive(pass, encrypted ? header(data) : undefined);
    pass = null;
    const result = encrypted ? await unseal(data, key) : await seal(data, key);
    download(
      result,
      encrypted ? file.name.slice(0, -4) || "document" : file.name + ".enc",
    );
    selected = null;
    finished(
      "Download started",
      "Check your downloads. The original file is unchanged.",
      returnFromLocal,
    );
  } else if (encrypted) {
    const pending = flow.authenticate(file, pass);
    pass = null;
    const auth = await pending;
    active = await flow.unlock(file, auth, resumeId);
    selected = null;
    editor();
    if (verb === "Lock") await lock();
  } else {
    const pending = derive(pass);
    pass = null;
    const result = await flow.encrypt(file, await pending);
    selected = null;
    pendingDeletion = true;
    screen(
      "ORIGINAL STILL READABLE",
      file.name,
      "Encrypted copy verified. Permanently deleting the original breaks its link and removes its revision history. This cannot be undone.",
    );
    button("Keep both", () =>
      finished("Both files kept", "The original remains readable in Drive."),
    );
    button(
      "Permanently delete original",
      async () => {
        await flow.cleanup(result);
        finished(
          "Encrypted",
          "The verified encrypted copy is in Drive. The original was deleted.",
        );
      },
      "danger",
    );
  }
}
function script(src) {
  return new Promise((resolve, reject) => {
    const node = document.createElement("script");
    node.onload = resolve;
    node.onerror = () =>
      reject(Error("Could not load Google services. Reload and retry."));
    node.src = src;
    document.head.append(node);
  });
}
async function pick() {
  if (!globalThis.gapi) await script("https://apis.google.com/js/api.js");
  await new Promise((callback, reject) =>
    gapi.load("picker", {
      callback,
      onerror: () => reject(Error("Picker unavailable.")),
    }),
  );
  const p = google.picker;
  new p.PickerBuilder()
    .addView(p.ViewId.DOCS)
    .setAppId(config.projectNumber)
    .setOAuthToken(drive.token)
    .setDeveloperKey(config.pickerApiKey)
    .setCallback((data) => {
      if (data.action === p.Action.PICKED)
        run("Checking file…", async () =>
          choose(await drive.meta(data.docs[0].id)),
        );
    })
    .build()
    .setVisible(true);
}
async function connect() {
  const response = await new Promise((resolve, reject) => {
    google.accounts.oauth2
      .initTokenClient({
        client_id: config.clientId,
        prompt: "",
        scope:
          "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.install",
        callback: resolve,
        error_callback: () =>
          reject(Error("Google sign-in cancelled or blocked.")),
      })
      .requestAccessToken();
  });
  if (!response.access_token) throw Error("Drive access was not granted.");
  await useDrive(await session.saveDrive(config.clientId, response));
}
async function disconnect() {
  clearTimeout(expiryTimer);
  drive.token = null;
  el("mode").textContent = "Drive disconnected";
  el("connect").textContent = "Reconnect Drive";
  if (!active && !pendingDeletion && !selected) home();
  await session.forgetDrive();
}
drive.onUnauthorized = disconnect;
async function useDrive(saved) {
  clearTimeout(expiryTimer);
  drive.token = saved.token;
  expiryTimer = setTimeout(
    async () => {
      if (drive.token !== saved.token) return;
      try {
        await disconnect();
        warn(
          "Drive authorization expired. Reconnect Drive to continue using Drive.",
        );
      } catch (error) {
        warn(error.message);
      }
    },
    Math.max(0, saved.expiresAt - Date.now()),
  );
  el("connect").textContent = "Reconnect";
  el("mode").textContent = "Drive connected";
  if (active || pendingDeletion || selected || !el("form").hidden) return;
  await refresh();
  if (launch) {
    const file = await drive.meta(launch);
    launch = null;
    const outstanding = !el("recovery").hidden;
    choose(file);
    el("recovery").hidden = !outstanding;
  }
}
el("form").onsubmit = (e) => {
  e.preventDefault();
  run("Processing file…", submit);
};
el("cancel").onclick = () =>
  selected?.mode === "local"
    ? run("", returnFromLocal)
    : run("Checking Drive…", refresh);
el("upload").onchange = el("local").onchange = (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (file) run("", () => choose(file, e.target.id));
};
window.addEventListener("beforeunload", (event) => {
  if (unlocked && (active || busy)) {
    event.preventDefault();
    event.returnValue = true;
  }
});
function sessionScreen() {
  const create = !session.exists;
  screen(
    "BROWSER SESSION",
    create ? "Create a session" : "Unlock session",
    create
      ? "Choose a strong passphrase for this browser. You’ll need it each time you open the app, even for local files. Use a separate passphrase for your documents."
      : "Enter your session passphrase to access local files and restore any saved Drive connection.",
  );
  el("sessionRepeat").hidden = !create;
  el("sessionConfirm").required = create;
  el("sessionPass").autocomplete = create ? "new-password" : "off";
  el("sessionSubmit").textContent = create
    ? "Create session"
    : "Unlock session";
  el("resetSession").hidden = create;
  el("sessionForm").hidden = false;
  el("sessionPass").focus();
}

el("resetSession").onclick = () => {
  if (
    unlocked ||
    busy ||
    !confirm(
      "Forget this browser’s saved Drive connection and create a new session? Files and passphrases are unchanged. Any unlocked Drive copies will remain readable.",
    )
  )
    return;
  run(
    "",
    () => {
      session.reset();
      el("sessionForm").reset();
      sessionScreen();
    },
    true,
  );
};
el("sessionForm").onsubmit = (event) => {
  event.preventDefault();
  if (unlocked) return;
  run(
    "Unlocking…",
    async () => {
      let password = el("sessionPass").value;
      const matches = session.exists || password === el("sessionConfirm").value;
      el("sessionForm").reset();
      if (!matches) throw Error("Session passphrases do not match.");
      if (!password.trim()) throw Error("Enter a session passphrase.");
      const pending = session.unlock(password);
      password = null;
      await pending;
      const saved = await session.restoreDrive(config.clientId);
      unlocked = true;
      el("sessionForm").hidden = true;
      el("lockSession").hidden = false;
      home();
      if (config.clientId && config.projectNumber && config.pickerApiKey) {
        if (launchState) {
          try {
            const state = JSON.parse(launchState);
            if (state.action !== "open" || state.ids?.length !== 1)
              throw Error();
            launch = id(state.ids[0]);
            el("info").textContent = "Connect Drive to open the selected file.";
          } catch {
            warn("Invalid Drive selection. Open one file at a time.");
          }
        }
        el("mode").textContent = "Local mode";
        await script("https://accounts.google.com/gsi/client");
        el("connect").hidden = false;
        el("connect").onclick = () => run("Connecting…", connect);
        if (saved) await useDrive(saved);
      } else if (launchState || config.clientId)
        warn("Drive setup is incomplete. Check config.json.");
    },
    true,
  );
};
function lockSession() {
  unlocked = false;
  active = selected = null;
  drive.token = null;
  clearTimeout(expiryTimer);
  document.body.hidden = true;
  location.reload();
}
el("lockSession").onclick = () => {
  if (
    active &&
    !confirm(
      "Lock this session? The working copy remains readable in Drive until you lock the file. You’ll need the document passphrase again.",
    )
  )
    return;
  lockSession();
};
// Drop in-memory keys on history restore or when a different tab resets the session.
window.addEventListener("pageshow", (event) => {
  if (event.persisted) lockSession();
});
window.addEventListener("storage", (event) => {
  if (event.key !== storageKey && event.key !== null) return;
  if (!event.newValue || !unlocked) lockSession();
});
run(
  "Loading…",
  async () => {
    config = await (await fetch("./config.json", { cache: "no-store" })).json();
    flow = new Workflow(drive, config.maxFileSizeMB);
    el("limit").textContent = flow.limit / 1000000 + " MB limit";
    session = new Session(localStorage);
    sessionScreen();
  },
  true,
);
