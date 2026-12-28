---
title: Files on a send
description: The rules for a send with files, for every provider and SDK - the SDK releases that take files, the checks that keep a site on the provider, the upload, the errors, the tests, and the checks before cutover
---

# Files on a send

A file on a send is what the provider and PostHog call an attachment. The rules here hold for every provider and every SDK. The provider's `mapping.md` maps each of its file fields to PostHog's, and each rewrite file names its SDK's field and the form its content takes. Each step says which section of this file to read.

The bundled `attachments.md` shows PostHog's send with files and its error codes. This file has the full checks behind those codes, and the full list of refused extensions, which that page doesn't have.

## SDK releases that take files

| Language | PostHog SDK | First release that takes files | First release on the `/api/messaging/` routes |
|---|---|---|---|
| JavaScript or TypeScript | `posthog-node` | 5.72.0 | 6.0.4 |
| Python | `posthog` | 7.91.0 | 8.0.2 |
| Go | `github.com/posthog/posthog-go` | v1.44.0 | v2.1.1, in the `/v2` module |
| Ruby | `posthog-ruby` | 3.34.0 | 3.34.3 |
| PHP | `posthog/posthog-php` | 4.25.0 | 4.26.1 |
| .NET | `PostHog` | 2.25.0 | 2.26.3 |
| Rust | `posthog-rs` | 0.33.0 | 1.1.2 |
| Elixir | `posthog` | 2.22.0 | 2.23.2 |

- A release older than the first one that takes files has no attachments field on its send.
- From the release in the last column on, the SDK sends email, uploads, and status reads through `/api/messaging/`. That needs PostHog Cloud, or a self-hosted PostHog from 2026-11-18 or later: an older self-hosted PostHog answers status `404` with the name `not_found`.

## Which sites with files move

A site that sends files moves only when every file can go through PostHog's send. The provider's `mapping.md` says which of the provider's own file features keep a site. Whatever the provider, a site with files stays when:

- the SDK release Step 7 would install is older than the first release that takes files in the table above. The release that counts is the latest on the package registry, or a build the person names as the one to use, such as a version the app pins and the person won't let you raise. The reason is `<SDK> has no attachments yet`.
- the list can hold more than 10 files, or the code builds it at run time and you cannot tell that it holds at most 10. The reason is `more than 10 files`.
- the email can be larger than PostHog takes: each of `html` and `text` must stay at most 5 MiB in UTF-8, and the SDK counts its files, its HTML, and its text after Base64 encoding, and counts the HTML twice when the send has no text, since PostHog makes the text from it. That total count must stay under 40 MB with room to spare, such as files of at most 25 MB in all with HTML and text of at most 1 MB. When the code reads a file or builds content whose size it doesn't bound, such as a user's upload, follow it to where it is made. The reason is `files can pass 40 MB` (or `<html or text> can pass 5 MiB` when the body itself can exceed 5 MiB in UTF-8), unless the code already refuses an email that would pass those bounds.
- a file can be empty, with no bytes: PostHog refuses an empty file, so the email would not go out. When the code builds or reads a file whose bytes it doesn't check, such as a user's upload or an export that can have no rows, follow it to where it is made. The reason is `a file can be empty`, unless the code already skips or refuses an empty file.
- the provider fetches a file from a URL or a path: PostHog fetches no file, and only takes its bytes. The reason is `the provider fetches <file>`.
- a file has no filename, or a filename whose extension PostHog refuses with `blocked_file_type`, in any case and with any dots or spaces at its end, such as `report.EXE` or `report.exe.`: PostHog refuses the whole email, so the file would stop the email from going out. It refuses `.ade`, `.adp`, `.apk`, `.app`, `.appx`, `.appxbundle`, `.asp`, `.bas`, `.bat`, `.cab`, `.cer`, `.chm`, `.cmd`, `.com`, `.cpl`, `.crt`, `.csh`, `.der`, `.diagcab`, `.diagcfg`, `.diagpkg`, `.dll`, `.dmg`, `.ex`, `.ex_`, `.exe`, `.fxp`, `.gadget`, `.hlp`, `.hta`, `.img`, `.inf`, `.ins`, `.iso`, `.isp`, `.its`, `.jar`, `.jnlp`, `.js`, `.jse`, `.ksh`, `.lib`, `.lnk`, `.mad`, `.maf`, `.mag`, `.mam`, `.maq`, `.mar`, `.mas`, `.mat`, `.mau`, `.mav`, `.maw`, `.mda`, `.mdb`, `.mde`, `.mdt`, `.mdw`, `.mdz`, `.mjs`, `.msc`, `.msh`, `.msh1`, `.msh1xml`, `.msh2`, `.msh2xml`, `.mshxml`, `.msi`, `.msix`, `.msixbundle`, `.msp`, `.mst`, `.nsh`, `.ops`, `.pcd`, `.pif`, `.plg`, `.prf`, `.prg`, `.ps1`, `.ps1xml`, `.ps2`, `.ps2xml`, `.psc1`, `.psc2`, `.reg`, `.scf`, `.scr`, `.sct`, `.shb`, `.shs`, `.sys`, `.tmp`, `.url`, `.vb`, `.vbe`, `.vbs`, `.vhd`, `.vps`, `.vsmacros`, `.vss`, `.vst`, `.vsw`, `.vxd`, `.ws`, `.wsc`, `.wsf`, `.wsh`, `.xll`, `.xnk`. A filename the code builds at run time from a user's input, whose extension it doesn't fix, counts as one that can be refused. The reason is `a file PostHog refuses: <filename or where it comes from>`.
- a file's filename, content type or content ID breaks a rule of PostHog's for email headers: PostHog refuses the whole email. A filename has at most 255 characters and no `/`, `\`, line break or other control character (`unsafe_filename`). A content type has at most 78 characters, is a type and a subtype, such as `application/pdf`, with any parameters after it, using only printable ASCII characters anywhere in the value (including inside quoted parameter values: never a tab, line break, other control character, or non-ASCII character), with only spaces around each `;` and `=`, and has no `name` or `filename` parameter, in any form, such as `name*=UTF-8''report.pdf` or `filename*0=...`, since the filename comes from its own field (`not_mime_type`). A content ID has at most 78 characters and no `<`, `>`, line break or other control character (`unsafe_content_id`). The rules hold for the value the send passes once the provider's `mapping.md` maps it: a content ID that the mapping turns into the bare ID the HTML shows, such as `<logo>` into `logo`, keeps them. A value the code builds at run time from a user's input, which it doesn't bound or clean, counts as one that breaks a rule. The reason is `a <filename, content type or content ID> PostHog refuses: <value or where it comes from>`.
- the site is not a simple send: its request has its own deadline, the code retries the send, gives it an idempotency key or a send time, as Step 7 and the provider's `mapping.md` describe each, or a check that also guards other sites decides whether it sends at all, such as an `isEmailConfigured()` that reads the provider's key from the environment before any of several sites sends. The reason is `files with a <deadline, retry, idempotency key, send time, or shared switch>`.

A content type with parameters, such as `text/calendar; charset=utf-8; method=REQUEST` for a calendar invite, keeps them: PostHog takes them as they are. Pass the content type as the old send had it, parameters included. Without its `method`, a mail app shows a calendar invite as a file, with no invitation.

A send by template ID takes no files, so a site with files never moves to a template made in PostHog, even when the person asked for one: it moves into the code, and when the person wants its template made in PostHog, it stays, and the reason is `a template in PostHog takes no files`. A site that Step 3 already moves into the code for its tracking, under "Opens the provider didn't track", moves into the code: the person's ask doesn't keep it.

Write each file of a site that moves in the `content` cell of its plan row: its filename, or where the code builds it, its content type, and the content ID the send passes when the HTML shows it inline.

For each site with files that stays, write in its note under the sites table what would let it move, so the report can tell the person: read the file in the app and pass its bytes for a URL or a path, a fixed filename or extension for a refused one, a filename, content type or content ID that keeps PostHog's header rules, a bound on the size or the count, a check that skips or refuses an empty file, the email in the code in place of a template in PostHog, the SDK release that takes files, or a send with no deadline, retry, idempotency key, send time, or shared switch.

## How a send with files works

- The code form takes up to 10 files, each with a filename, its content, and optionally a content type and a content ID, which the HTML shows inline as `cid:<content ID>`, such as `<img src="cid:logo">`. Some SDKs take only bytes, and some read any text string as Base64: the rewrite file says which. The template form takes none.
- A send with files first asks PostHog's upload route, whose path ends in `/messaging/attachments/uploads/`, with each file's SHA-256 hash and size. PostHog answers `present` for a file it already holds, and an upload URL for each other file. The SDK uploads each such file straight to PostHog's file storage, without the secret key, then sends the email with each file's SHA-256 hash, never its content.
- The file storage is on another host than PostHog's API. On PostHog Cloud, its hosts end in `.s3.us-east-1.amazonaws.com` for US Cloud and `.s3.eu-central-1.amazonaws.com` for EU Cloud. A self-hosted PostHog uses its own storage.
- Before any request, an SDK refuses more than 10 files with `too_many_attachments`, and an email over 40 MB after Base64 encoding with `message_too_large`, both with the name `validation_error`, and a bad file as its rewrite file says.
- PostHog refuses an extension, a filename, a content type, or a content ID that breaks a rule under "Which sites with files move" with `blocked_file_type`, `unsafe_filename`, `not_mime_type`, or `unsafe_content_id`, and sends nothing.
- Files are open to every project on PostHog Cloud. A self-hosted PostHog can open them to some projects only, and refuses a send with files from any other with `field_not_accepted`. An older self-hosted PostHog without the upload route answers status `404` with the name `not_found`. A self-hosted PostHog whose file storage is not set up answers status `503` with the code `delivery_unavailable`. On PostHog Cloud, a `503` `delivery_unavailable` is a passing storage outage, which the SDK retries like any other `503`.
- PostHog limits the file bytes a project uploads each day, apart from its sending quota. A used-up upload allowance fails a send with status `429` and the code `upload_quota_exceeded`, which no retry fixes before midnight UTC.

## Errors

- When an upload fails, nothing is sent, and the error code is `attachment_upload_failed`. Its status code is the file storage's HTTP status when the storage answered, such as `403`, never PostHog's or the provider's. When the storage can't be reached, the code is `network_error`, except in Elixir, which answers `attachment_upload_failed` with no `status_code`, as its rewrite file says. The SDK retries some failed uploads, such as one the storage answered with a `429` or a `503`, as it retries a send.
- In a site that sends files, check the code `attachment_upload_failed` before any branch on a status code, in every SDK: its status code is the file storage's, so a branch on the provider's status, such as a `403` for a revoked key or a `5xx` for an outage, would take a failed upload for that. Check it before a branch on an error name too: its name follows the storage's status, such as `service_unavailable` for a `5xx`. In Go, a `network_error` from an upload carries the storage's status too when its answer broke off, so a Go site that sends files checks `network_error` before its status branch as well. The upload error takes the path of every other error. An Elixir site whose old call raised or returned an error only on a network failure does so for `attachment_upload_failed` with no `status_code` as well, which is how Elixir answers storage that can't be reached, and for no other `attachment_upload_failed`.
- `upload_quota_exceeded` takes the path of every other error, as `quota_limited` does: Step 7 never retries either.

## A test of a send with files

A test of a site that sends files answers three kinds of request, in this order:

1. The request whose path ends in `/messaging/attachments/uploads/`, matched by that end because the start of the path differs between SDK releases. Its body lists each file's `sha256` and `size`. Answer `{"files": [{"sha256": "...", "status": "upload", "url": "https://<storage>/...", "method": "PUT", "headers": {}}]}`, or `"status": "present"` for a file the fake already holds.
2. A `PUT` of each file's bytes to its `url`, with a 200.
3. The send, whose `attachments` list each file's `sha256`, `filename`, `content_type`, and `content_id`, never its content.

Keep each uploaded file's bytes by its hash in the fake, and assert on the filename, the content type, and the bytes of each file the send names, as the old test asserted on the file it sent. Compare the file's own bytes: where the old test expected a Base64 string, decode it, so a file sent as its Base64 text fails the test. The upload URL must be `https`, or the SDK refuses it, unless the app host is plain `http`.

## Check the files

Step 8 sends one email with files, from a site that passes `distinctId`, to check that PostHog takes them.

When that send fails:

- With `field_not_accepted`, with status `404` and the name `not_found` because the PostHog it sends to has no upload route, or with `delivery_unavailable` from a self-hosted PostHog whose file storage is not set up, PostHog doesn't take files from this project yet. Put back each moved site that sends files, as Step 8 says under "Put a site back", with the reason `PostHog doesn't take files from this project yet`, and tell the person that those sites move once their PostHog takes files.
- With `blocked_file_type`, `unsafe_filename`, `not_mime_type`, or `unsafe_content_id`, put back each moved site whose file breaks that rule, with the reason "Which sites with files move" gives.
- With `delivery_unavailable` from PostHog Cloud, the storage had a passing outage, not missing file support: record a failed check, and write `before cutover: send one email with files from <site> again: PostHog's file storage didn't answer during the check` under the sites table.

When no email with files goes out in Step 8, because the part is skipped at any point, the person declines, no site with files passes `distinctId`, or the send with files fails:

- On PostHog Cloud, write no `files not checked` note: every Cloud project takes files. The email client's host tells which: `https://us.i.posthog.com` or `https://eu.i.posthog.com` is PostHog Cloud.
- On a self-hosted PostHog, or when you can't tell, write under the sites table, for each site that sends files and still moves, `before cutover: files not checked: send one email from it; a field_not_accepted, a 404 not_found, or a self-hosted delivery_unavailable means its files stay on <provider name> until that PostHog takes them (on PostHog Cloud, delivery_unavailable is a passing storage outage: retry the check email later)`. The SDK picks the project by its secret key, so a send with files checks only the local key's project: add the same note for each deployment whose email key belongs to another project, or whose project you can't tell.

Whatever the check showed, a check from this machine says nothing about another network. For each deployment that runs a moved site with files, write `before cutover: send one email with a new file from <deployment>; it must reach PostHog's file storage, so allow that host where the deployment limits where it can send, such as with an egress allowlist or a proxy`, and name the storage's hosts from "How a send with files works" when the deployment sends to PostHog Cloud.

## Upload allowance

When a site that moves sends files, the report says that PostHog also limits the file bytes a project uploads each day, counted in UTC, apart from the sending allowance, and that a used-up upload allowance fails a send with `upload_quota_exceeded`. The allowance counts the bytes of each upload URL PostHog issues, once for each distinct file in a request, from every send of the project. So a file whose upload failed and is asked for again counts again, a file PostHog holds but is about to delete gets a new URL and counts again, and a file PostHog holds counts nothing. The person sizes it against the bytes of the upload URLs the project gets on its busiest day, retries included. Apart from that, they check the requests to the upload route at their busiest minute and hour against the route's own limits of 600 a minute and 20,000 an hour, for each key and for the project.
