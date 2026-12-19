import { derive } from "./codec.js";

// The v1 storage key is also authenticated data. Changing it would invalidate existing sessions.
export const storageKey = "google-crypt.session.v1";
const context = new TextEncoder().encode(storageKey);
const encode = (bytes) => btoa(String.fromCharCode(...bytes));
const decode = (value) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));

// Keep the session format distinct from downloadable .enc files.
export class Session {
  #secret;
  #record;
  #data;
  constructor(storage) {
    this.storage = storage;
    this.#record = storage.getItem(storageKey);
  }
  get exists() {
    return this.#record !== null;
  }
  get current() {
    return this.#record === this.storage.getItem(storageKey);
  }
  async unlock(passphrase) {
    if (!this.exists) {
      this.#secret = await derive(passphrase);
      this.#data = { version: 1 };
      await this.#save(this.#data);
      return;
    }
    try {
      const record = JSON.parse(this.#record);
      const salt = decode(record.salt);
      const iv = decode(record.iv);
      if (salt.length !== 16 || iv.length !== 12) throw Error();
      const secret = await derive(passphrase, salt);
      const plain = new Uint8Array(
        await crypto.subtle.decrypt(
          { name: "AES-GCM", iv, additionalData: context },
          secret.key,
          decode(record.data),
        ),
      );
      try {
        this.#data = JSON.parse(new TextDecoder().decode(plain));
        if (this.#data.version !== 1) throw Error();
      } finally {
        plain.fill(0);
      }
      this.#secret = secret;
    } catch {
      throw Error(
        "Incorrect session passphrase or damaged session. Try again or reset this browser’s session.",
      );
    }
    this.#checkCurrent();
  }
  #checkCurrent() {
    if (!this.current)
      throw Error("Session changed in another tab. Reload and unlock again.");
  }
  async #save(data) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = new TextEncoder().encode(JSON.stringify(data));
    try {
      const ciphertext = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: context },
        this.#secret.key,
        plain,
      );
      const record = JSON.stringify({
        salt: encode(this.#secret.salt),
        iv: encode(iv),
        data: encode(new Uint8Array(ciphertext)),
      });
      this.#checkCurrent();
      this.storage.setItem(storageKey, record);
      this.#record = record;
      this.#data = data;
    } finally {
      plain.fill(0);
    }
  }
  async saveDrive(clientId, response) {
    const seconds = Number(response.expires_in);
    if (!response.access_token || !Number.isFinite(seconds) || seconds <= 0)
      throw Error(
        "Google did not return a valid token lifetime. Reconnect Drive.",
      );
    const drive = {
      clientId,
      token: response.access_token,
      expiresAt: Date.now() + seconds * 1000,
    };
    await this.#save({ ...this.#data, drive });
    return drive;
  }
  async restoreDrive(clientId) {
    const saved = this.#data.drive;
    if (!saved) return null;
    if (
      clientId &&
      saved.clientId === clientId &&
      saved.token &&
      saved.expiresAt > Date.now()
    )
      return saved;
    await this.forgetDrive();
    return null;
  }
  async forgetDrive() {
    const { drive, ...rest } = this.#data;
    if (drive && this.current) await this.#save(rest);
  }
  reset() {
    this.#checkCurrent();
    this.storage.removeItem(storageKey);
    this.#record = null;
    this.#secret = this.#data = undefined;
  }
}
