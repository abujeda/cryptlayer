import { derive, digest, header, overhead, seal, unseal } from "./codec.js";
import { folderType } from "./drive.js";

// Drive versions include invisible server-side changes. For binary files,
// require independent content evidence before accepting a version change.
function sameContent(before, after) {
  if (before.sha256Checksum && after.sha256Checksum)
    return before.sha256Checksum === after.sha256Checksum;
  return (
    !!before.headRevisionId && before.headRevisionId === after.headRevisionId
  );
}

function sameProperties(a = {}, b = {}) {
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((key) => a[key] === b[key])
  );
}

function check(ok, message) {
  if (!ok) throw Error(message);
}
export function sizeLimit(mb = 50) {
  const size = mb * 1000000;
  check(
    typeof mb === "number" && Number.isSafeInteger(size) && size > 0,
    "Invalid maxFileSizeMB configuration.",
  );
  return size;
}
export class Workflow {
  constructor(drive, mb) {
    this.drive = drive;
    this.limit = sizeLimit(mb);
  }
  validate(file, encrypted = false) {
    check(
      !file.trashed && file.ownedByMe && file.capabilities?.canDownload,
      "Choose a downloadable file you own in My Drive.",
    );
    check(
      !file.mimeType.startsWith("application/vnd.google-apps."),
      "Export native Google files first. Folders and shortcuts are unsupported.",
    );
    const size = Number(file.size);
    check(
      Number.isSafeInteger(size) && size >= 0 && file.version,
      "Drive did not return valid size and version details. Refresh and retry.",
    );
    check(
      size <= this.limit + (encrypted ? overhead : 0),
      "Over the " +
        this.limit / 1000000 +
        " MB limit. Reduce the file or increase the limit and reload. Any working copy remains readable.",
    );
    return file;
  }
  async unchanged(file, role = "original file") {
    const current = await this.drive.meta(file.id);
    check(
      current.id === file.id &&
        current.version &&
        !current.trashed &&
        current.ownedByMe,
      `The ${role} is unavailable, trashed or no longer owned by you.`,
    );
    const sameLocation =
      current.name === file.name &&
      current.mimeType === file.mimeType &&
      current.shared === file.shared &&
      JSON.stringify(current.parents) === JSON.stringify(file.parents);
    check(
      sameLocation && sameProperties(current.appProperties, file.appProperties),
      `The ${role} changed location, sharing, type, name or recovery details. Review both copies in Drive.`,
    );
    check(
      current.size === file.size &&
        (current.version === file.version || sameContent(file, current)),
      `Drive reported a change to the ${role} (version ${file.version} to ${current.version}). Could not confirm identical contents. Keep both copies and review them in Drive.`,
    );
    return current;
  }
  async read(file, encrypted = false) {
    this.validate(file, encrypted);
    const bytes = await this.drive.read(file);
    check(
      bytes.length === Number(file.size),
      "Download size changed. Wait for Drive to finish saving and retry.",
    );
    await this.unchanged(
      file,
      encrypted
        ? "encrypted file"
        : file.appProperties?.gcKind === "work"
          ? "working copy"
          : "original file",
    );
    return bytes;
  }
  async verify(file, secret, hash, encodedHash) {
    const encoded = await this.read(file, true);
    check(
      (await digest(encoded)) === encodedHash,
      "Upload did not match. Review both copies in Drive.",
    );
    const bytes = await unseal(encoded, secret);
    check(
      (await digest(bytes)) === hash,
      "Verification failed. The readable file was preserved.",
    );
    bytes.fill(0);
  }
  async encrypt(source, secret) {
    check(
      source.appProperties?.gcKind !== "work",
      "Use Resume or Lock for working copies.",
    );
    const bytes = await this.read(source);
    const saved = await this.saveEncrypted(
      bytes,
      secret,
      source.name,
      source.mimeType,
      source,
    );
    return { source, saved };
  }
  async uploadLocal(file, secret) {
    check(!/\.enc$/i.test(file.name), "Choose an unencrypted file to upload.");
    check(file.size <= this.limit, "File exceeds the configured size limit.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    check(
      bytes.length === file.size,
      "The local file changed. Select it again.",
    );
    return this.saveEncrypted(bytes, secret, file.name, file.type);
  }
  async saveEncrypted(bytes, secret, name, mimeType, source) {
    const hash = await digest(bytes);
    const encrypted = await seal(bytes, secret);
    bytes.fill(0);
    const encodedHash = await digest(encrypted);
    if (source) await this.unchanged(source);
    const saved = await this.drive.write(
      {
        name: name + ".enc",
        mimeType: "application/octet-stream",
        parents: source ? source.parents : ["root"],
        appProperties: mimeType ? { gcMime: mimeType } : {},
      },
      encrypted,
    );
    await this.verify(saved, secret, hash, encodedHash);
    return saved;
  }
  async cleanup({ source, saved }) {
    check(
      source.id !== saved.id,
      "Unsafe cleanup request. Both IDs are identical.",
    );
    await this.unchanged(saved, "verified encrypted file");
    const current = await this.unchanged(
      source,
      source.appProperties?.gcKind === "work"
        ? "working copy"
        : "original file",
    );
    check(current.capabilities.canDelete, "No permission to delete this file.");
    await this.drive.remove(source.id);
  }
  async outstanding() {
    return (await this.drive.list()).filter(
      (f) => f.appProperties.gcKind === "work",
    );
  }
  async privateFolder(folder) {
    const current = await this.drive.meta(folder.id);
    check(
      current.mimeType === folderType &&
        current.appProperties?.gcKind === "folder" &&
        current.ownedByMe &&
        current.shared === false &&
        !current.trashed,
      "Working folder must be private and owned by you.",
    );
    return current;
  }
  async authenticate(file, password) {
    const data = await this.read(file, true);
    const pending = derive(password, header(data));
    password = null;
    const secret = await pending;
    return { secret, bytes: await unseal(data, secret) };
  }
  async unlock(file, auth, resumeId) {
    const { secret, bytes } = auth;
    const entries = await this.drive.list();
    const matches = entries.filter(
      (f) =>
        f.appProperties.gcKind === "work" &&
        f.appProperties.gcSource === file.id,
    );
    check(
      matches.length <= 1,
      "Multiple working copies found. Review them in Drive.",
    );
    await this.unchanged(file, "encrypted file");
    let work = matches[0];
    if (work) {
      check(
        !resumeId || work.id === resumeId,
        "A different working copy was found. Refresh and review both copies.",
      );
      await this.checkWork(file, work);
      const base = work.appProperties;
      const baseMatches =
        base.gcBaseHash && file.sha256Checksum
          ? base.gcBaseHash === file.sha256Checksum
          : base.gcVersion === file.version;
      if (!baseMatches) {
        // Legacy copies lack a starting checksum. A previous Lock may also
        // have committed before cleanup. Only continue with identical bytes.
        check(
          (await digest(bytes)) === (await digest(await this.read(work))),
          "The encrypted file changed since unlock and differs from the working copy. Keep both and compare them before proceeding.",
        );
      }
    } else {
      check(!resumeId, "Working copy missing. Refresh the list.");
      const existing = entries.find((f) => f.appProperties.gcKind === "folder");
      const folder = await this.privateFolder(
        existing || (await this.drive.folder()),
      );
      const mime = file.appProperties?.gcMime;
      const metadata = {
        name: file.name.replace(/\.enc$/i, "") || "document",
        parents: [folder.id],
        appProperties: {
          gcKind: "work",
          gcSource: file.id,
          gcVersion: file.version,
        },
      };
      if (file.sha256Checksum)
        metadata.appProperties.gcBaseHash = file.sha256Checksum;
      if (mime && !mime.startsWith("application/vnd.google-apps."))
        metadata.mimeType = mime;
      work = await this.drive.write(metadata, bytes);
      await this.checkWork(file, work);
      check(
        (await digest(bytes)) === (await digest(await this.read(work))),
        "Check the readable copy in Drive. Download verification failed.",
      );
    }
    bytes.fill(0);
    return { file, work, secret };
  }
  async checkWork(file, work) {
    const p = work.appProperties;
    check(
      p?.gcKind === "work" &&
        p.gcSource === file.id &&
        p.gcVersion &&
        work.parents?.length === 1 &&
        work.id !== file.id &&
        work.ownedByMe &&
        !work.shared &&
        !work.trashed,
      "Working copy is shared, moved or missing its recovery details.",
    );
    await this.privateFolder({ id: work.parents[0] });
  }
  async lock({ file, work, secret }) {
    const source = await this.drive.meta(work.id);
    await this.checkWork(file, source);
    check(
      sameProperties(source.appProperties, work.appProperties),
      "The working copy recovery details changed. Review the files in Drive.",
    );
    const matches = (await this.outstanding()).filter(
      (w) => w.appProperties.gcSource === file.id,
    );
    check(
      matches.length === 1 && matches[0].id === source.id,
      "Review conflicting working copies before locking.",
    );
    const bytes = await this.read(source);
    const hash = await digest(bytes);
    const data = await seal(bytes, secret);
    bytes.fill(0);
    const encodedHash = await digest(data);
    await this.unchanged(source, "working copy");
    await this.unchanged(file, "encrypted file");
    const uploaded = await this.drive.write(
      { appProperties: { gcSaved: source.id, gcRevision: source.version } },
      data,
      file.id,
    );
    check(
      uploaded.id === file.id,
      "Drive returned an unexpected encrypted file ID after upload.",
    );
    const saved = await this.drive.meta(file.id);
    check(
      saved.id === file.id &&
        saved.appProperties?.gcSaved === source.id &&
        saved.appProperties.gcRevision === source.version,
      "Drive did not confirm the lock update. Both copies were kept. Reconnect and review the working copy.",
    );
    await this.verify(saved, secret, hash, encodedHash);
    return { source, saved };
  }
}
