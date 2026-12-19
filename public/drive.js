const api = "https://www.googleapis.com";
const files = api + "/drive/v3/files";
const fields =
  "id,name,mimeType,version,size,sha256Checksum,headRevisionId,parents,appProperties,trashed,ownedByMe,shared,webViewLink,capabilities(canEdit,canDelete,canDownload)";
export const folderType = "application/vnd.google-apps.folder";
export function id(value) {
  if (typeof value !== "string" || !/^[\w-]+$/.test(value))
    throw Error("Invalid Drive file ID.");
  return value;
}
export class Drive {
  async request(url, options = {}) {
    if (!this.token) throw Error("Connect to Google Drive to continue.");
    const res = await fetch(url, {
      ...options,
      cache: "no-store",
      headers: {
        Authorization: "Bearer " + this.token,
        ...options.headers,
      },
    });
    if (res.status === 401) {
      this.token = null;
      await this.onUnauthorized?.();
      throw Error("Authorization expired. Reconnect and retry.");
    }
    if (!res.ok)
      throw Error(
        "Drive request failed (" +
          res.status +
          "). Check access and refresh before retrying.",
      );
    return res;
  }
  async json(url, options) {
    return (await this.request(url, options)).json();
  }
  meta(key) {
    return this.json(files + "/" + id(key) + "?fields=" + fields);
  }
  async list() {
    const all = [];
    let pageToken = "";
    do {
      const query = new URLSearchParams({
        q: "trashed = false and (appProperties has { key='gcKind' and value='work' } or appProperties has { key='gcKind' and value='folder' })",
        fields: "nextPageToken,incompleteSearch,files(" + fields + ")",
        pageSize: "100",
        spaces: "drive",
      });
      if (pageToken) query.set("pageToken", pageToken);
      const page = await this.json(files + "?" + query);
      if (page.incompleteSearch)
        throw Error("Incomplete Drive search. Refresh before continuing.");
      all.push(...page.files);
      pageToken = page.nextPageToken;
    } while (pageToken);
    return all;
  }
  async read(file) {
    const res = await this.request(files + "/" + id(file.id) + "?alt=media");
    const reader = res.body.getReader();
    const bytes = new Uint8Array(Number(file.size));
    let offset = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > bytes.length) {
        await reader.cancel();
        throw Error("File grew during download. Refresh and retry.");
      }
      bytes.set(value, offset);
      offset += value.length;
    }
    if (offset !== bytes.length) throw Error("Incomplete download.");
    return bytes;
  }
  async folder() {
    return this.json(files + "?fields=" + fields, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "CryptLayer • Unlocked",
        mimeType: folderType,
        appProperties: { gcKind: "folder" },
      }),
    });
  }
  async write(metadata, bytes, target) {
    const key =
      target || (await this.json(files + "/generateIds?count=1")).ids[0];
    const path = target ? "/" + id(target) : "";
    if (!target) metadata.id = key;
    const mediaType = metadata.mimeType || "application/octet-stream";
    const init = await this.request(
      api +
        "/upload/drive/v3/files" +
        path +
        "?uploadType=resumable&fields=" +
        fields,
      {
        method: target ? "PATCH" : "POST",
        body: JSON.stringify(metadata),
        headers: {
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": mediaType,
          "X-Upload-Content-Length": String(bytes.length),
        },
      },
    );
    const url = new URL(init.headers.get("Location"));
    if (url.origin !== api) throw Error("Unexpected Drive upload address.");
    try {
      return await this.json(url, {
        method: "PUT",
        body: bytes,
        headers: { "Content-Type": mediaType },
      });
    } catch {
      // A lost response can follow a successful commit. The caller verifies the bytes.
      try {
        return await this.meta(key);
      } catch {
        throw Error(
          "Upload status unknown. Check Drive and refresh before retrying.",
        );
      }
    }
  }
  async remove(key) {
    await this.request(files + "/" + id(key), { method: "DELETE" });
  }
}
