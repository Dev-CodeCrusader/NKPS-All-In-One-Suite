# M11: WhatsApp notifications

**Goal:** send WhatsApp messages from the suite without the official API, as a standalone tool and as an automatic channel for events from other modules, with strong safeguards against the number being restricted.
**Depends on:** M1 (and M0 notifications). **Read:** PLAN section 9, CLAUDE.md section 8.

## Build
1. **Where it runs.** A separate worker process managed by the Local Agent (so a WhatsApp crash never stops printing), using `@whiskeysockets/baileys`. ONE number means ONE active session, so the portal setting `whatsapp_host_agent` chooses which branch computer runs it; both branches send through it. The school's notification number is supplied by the school (+91 9861422834): store it in settings, never in code. It must be a dedicated number, not a personal one.
2. **Session handling.** The Baileys auth state is stored on the agent computer in an encrypted local folder (never in the database or in logs). Pairing: the agent writes the current QR code string to `messaging.whatsapp_sessions` with a short expiry; the web page shows it as a QR image for IT Admin to scan; status shows `disconnected|qr|connecting|connected|logged_out`. Reconnect automatically with backoff; on `logged_out`, alert IT Admin in-app and by email.
3. **Tables (`messaging` schema):** `whatsapp_sessions`, `contacts` (name, E.164 phone, type staff/other, linked staff id), `opt_ins` (contact, status, source, time), `message_templates` (key, language, body with `{{variables}}`, active), `messages` (recipient, template, body, status `queued|sending|sent|delivered|read|failed|blocked`, attempts, error, source_module, source_id, scheduled_at), `event_rules` (event type, template, recipients rule, channel, enabled), `send_limits` (settings).
4. **Safeguards (all configurable, with safe defaults):** send only to contacts with an active opt-in; maximum messages per hour and per day; random delay between messages; no identical bulk text without variables; quiet hours; per-recipient cool-down; automatic pause when failures spike; a **kill switch** in the portal that stops all sending immediately; a test mode that sends only to IT Admin.
5. **Sending loop** in the agent: claims queued messages atomically, normalises phone numbers to E.164 (+91 default), sends text (and PDF documents for letters and report cards when asked), maps delivery receipts to `sent`, `delivered`, `read`, writes failures with a plain reason, retries with limits. Use the shared job framework from M1.
6. **Event rules.** Any module can emit events; an admin screen maps event to template and recipients, for example "paper sent for approval" -> message to the teacher; "late arrival" -> message to the Principal. Everything also falls back to in-app and push notifications if WhatsApp is disabled or down.
7. **Screens:** Session and pairing, Contacts and opt-ins, Templates (with preview and variable list), Compose and send (standalone, to one person or a staff group), Message log with filters and status, Rules, Limits and kill switch, Health dashboard.
8. **Integration hooks:** implement `shareLetter(letterId, 'whatsapp')` and report card sharing as PDF documents (M9, M10).
9. **Permissions:** `messaging.whatsapp.manage`, `messaging.whatsapp.send`, `messaging.templates.manage`, `messaging.rules.manage`, `messaging.log.view`.
10. **Android parity:** compose and log; session and pairing stay on web.

## Tests and acceptance
- Pair a real test number; a message reaches a test phone and shows `delivered` in the log.
- Sending to a contact without opt-in is blocked and logged as `blocked`.
- Rate limits hold: queue 100 messages and verify the pacing in the log.
- Kill switch stops sending within seconds; agent restart reconnects without a new QR.
- Computer offline or session logged out: messages stay queued, in-app notifications still arrive.
- Write a short `docs/WHATSAPP-RISKS.md` for the school: ban risk, why opt-in matters, what to do if the number is restricted.
