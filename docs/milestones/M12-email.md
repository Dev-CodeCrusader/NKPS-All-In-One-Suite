# M12: Email (built around Hostinger)

**Goal:** a full web and Android mail client for the school's existing Hostinger mailboxes. No school computer is used and no mail server is run. Mail is read and sent through Hostinger's IMAP and SMTP.
**Depends on:** M0, M4. **Read:** PLAN section 10, CLAUDE.md section 8.

## Step 1: feasibility spike (do this FIRST, one day)
Write `docs/spikes/mail-feasibility.md` after proving, with one test mailbox:
1. **Option 1:** a small Node.js app on the school's Hostinger hosting plan (only if the plan supports Node.js) logs in over IMAP, lists the inbox, reads one message, and sends one message over SMTP. A scheduled job (cron) triggers a sync, and a protected route (secret key) can trigger it on demand. Remember: cron jobs stop after 30 minutes and always-running workers are not supported.
2. **Option 2 (if option 1 is not possible):** the same actions from a Supabase Edge Function.
3. **Option 3 (last resort):** the same code as a Node.js service on a free always-on cloud VM.
Record which option works, the server settings used (take host names and ports from Hostinger's hPanel, usually IMAP and SMTP over SSL), timings, and any limits. **Stop and show the user the result before building the screens.**

## Build
1. **Portable core** `services/mail`: TypeScript using `imapflow` (IMAP), `nodemailer` (SMTP) and `mailparser`. A thin interface with one runner per option so the same code runs in any of them. Short sync runs only.
2. **Tables (`mail` schema):** `mailboxes` (user, address, encrypted credentials, status, last_sync), `mail_folders` (mailbox, name, special use, uidvalidity, uidnext), `mail_messages` (mailbox, folder, uid, message-id, from, to, cc, subject, date, flags, preview text, body cache with expiry), `mail_attachments` (metadata only), `mail_drafts`, `mail_outbox` (queued sends with status).
3. **Credentials.** Each user connects their own mailbox once (address and password, mailbox-specific password if Hostinger offers one). Encrypt with AES-256-GCM using a key held only in the secret store of the runner. Decrypt only inside the mail service. Never send credentials to the browser or the app, never log them. Provide a "disconnect mailbox" action that deletes them.
4. **Sync.** Incremental per folder using UIDVALIDITY and UIDNEXT. Cache only headers and a short preview for the last 60 to 90 days per mailbox (protects the 500 MB free database). Bodies are fetched when a message is opened and cached briefly. Older mail is searched live on Hostinger. Attachments are streamed on demand from Hostinger and not copied to R2, except when the user presses "Save to files".
5. **Sending.** Outbox queue; honour Hostinger's sending limits with clear error messages; copy each sent message to the Sent folder on Hostinger; handle attachments (temporary upload, size limit from settings).
6. **UI (web and Android).** Folders (inbox, sent, drafts, trash, spam, custom), message list with infinite scroll, search, read or unread, star, move, delete, multi-select, reply, reply-all, forward, CC and BCC, rich-text compose (TipTap) with signature, attachments, multiple mailboxes per user, "Sync now", and a button "Open in Hostinger Webmail" as a backup.
7. **Security of rendered mail.** Sanitise HTML (DOMPurify or equivalent) on the server and client, block remote images by default with a "show images" option, no scripts, links open with a warning for suspicious domains, a strict Content Security Policy.
8. **New-mail alerts.** Checked every few minutes; push notification on Android and a bell notification on web. Tell users that alerts can lag by a few minutes; opening the inbox syncs immediately.
9. **Integration hooks.** "Email this letter or report card as PDF" (M9, M10). A designated system mailbox for system emails (also used for Supabase Auth SMTP from M0).
10. **Permissions:** `mail.mailbox.connect`, `mail.send`, `mail.system.send`, `mail.admin.view_status` (IT Admin sees sync health, never message content).

## Tests and acceptance
- Spike result documented and approved by the user before the UI work.
- Send and receive between two real mailboxes; attachments up to the limit work; Odia and Hindi subject lines and bodies display correctly.
- A mailbox with thousands of messages syncs in short runs without hitting the 30-minute or free-tier limits, and the database stays small.
- Credentials never appear in logs, API responses or the database in clear text (verify).
- HTML mail with a tracking image and a script shows neither by default.
