---
title: List and classify every send
next_step: 4-sender.md
---

# Step 3, list and classify every send

List every place the code sends email through the provider, and decide for each one whether PostHog can send it. Change no source file. The only files you write are the plan file and the temporary copies of template content below.

## Status

```
[STATUS] Listing every send
[STATUS] Writing the migration plan
```

## Find the sends

Read the provider's `sdk-reference.md` for the call shapes, and its `mapping.md` for the fields.

A **site** is one place in the code that decides what a send contains: its content and its fields. Usually that is the `emails.send(...)` call or the HTTP request itself.

- When a helper builds the send from a few parameters, such as a subject and a template name, the helper is one site, however many places call it. Read its callers anyway: they decide values such as how many recipients a send has. When some callers pass one address and others several, the helper stays, and the plan row names the callers that pass one address, so the person can give them a send of their own.
- When a helper only forwards a payload that its callers build, each caller is a site, and the helper is not. The same holds for a queue job or a transport that posts a message built elsewhere, such as a JSON string: each place that builds the message is a site.
- Find a helper's callers by searching the repository. When you can't find or read every caller, each send through the helper stays, and the reason names the caller or the value you could not read.
- A forwarding helper that nothing in the repository calls is not a site, unless the repository is a library that exports it: no code builds a message for it. List it with the other provider calls, and leave it as it is. A function that builds its own send stays a site, even when nothing in the repository calls it.
- When one function chooses between this provider and others, by a setting or as a fallback when a send fails, the branch that sends through this provider is the site. Move only that branch, and leave the other branches as they are. A branch whose failed send falls back to another provider stays, as Step 7 says under "What every SDK's send takes and answers": `moves: no — falls back to another provider when the send's outcome is unknown`.

For each site, read the surrounding code and record:

- The file and the line of the call.
- The language of the call, such as `node`, `python`, `go`, `ruby`, `php`, `dotnet`, `rust`, or `elixir`, by the name of its rewrite file in Step 7. A call in any other language, such as Java, is recorded under its own name: `mapping.md` keeps it on the provider.
- How it sends: `sdk`, `http`, or `smtp`.
- The content: `template` for a template stored at the provider, `react` for a component the provider renders, `html`, or `text`. A site that sets both `html` and `text` is `html`.
- Every field the site sets, including fields set on the payload object after it is created and fields set through options, such as an idempotency key.
- Where `from` comes from: the literal address, or the name of the environment variable or config value that holds it.
- For a `template` site, where its template ID comes from: the literal, or the environment variable or config value that holds it, read the same way as `from`.

Also list every other call to the provider that is not a send, such as reading an email's status, contacts, or domains. These calls stay on the provider. Note what each one does, because a site whose code reads the status back stays on the provider too. Also note where each provider client takes its key from: the environment variable or config value, or a key written in the source, which the report asks the person to rotate.

When `sdk-reference.md` has a "Webhooks" section, also list each webhook handler: a route of the app that receives the provider's delivery events. Note the events it handles, what it does with them, and how it finds the send an event belongs to, such as by the provider's message id, by a value the send set, or by the recipient's address. `mapping.md` says under "Webhooks" which sites a handler keeps on the provider.

When you find no site, stop before you write the plan file:

```
[ABORT] no email provider sends found
```

## Classify each site

Check what each site sends first. PostHog's transactional send ignores marketing opt-outs, so it is only for an email that a person needs, such as a password reset, a receipt, or an invite. A site that sends marketing, such as a newsletter, a promotion, or a product announcement, stays, and the reason is `marketing email`. When neither the code nor the template's name tells you, ask the person once for every such site. A site they call marketing, or don't answer for, stays with that reason.

Then go through `mapping.md` field by field. A site **moves** when PostHog can send every field it sets, in a language that `mapping.md` moves. A site **stays** on the provider when any one field or feature keeps it there: record that field or feature as the reason. Never plan to drop a field, unless `mapping.md` says the site moves without it: then note it in the plan.

A field set to an empty value, such as `""`, `[]`, `{}`, or `null`, or to its off value, such as `false` for a flag that is off unless set, counts as not set, even where `mapping.md` keeps every site that sets the field, unless its row names that empty or off value. A field that the code sets on some sends only, such as under a condition or from a caller's argument, counts as set.

When the code passes a value you can't read, such as a list of recipients built at run time, follow it to its callers. When it comes from an environment variable or a config value, read it from the config, or ask the person once what it holds in production. An example env file names the variable, but its value is often a placeholder: trust it only when it is clearly the deployed value. When you still can't tell, the site stays, and the reason says what you could not check.

A site stays when no sender can be verified for its `from`: an address on a free mail domain, such as `gmail.com` or `outlook.com`, on the provider's shared or sandbox domain, on a domain whose DNS records the person can't publish, such as a school's or another company's, or taken from a user, a customer, or a tenant at run time. The reason names the address or where it comes from. When a site that is not a `template` site sets no `from`, the provider sent from the account's default sender: ask the person for that address once, and the site stays when they can't name it.

Unless the provider's `account.md` says it keeps no suppression list, ask the person once, for the sites the checks above leave moving, which of them they rely on that list to stop mailing an address someone added to it, by hand in the provider's dashboard or with a call the app makes, such as an unsubscribe handler. PostHog blocks a moved send only to an address that hard-bounced, so a moved send reaches such an address, whenever it was added. Each site they name stays, and the reason is `relies on <provider name>'s suppression list`. When they can't tell or don't answer, every such site stays with that reason. Write `to move: the app keeps its own record of those addresses, the ones added before included, and skips them before the send` in the note of each site that stays with that reason, under the sites table, for the report.

A `template` site moves by bringing its email into the code: the code renders the provider template's content and sends it in the code form. Read `template-to-code.md` up to "Where the email goes" now, and Step 7 reads the rest. Check the site's other fields first: a site that another field keeps on the provider stays with that reason, and needs no question about its template.

Ask the person once, listing every other template the sites send, with the plan for each: it moves into the code, in a file next to its send, and from then on they change the email there. For each one, they can also say to keep it on the provider for now, or to make it a template in PostHog instead, such as when people who don't change code edit that email. A template they keep stays, and the reason is `kept on <provider name> for now`.

Each template that moves needs its content to be checked. Read the provider's `account.md`, and ask the person once for every such template: copies from the dashboard that they save in files outside the repository and tell you where, or a read through the API, where `account.md` says the API returns the content. Check each one as `template-to-code.md` says under "Check", with the provider's `mapping.md` under "Templates". When the person can't give the content, the site stays, and the reason is `template content not checked`. A template whose check fails stays, and the reason names the part that keeps it. Write the site's `from` column with the address the send uses: the call's own `from` when it sets one, and the template's sender otherwise, so Step 4 sets up a sender for its domain, and classify that address as any other `from`.

### Opens the provider didn't track

PostHog adds its open pixel to every email it sends unless the send turns its `opens` switch off, as Step 7 says. Once you know each site's sender, check for each site that nothing else keeps on the provider whether the provider tracked the opens of its emails, with an open pixel in each one, as the provider's `account.md` says. Never ask the person whether PostHog may add its pixel: the site moves either way.

- When a site's emails had no open pixel, because the provider never tracks opens, or open tracking was off or never set up, the site moves with opens off. Write `opens off: <provider name> didn't track its opens` in its note under the sites table.
- When nobody can tell whether the provider tracked a site's opens, the site moves with opens off too, so PostHog adds no pixel the old emails may not have had. Write `opens off: open tracking not checked` in its note. A site whose emails a webhook handler acts on for the provider's open event, such as `email.opened` in Resend or `open` in SendGrid, stays instead, and the reason is `open tracking not checked`: with opens off, PostHog sends no opened events in place of the provider's.
- When the provider tracked the site's opens, the site moves with nothing to note.

A send by template ID can't set tracking, so a site where tracking matters never moves to a template made in PostHog, even when the person asked for one:

- A site with opens off moves into the code, where `tracking` turns `opens` off, as Step 7 says. When it can't, it stays, and the reason is `opens off needs a code send`.
- A site whose open tracking changes from send to send, such as SendGrid's `openTracking` with `enable: !recipient.optedOut`, stays, and the reason is `open tracking set at run time`.
- A site whose click tracking changes from send to send, such as SendGrid's `clickTracking` with `enable: !recipient.optedOut`, moves into the code, where Step 7 tracks no clicks. When it can't, it stays, and the reason is `click tracking set at run time`.
- A site whose emails a webhook handler acts on for the provider's click event stays, and the reason is `its clicks feed a webhook handler`: Step 7 never tracks a code send's clicks.

### A template in PostHog, when the person asks for one

The checks under "Opens the provider didn't track" come first. Before you ask the person to make the template, check its values. A value that the provider template tests or loops over, which `mapping.md` needs to be a boolean or a list, must have that type at run time: the code builds it, such as a literal or a value it computes, or checks it, such as with a schema or a parse. A type the code only declares, such as a TypeScript type or a cast, checks nothing at run time. When the value comes from request input, a file, or another service without such a check, such as `req.body`, the site stays, and the reason is `<value> is not checked to be a <boolean|list>`: the provider's template and Liquid can render a value such as `0` or `""` differently.

A template the person asks to make in PostHog moves in the template form, by its template ID, and the person makes that template: never make one yourself. Its content needs the same check, against the part of `mapping.md` on templates made in PostHog. Ask them once, for every such template, to make it in PostHog from the provider's template and give you its template ID and the address it sends from, usually the provider template's sender. PostHog makes a template transactional only once a verified sender covers its address: ask them to make it transactional now when the project has one, and otherwise once Step 4 verifies the sender. When the email carries a login code, a reset link, or another secret, ask them to mark the template sensitive, as `mapping.md` says. Ask them the same when the provider didn't track the site's clicks, or nobody knows whether it did, as the provider's `account.md` says: PostHog sends each link of a template that is not marked sensitive through its click redirect, which those links never went through. Tell them that a sensitive template keeps no copy of each sent email's body or filled-in subject. When they don't mark it, the site stays, and the reason is `click tracking off`, or `click tracking not checked` when nobody knows. The report lists both before cutover either way. For a template that must be marked sensitive, for a secret in the email or for its clicks, write `must be marked sensitive: <a secret in the email|click tracking off|click tracking not checked>` in its note under the sites table, so the report's "Before cutover" list checks it. Tell them how its placeholders change, as that part of `mapping.md` says. Quote every Liquid string with single quotes, such as `default: 'there'`: PostHog's email builder saves the template as JSON, which escapes double quotes, and the template then fails with a `TokenizationError`. A fallback or a compared value that holds a `'` keeps the template on the provider. Record each template ID with its site under the sites table, and write the address in the site's `from` column. A template without an ID stays, and the reason is `PostHog template not made yet`.

### Files

A site that sends files, which the provider calls attachments, moves only when every file can go through PostHog's send. The provider's `mapping.md` maps each file field to PostHog's, and says which of the provider's own file features keep a site. Whatever the provider, a site with files stays when:

- its language's PostHog SDK has no release that takes files. The reason is `<SDK> has no attachments yet`. Step 7's table names the SDK of each language. Read that table and the "The send" section of the language's rewrite file now, for this check only: it says how to tell whether a release takes files. The release that counts is the one Step 7 would install: the latest on the package registry, or a build the person names as the one to use.
- the list can hold more than 10 files, or the code builds it at run time and you cannot tell that it holds at most 10. The reason is `more than 10 files`.
- the email can be larger than PostHog takes: each of `html` and `text` must stay at most 5 MiB in UTF-8, and the SDK counts its files, its HTML, and its text after Base64 encoding, and counts the HTML twice when the send has no text, since PostHog makes the text from it. That total count must stay under 40 MB with room to spare, such as files of at most 25 MB in all with HTML and text of at most 1 MB. When the code reads a file or builds content whose size it doesn't bound, such as a user's upload, follow it to where it is made. The reason is `files can pass 40 MB` (or `<html or text> can pass 5 MiB` when the body itself can exceed 5 MiB in UTF-8), unless the code already refuses an email that would pass those bounds.
- a file can be empty, with no bytes: PostHog refuses an empty file, so the email would not go out. When the code builds or reads a file whose bytes it doesn't check, such as a user's upload or an export that can have no rows, follow it to where it is made. The reason is `a file can be empty`, unless the code already skips or refuses an empty file.
- the provider fetches a file from a URL or a path: PostHog fetches no file, and only takes its bytes. The reason is `the provider fetches <file>`.
- a file has no filename, or a filename whose extension PostHog refuses with `blocked_file_type`, in any case and with any dots or spaces at its end, such as `report.EXE` or `report.exe.`: PostHog refuses the whole email, so the file would stop the email from going out. It refuses `.ade`, `.adp`, `.apk`, `.app`, `.appx`, `.appxbundle`, `.asp`, `.bas`, `.bat`, `.cab`, `.cer`, `.chm`, `.cmd`, `.com`, `.cpl`, `.crt`, `.csh`, `.der`, `.diagcab`, `.diagcfg`, `.diagpkg`, `.dll`, `.dmg`, `.ex`, `.ex_`, `.exe`, `.fxp`, `.gadget`, `.hlp`, `.hta`, `.img`, `.inf`, `.ins`, `.iso`, `.isp`, `.its`, `.jar`, `.jnlp`, `.js`, `.jse`, `.ksh`, `.lib`, `.lnk`, `.mad`, `.maf`, `.mag`, `.mam`, `.maq`, `.mar`, `.mas`, `.mat`, `.mau`, `.mav`, `.maw`, `.mda`, `.mdb`, `.mde`, `.mdt`, `.mdw`, `.mdz`, `.mjs`, `.msc`, `.msh`, `.msh1`, `.msh1xml`, `.msh2`, `.msh2xml`, `.mshxml`, `.msi`, `.msix`, `.msixbundle`, `.msp`, `.mst`, `.nsh`, `.ops`, `.pcd`, `.pif`, `.plg`, `.prf`, `.prg`, `.ps1`, `.ps1xml`, `.ps2`, `.ps2xml`, `.psc1`, `.psc2`, `.reg`, `.scf`, `.scr`, `.sct`, `.shb`, `.shs`, `.sys`, `.tmp`, `.url`, `.vb`, `.vbe`, `.vbs`, `.vhd`, `.vps`, `.vsmacros`, `.vss`, `.vst`, `.vsw`, `.vxd`, `.ws`, `.wsc`, `.wsf`, `.wsh`, `.xll`, `.xnk`. A filename the code builds at run time from a user's input, whose extension it doesn't fix, counts as one that can be refused. The reason is `a file PostHog refuses: <filename or where it comes from>`.
- a file's filename, content type or content ID breaks a rule of PostHog's for email headers: PostHog refuses the whole email. A filename has at most 255 characters and no `/`, `\`, line break or other control character (`unsafe_filename`). A content type has at most 78 characters, is a type and a subtype, such as `application/pdf`, with any parameters after it, using only printable ASCII characters anywhere in the value (including inside quoted parameter values: never a tab, line break, other control character, or non-ASCII character), with only spaces around each `;` and `=`, and has no `name` or `filename` parameter, in any form, such as `name*=UTF-8''report.pdf` or `filename*0=...`, since the filename comes from its own field (`not_mime_type`). A content ID has at most 78 characters and no `<`, `>`, line break or other control character (`unsafe_content_id`). The rules hold for the value the send passes once the provider's `mapping.md` maps it: a content ID that the mapping turns into the bare ID the HTML shows, such as `<logo>` into `logo`, keeps them. A value the code builds at run time from a user's input, which it doesn't bound or clean, counts as one that breaks a rule. The reason is `a <filename, content type or content ID> PostHog refuses: <value or where it comes from>`.
- the site is not a simple send: its request has its own deadline, the code retries the send, gives it an idempotency key or a send time, as Step 7 and the provider's `mapping.md` describe each, or a check that also guards other sites decides whether it sends at all, such as an `isEmailConfigured()` that reads the provider's key from the environment before any of several sites sends. The reason is `files with a <deadline, retry, idempotency key, send time, or shared switch>`.

A content type with parameters, such as `text/calendar; charset=utf-8; method=REQUEST` for a calendar invite, keeps them: PostHog takes them as they are. Pass the content type as the old send had it, parameters included. Without its `method`, a mail app shows a calendar invite as a file, with no invitation.

A send by template ID takes no files, so a site with files never moves to a template made in PostHog, even when the person asked for one: it moves into the code, and when the person wants its template made in PostHog, it stays, and the reason is `a template in PostHog takes no files`.

Write each file of a site that moves in the `content` cell of its plan row: its filename, or where the code builds it, its content type, and the content ID the send passes when the HTML shows it inline.

For each site with files that stays, write in its note under the sites table what would let it move, so the report can tell the person: read the file in the app and pass its bytes for a URL or a path, a fixed filename or extension for a refused one, a filename, content type or content ID that keeps PostHog's header rules, a bound on the size or the count, a check that skips or refuses an empty file, the email in the code in place of a template in PostHog, the SDK release that takes files, or a send with no deadline, retry, idempotency key, send time, or shared switch.

## Write the plan file

Write `.posthog-email-migration-plan.md` at the project root with three sections. Never write an email address of a recipient into it. A `from` address is fine.

A phase checklist, in this order. Tick `preflight` with what Step 2 recorded, and `inventory` once the file is written. Later steps tick the rest.

```
- [x] preflight — api: <on|not confirmed> — tier: <fits|too low|not checked>
- [x] inventory — <sites found> sites, <sites that stay> stay on the provider
- [ ] sender
- [ ] suppressions
- [ ] key
- [ ] rewrite
- [ ] verify
```

When the run created a full-access provider key, as `account.md` says, add a line under the checklist: `full-access key — created: <variable name>`. Step 5 adds whether the person deleted it.

A sites table, one row per site, in source tree order:

```
| site | file | line | language | sends | content | from | moves | reason |
```

`moves` is `yes` or `no`. `reason` is empty when the site moves.

Under the table, for each `template` site that moves, note its provider template's ID or name, whether it moves into the code or to a template made in PostHog, and where its content is: the person's copy, or the temporary file of the API answer. For a template made in PostHog, add its template ID, and `must be marked sensitive: <reason>` when Step 3 says it must be. For any site that moves with opens off, note `opens off: <reason>`, as Step 3 says under "Opens the provider didn't track". For each site that stays because it relies on the provider's suppression list, note what would let it move, as Step 3 says after the sender check. For each site that stays because of its files, note what would let it move, as Step 3 says under "Files".

In any step, when the provider's `mapping.md` or `account.md`, or a rewrite file, says to note something for the report's "Before cutover" list, write it under the table as a note that starts with `before cutover:`, such as `before cutover: enable ext-curl where the app runs`. When a later step undoes what a note is about, such as an SDK install that Step 7 undoes under "Set up the SDK", it deletes the note. Step 9 lists each note left.

A list of the other provider calls, each with its file, line, and what it does, and a list of the webhook handlers, each with its file, line, the events it handles, and how it finds the send.
