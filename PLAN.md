# CryptLayer

Implementation plan · All six decisions confirmed on 18 December 2026

## Goal and agreed decisions

Protect locked documents if someone gains access to the owner's Google Drive account. Keep Drive as the file browser and use Google's existing editors and viewers.

- Recognize encrypted files by the added `.enc` suffix. Ask for the encryption secret when opening a file. Browsing requires no secret.
- Allow a readable working copy in a dedicated private Drive folder during editing. Google and anyone with account access can read it until cleanup succeeds.
- Hold the key in memory for that file only. Reuse it for **Lock**, then release it after successful encryption and verification. Losing the tab means entering the secret again.
- Decision 1 (2026-12-18) — Encrypt and decrypt any regular file within the configured limit, regardless of extension. Use Drive preview or editing when available. Otherwise offer download of the decrypted file. Defer native Google Docs, Sheets and Slides conversion.
- Decision 2 (2026-12-18) — On first encryption, verify the encrypted copy and ask before permanently deleting the unchanged original. If declined, keep both and warn that the original remains readable. For subsequent edits, **Lock** automatically removes the unchanged working copy after verification.
- Decision 3 (2026-12-18) — On every launch after authorization, list outstanding working copies with a warning. Offer **Resume** and **Lock** for each. Both require re-entering the passphrase. Allow opening other files. Never delete on timeout.
- Decision 4 (2026-12-18) — Read `maxFileSizeMB` from the hosted `config.json` on startup. Default to **50 MB** (50,000,000 bytes). Apply the limit to document bytes and allow for the exact encryption overhead. If edits exceed the limit, preserve both copies, warn that the working copy remains readable and offer retry after reducing its size or raising the limit.
- Decision 5 (2026-12-18) — Use a self-contained, versioned binary `.enc` format with browser-native Web Crypto as specified below. Keep filenames visible. Recovery requires a compatible implementation, so document the byte layout and retain test vectors.
- Decision 6 (2026-12-18) — Host the static app on [Cloudflare Pages](https://developers.cloudflare.com/pages/platform/limits/) using the free tier. Launch it through Drive **Open with**.

Encryption protects locked contents. Filenames, sizes and timestamps remain visible. Anyone with sufficient Drive access can still delete or replace files. A downloaded encrypted file allows offline passphrase guesses. This design cannot recover a forgotten passphrase or protect a compromised browser.

## User experience

### Encrypt an existing file

Select an owned file in My Drive and choose **Open with → CryptLayer**. Check eligibility and size before downloading. Ask for a strong passphrase twice. Encrypt locally and create a separate file such as `taxes.xlsx.enc` alongside the original. Download the encrypted result again, decrypt it and compare its content digest with the original.

Show **Original still readable** until the original is removed. Offer a separate, explicit **Permanently delete original** action only after verification and a fresh check that the source has not changed. Never overwrite the original with ciphertext because [Drive revisions](https://developers.google.com/workspace/drive/api/guides/manage-revisions) can retain earlier readable content.

### Unlock and edit

Open `taxes.xlsx.enc` from Drive. Check for an existing working copy before creating another. Validate the encrypted header, prompt for the passphrase and authenticate the entire file locally. On failure, upload nothing. On success, put `taxes.xlsx` in the private working folder. Keep the app tab open with a visible **Unlocked** warning and an **Open in Sheets** link. Use a separate tab for the editor or preview.

### Lock

Wait for Google to finish saving, close the editor and select **Lock** in CryptLayer. Recheck size and file versions. Download the saved bytes, encrypt with a fresh IV and update the encrypted file by ID. Verify the uploaded result as above. Release the key and recheck that the working copy is unchanged before permanently deleting it. Confirm cleanup before reporting **Locked**.

If cleanup fails, show **Encrypted, working copy still readable** with a retry action. If either file changed unexpectedly, preserve both and explain the conflict. Drive operations span separate requests. Version checks reduce the risk of concurrent edits but cannot eliminate a race between the last check and deletion.

## Hosting and access

Deploy the static app and public `config.json` over HTTPS from the GitHub production branch to Cloudflare Pages. Keep GitHub and Cloudflare access and account recovery independent of the protected Drive account. Anyone who can replace the deployed code could capture the next passphrase.

Use Google Cloud for the Drive API, Picker, OAuth client and Drive integration. Configure the production origin and Open URL for the stable Pages deployment. Keep secrets out of the public configuration.

## Technical approach

- Register the [Drive Open URL](https://developers.google.com/workspace/drive/api/guides/enable-sdk) for .enc and common original types. Offer [Google Picker](https://developers.google.com/workspace/drive/picker/guides/overview) when Open with is unavailable. Use [browser OAuth](https://developers.google.com/identity/oauth2/web/guides/use-token-model) with [drive.install and drive.file](https://developers.google.com/workspace/drive/api/guides/api-specific-auth). Validate launch data against Drive metadata. Limit access to selected and app-created files. Renew expired authorization without discarding the working copy.
- Send file bytes directly between the browser and Drive. Use [resumable uploads](https://developers.google.com/workspace/drive/api/guides/manage-uploads) above 5 MB. Host only static assets. Only the encrypted session record may persist Drive authorization. Keep plaintext credentials, keys and document bytes out of application storage, logs and URLs. Remove launch parameters from the address bar after parsing. Avoid analytics and restrict scripts and network destinations.
- Use [Web Crypto](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/deriveKey). The v1 header contains a format marker, version, fixed algorithm profile, random 16-byte salt and fresh 12-byte IV. Authenticate the header as additional data. Derive a non-exportable AES-256-GCM key using PBKDF2-HMAC-SHA-256 with [600,000 iterations](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). Use a 128-bit tag. Reject unsupported profiles before key derivation. Retain the salt for re-locking with the same key and [never reuse an IV with that key](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams). Clear the passphrase field after derivation. JavaScript cannot guarantee immediate memory erasure.
- Process one document at a time per tab. Validate actual downloaded length as well as metadata. Release large buffers between steps and use digests for comparison. Measure memory during verification too. The default limit needs testing on target devices.
- Link each working copy to its encrypted file ID and starting version using private [Drive app properties](https://developers.google.com/workspace/drive/api/reference/rest/v3/files). Verify the passphrase against the encrypted file before resuming the existing copy or locking its saved edits.
- Track files by Drive ID, never by name alone. Check working-folder ownership and sharing before writing plaintext. If recovery metadata is missing or ambiguous, block automatic deletion. After an uncertain upload, inspect the remote result before retrying.

## Implementation and acceptance checks

| Step | Work | Pass condition |
| --- | --- | --- |
| 1 | Prove Drive integration with disposable fixtures and a test account. | Open with launches for .enc and registered originals. Test selection of an extensionless file via Picker. The app can read the selected file, create a private working copy, reopen it after reload and remove it using only the intended scopes. |
| 2 | Document the v1 byte layout, create test vectors and build the local file codec and size checks. | Round trips preserve exact bytes. Wrong secrets, changed headers, corrupt tags and truncation fail safely. Repeated saves produce different ciphertext. Test one byte below, at and above 50,000,000 bytes and repeat after changing `config.json` and reloading the app. |
| 3 | Implement initial encryption and verification. | An independent reopen succeeds. A failed transfer, verification mismatch or source change preserves the original. Declining deletion leaves a clear warning. |
| 4 | Implement unlock, editing and Lock. | An edited spreadsheet reopens with the saved change after one passphrase entry per session. Check PDF and image previews, a byte-for-byte round trip for an unknown binary format, and rejection of native Google documents. No readable working copy remains after a successful lock. |
| 5 | Test recovery and conflicts. | After tab closure, test Resume and Lock separately with wrong and correct passphrases. Confirm other files still open and no working copy is duplicated. Simulate duplicate opens, expired OAuth, interrupted upload, concurrent changes, oversize edits and denied deletion. Preserve the latest saved working copy on Drive and accurately report readable copies. Retry cleanup without overwriting newer edits. |
| 6 | Validate the Cloudflare Pages build. | Launch from Drive on the production origin, confirm the hosted configuration loads and test a 50 MB round trip in the target browser, record peak memory and verify the host receives no file contents or secrets. Confirm persistent storage contains no plaintext credentials or keys. Repeat recovery from a fresh tab. |

## Impact and exclusions

**Permanent deletion is irreversible through Drive.** Deleting the original breaks its link and removes access to its revision history. Test only on disposable copies until the recovery checks pass. Existing copies, exports, backups and previously shared downloads remain outside the app's control. Lock cannot capture edits that have not reached Drive. Closing the app does not automatically lock documents.

The work is confined to this new project, its GitHub repository, Cloudflare Pages deployment, Google Cloud configuration and files deliberately opened or created by the app. No bulk migration, changes to sibling projects, custom editor, streaming encryption for gigabyte files or background cleanup are planned. No deployment or Drive changes are part of writing this plan.

## Implementation record · 18 December 2026

Implemented the static app in public/ with browser OAuth, Picker, Drive API operations, encryption and recovery. Added local file encryption and decryption for offline-compatible recovery and testing without Google credentials. This mode downloads a separate file and never deletes the source. The hosted app uses a single PUT within a resumable upload session, then checks the remote result. There is no background transfer retry.

Automated checks passed for the v1 codec against an independent Node implementation, malformed files, size boundaries, working copy conflicts, failed verification, authorization expiry and recovery. Chromium exercised mobile-width local downloads and a simulated Drive edit, reload, lock and reopen. A 50,000,000-byte codec round trip passed. Sampled browser backing storage reached roughly 200 MB during this test. This excludes other browser memory and is not a production Drive peak.

Remaining checks require configured accounts and a deployed origin. Follow README.md with a disposable test account. Verify OAuth, Picker, Open with, actual private folder permissions, Google editor autosave, PDF preview, extensionless files, the cross-origin upload Location header and recovery after losing connectivity. Check browser network and storage, response headers, memory on target devices and cleanup on disposable files before trusting permanent deletion. No live account, repository publication or deployment was performed.


## Session update · 19 December 2026

A mandatory browser session now gates all modes. Store the access token, OAuth client ID and expiration inside an encrypted localStorage record. Attempt to reuse the token after session unlock, request reduced OAuth prompts on reconnection, and keep file passphrases independent. See README.md for reset and lock behavior.

## CryptLayer rename · 19 December 2026

The project directory, npm package and Compose project are now `cryptlayer`. Keep the v1 file signature, authenticated browser storage key and Drive metadata stable so existing encrypted files, sessions and working copies remain usable. Newly created working folders use **CryptLayer • Unlocked**.
