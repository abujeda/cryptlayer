# CryptLayer

*An extra layer of security for your files.*

CryptLayer encrypts files in your browser. Work entirely on your device, send an encrypted copy to My Drive, or open and edit a file already in Drive. Start with disposable copies. The browser and simulated Drive tests pass. Live Google sign-in, Drive editing, deletion and Cloudflare hosting still need validation.

## Configuration

Run `make config` to copy [config.json.sample](config.json.sample) to `public/config.json`. This preserves existing settings. `make up` does this automatically. The sample enables local use with a 50 MB limit and blank Google settings.

Git ignores `config.json`. Docker builds use the sample, and Compose mounts your local file read-only at runtime. The browser can read the entire file. Use a restricted browser API key and keep OAuth client secrets out of it.

## Run locally

With Make and Docker Compose v2 installed, run `make up` from the `cryptlayer` directory and open <http://127.0.0.1:8080/>. It checks JavaScript syntax and the configured size limit, builds an Nginx image and waits for the server to respond. Run it again after changing files or configuration. Use `make up PORT=8081` to change the host port.

Run `make` for help. `make build` builds only, `make ps` shows status, `make logs` follows logs and `make down` stops the server. `make compile`, `make start` and `make stop` alias build, up and down. Run `make test` for unit tests in Docker.

For live source edits without Docker, run `make config` first. Then `npm start` serves public/ directly with Python 3 on port 8080. Only run one server per port. Use HTTPS outside localhost.

With the supplied configuration the app works locally. Choose a file to download its encrypted copy. Choose that .enc file to decrypt it. Original files and downloaded plaintext remain on the device. Keep a backup and test decryption before deleting anything. Losing the passphrase means losing access.

## Browser session

Create a strong session passphrase the first time you open the app. Every tab, including local-only use, requires it. Use the same browser profile and URL each time. The localhost and 127.0.0.1 addresses have separate storage.

The session uses a separate non-exportable key derived with PBKDF2-HMAC-SHA-256 (600,000 iterations) and a random salt. Each write to localStorage encrypts the session with AES-256-GCM and a fresh IV. A saved Google access token is reused only for the same OAuth client until expiry or rejection. Reconnect Drive when prompted. Document keys, file contents and passphrases are never saved in this record.

**Lock session** closes access in this tab. Use **Lock** on the document first to remove the readable working copy from Drive. **Reset session** on the locked screen forgets the browser record. Create a new passphrase and reconnect afterward. Reset does not revoke Google's permission, remove working copies or recover document passphrases.

This is a convenience lock for encrypted browser data. Anyone with browser access can clear the record and start over. A copied record permits offline passphrase guesses, and scripts running in the unlocked app can access decrypted data.

## Enable Drive

1. Use a Google Cloud project you control. Enable Google Drive API and Google Picker API. Use **CryptLayer** for the Google Auth Platform app name. Configure audience and data access. For an external app in testing add the intended Google account as a test user. Request only [drive.file and drive.install](https://developers.google.com/workspace/drive/api/guides/api-specific-auth).
2. Create a Web application OAuth client. Add the precise JavaScript origins you use, including the port for local testing and the stable production HTTPS origin. Use the [browser token flow](https://developers.google.com/identity/oauth2/web/guides/use-token-model). Never put a client secret or refresh token in this project.
3. Create a browser API key restricted to the approved HTTP referrers and the Google Picker API. Set `clientId` to the OAuth client ID, `projectNumber` to the numeric project number as a string and `pickerApiKey` to that restricted key in `public/config.json`. Set `maxFileSizeMB` in decimal MB. Reload to apply changes.
4. Configure the [Drive UI integration](https://developers.google.com/workspace/drive/api/guides/enable-sdk) with **CryptLayer** as the application name and the production root URL as Open URL. Register `enc` as a default extension and common regular file extensions as secondary extensions. Leave native file importing disabled. Open the app directly and connect once to grant access. Use **Choose from Drive** for files missing from the Open with menu.
5. Connect using the account that owns the file. Reconnect with that same account if authorization expires. Choose **Keep both** during testing. The other choice permanently deletes the original, including its link and revision history, after verifying the encrypted copy.

## Working copies

Unlock creates a readable copy in **CryptLayer • Unlocked**. If you already have a working folder from an earlier version, CryptLayer reuses it under its existing name. Wait for Drive to finish saving, close the editor and click **Lock** in this tab. The app reads back the new ciphertext and checks both its digest and decrypted contents before removing the unchanged working copy. Downloaded copies, previous exports, review comments outside file bytes and unsynced edits are outside this process.

After a tab closes, connect again and use **Resume** or **Lock**. If a lock was interrupted, first check both files in Drive. If the limit is exceeded, reduce the working copy or raise the setting and reload. If a conflict is reported, preserve both copies and compare them separately. Version checks cannot make multiple Drive requests atomic. Avoid concurrent editors and tabs. A lost delete response can also mean cleanup succeeded. Check Drive before retrying.

Every locked file exposes its name, size and timestamps. Anyone with a copy can guess passphrases offline. Keys are non-exportable and held in memory while needed. JavaScript cannot guarantee instant erasure. The app, Google scripts and hosting supply chain must be trusted. Drive launch URLs can include file IDs in the hosting request. The app clears query parameters on load.

## Cloudflare Pages

Connect the GitHub project to [Cloudflare Pages](https://developers.cloudflare.com/pages/), choose the production branch and publish only `public`. Set the build command to `cp config.json.sample public/config.json` for local-only mode. For Drive support, define a Pages build variable named `CRYPTLAYER_CONFIG` containing the complete JSON configuration and use `printf '%s' "$CRYPTLAYER_CONFIG" > public/config.json` instead. The deployed configuration is public. Keep repository and deployment access independent of the Drive account. Use the stable production origin for Google configuration. Review the response policy in `public/_headers` on the deployed site. The Python server does not apply these headers.

## Tests

Use Node 18.20+ with npm. Run `npm ci`, `npx playwright install chromium`, `npm test` and `npm run browser`. Browser tests start their own loopback server and intercept Google requests. No real account or data is used. See [the plan](PLAN.md) for the manual checks.

## Version 1 format

Byte offsets are zero-based. The 34-byte header is authenticated as AES-GCM additional data.

| Offset | Bytes | Contents |
| --- | ---: | --- |
| 0 | 4 | ASCII GCRY |
| 4 | 1 | Version 1 |
| 5 | 1 | Profile 1 |
| 6 | 16 | Random salt |
| 22 | 12 | Fresh random IV on every encryption |
| 34 | Original length | Ciphertext |
| Last 16 | 16 | Authentication tag |

Profile 1 uses the exact UTF-8 passphrase without trimming or normalization. PBKDF2-HMAC-SHA-256 with 600,000 iterations produces a 32-byte AES-256-GCM key. Authenticate before releasing plaintext. The output adds exactly 50 bytes. Strip the final .enc suffix for the filename. Names and Drive metadata are outside the authenticated bytes.

[The independent Node test](tests/workflow.test.js) generates the reproducible vector using passphrase `test 🐳`, plaintext `spreadsheet`, salt bytes 00 through 0f and IV bytes 10 through 1b in hex. Run `npm test` to print the full encoded hex. Never use these fixed values in production.

## License

CryptLayer is available under the [MIT License](LICENSE).
