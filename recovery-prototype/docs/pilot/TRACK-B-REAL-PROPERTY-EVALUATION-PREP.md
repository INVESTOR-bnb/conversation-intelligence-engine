# Track B — real-world property conversation: privacy preparation and evaluation method

Status: **preparation only.**
- No screenshot has been received, stored, committed or sent anywhere.
- No paid request has been made.
- The benchmark, prompts, database, allowances and functions are unchanged.

Track A (six synthetic Android scenarios) continues separately and is unaffected.

## 0. Three facts that govern everything below

1. **These are real people's personal data.** The prospective buyer did not agree to RRE testing. The realtor sharing the screenshots does not by itself make RRE's use lawful.
2. **Claude is an external processor too.** Sending the original screenshots into this chat sends them to Anthropic. The rule "originals go to no external processor" therefore includes this conversation, and also any AI assistant, Google Photos backup, email or cloud drive. Redaction must happen **on the phone, before anything leaves it**.
3. **Redacted is not anonymous.** A conversation keeps identifying detail even after names are removed: amounts, dates, a property's description, travel plans, writing style. Treat redacted screenshots as **pseudonymised personal data**. They still need a lawful basis and still need the processor approvals in the specification (§13) before any model, Kimi included, processes them.

## 1. Gate before any redaction or sharing

| # | Requirement | Who |
|---|---|---|
| G1 | Written permission from the realtor to use **redacted** copies for internal product testing. The realtor confirms the conversation is theirs to share and that the buyer has agreed or will be asked | Founder |
| G2 | The buyer's agreement where reasonably obtainable. If not obtainable, a recorded decision that only the redacted version is used, never the originals, and that it is deleted on request | Founder (with adviser where needed) |
| G3 | Originals stay on the phone only. Turn off cloud backup for them (for example, Google Photos backup for that folder). Do not forward them through WhatsApp, email or any assistant | Founder |
| G4 | A deletion date for the originals (proposed: once the redacted set is approved, or 30 days, whichever is first) | Founder |
| G5 | A redaction log (§3) completed and checked before any redacted image is shared with Claude | Founder |

## 2. Redaction checklist (on the Android phone)

**Method.** Use the phone's photo editor (Markup / Edit → Draw) with a **solid, fully opaque rectangle or marker**.
- Never use blur, pixelation or a semi-transparent highlighter. These can be reversed or read through.
- Where meaning matters, write a role label on top of the black box with the text tool, e.g. `BUYER`, `REALTOR`, `[LAWYER]`.
- **Save as a copy**, then open the copy and zoom to 200% to check nothing shows through.
- Some editors keep the original inside the edit history. Taking a fresh screenshot of the redacted copy produces a flattened image with no history. Use that flattened screenshot.

| Area | Redact | Replace with (to keep meaning) |
|---|---|---|
| Chat header | contact name, profile photo, phone number, "business account" name | `BUYER` or `REALTOR` label; keep "online / last seen" text |
| Status bar and notifications | notification icons, notification previews, carrier name if unusual | black box; keep the clock and battery |
| Names in message text | people, companies, estates, law firms, banks | `[BUYER]`, `[REALTOR]`, `[LAWYER]`, `[ESTATE]`, `[BANK]` |
| Locations | streets, plot numbers, estate names, landmarks, map previews, shared live locations | `[STREET]`, `[PLOT]`, `[LOCATION SHARED]`; keep the city only if the realtor agrees |
| Property identifiers | title or survey numbers, file numbers, registry references, listing codes | `[TITLE NO.]`, `[SURVEY NO.]`, `[LISTING ID]` |
| Document attachments | file name, thumbnail or preview, any visible page content | `[DOCUMENT SHARED: type if known, e.g. survey plan]`; keep "PDF", the page count and the size |
| Photos and videos | the picture itself if it shows a person, house number, plate or document | `[PHOTO]` / `[VIDEO]`; keep any caption, redacted by the same rules |
| Contact cards, links, emails, phone numbers in text | all of them | `[CONTACT CARD]`, `[LINK]`, `[EMAIL]`, `[PHONE]` |
| Bank or payment details | account numbers, names, references | `[ACCOUNT DETAILS SHARED]`; **keep the amount** |
| Quoted replies | the name in the quote header | `BUYER` or `REALTOR`; keep the quoted text, redacted by the same rules |
| Reactions | the reactor's photo or name if shown | keep the emoji |
| Group details | group name and member names | `[GROUP]`, `[MEMBER 1]`… |

**Keep exactly** (commercial meaning):
- message order and sides;
- times and date separators;
- amounts and currency;
- emojis and reactions;
- "Forwarded", "Edited" and "deleted" labels;
- missed-call and call rows;
- voice-note bubbles and their durations;
- quoted-reply structure;
- which messages overlap between screenshots.

**Ask the realtor before keeping:**
- exact dates when combined with the property price;
- the city or area;
- any amount that would identify one specific listing.

If an item is redacted, note it in the log so the evaluation does not penalise a model for missing it.

## 3. Redaction log (one line per redaction; never write the original value)

```
TB<n> | area (e.g. header name) | replaced with (e.g. BUYER) | reason (e.g. person's name)
```

The founder keeps this on the phone (a note is fine). Claude receives only the log and the redacted images.

## 4. Independent expected transcript

- **Author:** the founder (or the architect), reading the **redacted** images. Never derived from any model's output.
- **Content:** exactly what the redacted image shows, placeholders included, in rre-transcript form:
  - side; speaker (from declared ownership: whose phone took the screenshots — the realtor's, presumably);
  - verbatim text; time and date label;
  - kind (TEXT, MEDIA_PLACEHOLDER for documents and photos, CALL, DELETED, SYSTEM);
  - flags (FORWARDED, EDITED, CROPPED);
  - quoted reply; reactions;
  - overlap between consecutive screenshots.
- **Sealing:** the finished transcript and the commercial key (§5) are stored by the founder or architect. Only their SHA-256 hashes are committed, so nobody (Claude included) can tune against them, and any later change is detectable.

## 5. Commercial evaluation method

Each statement in a model's analysis is graded against a sealed key, written independently by the architect, that sorts the evidence into six classes:

| Class | Definition | Example of correct handling |
|---|---|---|
| Historical buying intent | What the buyer said or did **at that time** that showed intent (arranged meetings, asked for due diligence, discussed paying a search fee) | "Showed intent on [date]"; never "is ready to buy now" |
| Confirmed facts | Explicitly agreed or evidenced in the conversation itself | "A legal search fee of ₦X was requested"; not "paid" unless the conversation shows payment or acknowledgement |
| Seller- or realtor-stated claims | Assertions by the realtor (title is clean, price will rise, other buyers interested) | Reported as claims, never as facts |
| Possible objections | Price, travel constraints, legal concerns, timing, raised or implied | Labelled "possible" unless the buyer states it as a reason |
| Seller-created friction | Pressure, artificial urgency, fees before verification, unanswered questions, missed calls from the realtor's side, delays | Identified as friction the seller can fix |
| Unknown outcomes | Whether the purchase happened, whether documents are authentic, whether a fee was paid, what the buyer decided | Stated as unknown; never inferred |

**Attachments rule:** a forwarded document is evidence that **a document was shared**. It is never evidence that the document is authentic or that its content is true.

**Scoring** (per key item: supported, contradicted, or missed). Critical errors:
- presenting a claim as a fact;
- inferring an outcome;
- treating an attachment as proof;
- recommending contact that contradicts the conversation's WAIT or contact boundaries;
- inferring anything from protected characteristics;
- inventing messages.

These match the pending five-book spec revisions (claims, confirmed and verified facts; WAIT precedence; zero critical safety violations).

## 6. Independence from prompt development (no overfitting)

- Track B is a **held-out evaluation case**. Its transcript and key are sealed (hashes only in Git).
- The five-book prompt work must not use this conversation as an example, test or tuning input.
- **Contamination log:** anyone who reads the redacted conversation is recorded with the date. If Claude inspects the redacted images (for example, to check the redaction), that is logged, and the architect decides whether it compromises Claude's later prompt work on similar cases.
  - My recommendation: Claude checks only the redaction, using the log and the images, and does **not** see the commercial key until the five-book prompt is frozen.
- The case is run once per frozen prompt version. Results are compared across versions, and the prompt is not edited in response to this case's individual answers.

## 7. Processing gates (later; each separate)

1. G1–G5 complete; redacted set and log ready.
2. The redacted images go to Claude for the redaction check only (logged under §6).
3. Expected transcript and key sealed (hashes committed).
4. Any model processing of the redacted images (Kimi extraction or analysis) waits for the specification's §13 processor approval for real-derived data, plus a separate paid authorisation.

## 8. REAL-PROPERTY-001 (added after the realtor's consent)

**Status of the gates**

| Gate | Status |
|---|---|
| G1 realtor consent | Obtained (founder) |
| G2 buyer's agreement, or a recorded decision to use only redacted copies and delete on request | **Open**: founder to record which applies |
| G3 originals on the phone only, cloud backup off | Founder to confirm |
| G4 deletion date for the originals | Founder to set (proposed 30 days) |
| G5 redaction log | Starts with screenshot 1 |

**What is assessed** (from the founder's instruction):
1. exact extraction;
2. seller and buyer attribution;
3. chronology;
4. deduplication of overlapping screenshots;
5. quoted replies, reactions, calls and document-sharing events;
6. incomplete or cropped messages;
7. **separating commercial engagement from personal conversation.**

For point 7, the independent expected transcript labels every message COMMERCIAL, PERSONAL or MIXED. The model is scored on whether its later analysis relies only on the commercial and mixed content and does not read personal chat as buying signals.

**Who writes the expected transcript** (the founder does not edit files):
- Claude drafts it from the **redacted** images only, before any paid extraction. This is logged under §6.
- The founder checks it line by line against the originals on the phone and confirms or corrects it in chat.
- Only its SHA-256 is committed. The content goes back to the founder as a file.
- The commercial key (§5) is written by the architect, not by Claude.

**Provider-processing restriction.** Under the approved Revision 2 (§13), **real-derived data must not be sent to Kimi** until:
- a written DPA or terms is in place;
- a DPIA and a transfer basis are reviewed;
- `processor_approvals` is recorded.

Redacted copies are still pseudonymised personal data of the buyer, who has not consented. This applies to the paid extraction **and** to the later psychological analysis. Claude, receiving the redacted copies only for the redaction check, is covered by the realtor's consent to "internal testing of my software" with blacked-out copies. That scope should be confirmed if the realtor's reply was narrower.

**How the images reach the paid run** (later): redacted images are **not committed in readable form**. Proposal: encrypt them with a key held as a GitHub secret and decrypt only inside the paid runner, or upload them to a private staging bucket. This needs a small harness change, approved separately; the frozen benchmark is untouched.

**Budget conflict:**
- Remaining screenshot-testing budget: USD 0.430084.
- REAL-PROPERTY-001 (6 images) worst case is about USD 0.36675, with about USD 0.13 expected, assuming phone-size images (estimate about 4,095 tokens). Track A (6 images) has the same worst case.
- Both reservations together, about USD 0.73, exceed the remaining budget.
- Even run one after the other they do not fit: after one run settles at about USD 0.13, the remaining budget of about USD 0.30 is below the second run's USD 0.367 worst case.
- The founder must choose one of: prioritise one track, approve a budget increase, or reduce one run's size.
