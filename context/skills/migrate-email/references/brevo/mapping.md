# Brevo to PostHog mapping

This file decides, field by field, whether PostHog can send a Brevo call site. A site moves only when every field it sets moves. Otherwise it stays on Brevo, and the reason names the first field or feature that keeps it there. `api.md` has the PostHog side in full, and the rewrite file for the site's language, which Step 7 names, has PostHog's names in that language.

PostHog fields are written in their Node.js names here, such as `replyTo`. Use the name the rewrite file gives for the site's language, such as `reply_to` in Python. Brevo fields are written in their HTTP names, such as `htmlContent`: `sdk-reference.md` gives them in each SDK.

## Fields

| Brevo | PostHog | A site stays on Brevo when |
|---|---|---|
| `sender` `{ email, name }` | `from` | Never. It becomes `'Name <email>'`, with the name in double quotes when it holds a comma, a quote, or another special character. It needs a verified sender (Step 4) |
| `sender` `{ id }` | none | Always: the code names a sender saved in Brevo, not an address |
| `sender` with a `name` and no `email` or `id` | none | Always: the address comes from Brevo, not the code |
| `to` | `to` | It holds more than one entry. A list with one entry moves as that entry's address: note in the plan row when the entry carries a name, because the To line loses it |
| `subject` | `subject` | Never |
| `htmlContent`, `textContent` | `html`, `text` | Never, when the content holds no `{{` or `{%`. Content the code doesn't hold in full, such as content read from a database, a file, a CMS, or a caller, counts as content that can hold them. With `params`, see the next row. Without `params`, content that holds them or can hold them moves only as "Templates" says |
| `params` on a send with its own `htmlContent` or `textContent` | none: the code renders the content and the `subject` with `params` before the send | A part of the content keeps it, as "Templates" says. Brevo filled its template language, such as `{{ params.NAME }}`, into the send's own content. The code renders it with the same rules, and sends the result |
| `templateId` with `params` | the template's email, brought into the code and rendered with `params`, sent as `subject` and `html`. A template made in PostHog, by its `templateId` with `templateData`, only when the person asks for one | See "Templates" |
| `cc`, `bcc` | none | Always. PostHog's send doesn't take it yet |
| `replyTo` | `replyTo` | It carries a `name` |
| `contactPixelTrackingConsent`, set to `true` or `false`, on a `to`, `cc`, or `bcc` entry | none | Always, `false` included: with per-contact tracking consent on, `false` makes Brevo count the recipient's opens and clicks without tying them to the recipient, and PostHog ties a moved send's events to the person it names |
| `removeTrackingPixel: true` on the `to` entry | `tracking` with `opens` off, as Step 7 says | When it changes from send to send, as Step 3 says under "Opens the provider didn't track". Brevo sent the email with no open pixel, so the site moves with opens off, as Step 3 says there, unless "Tracking" below keeps it |
| Open and click tracking, which the send leaves to the account | `tracking` with `opens` off when Brevo didn't track opens or nobody knows, as "Tracking" says | Brevo tied its opens to no recipient or tracked them by consent, or nobody can tell whether it did. See "Tracking" below |
| `attachment` | `attachments` | Step 3 says under "Files", or a file has a `url`: Brevo fetches it, and PostHog fetches no file. See "Attachments" |
| `headers` with `idempotencyKey` (or `IdempotencyKey`) only | `idempotencyKey` | The key can hold anything but visible ASCII characters, such as a space, or be longer than 255 characters. PostHog takes 1 to 255 visible ASCII characters. A key built from a value whose length or characters the code doesn't bound, such as a URL or text from a caller, counts as one that can. The report names that value, so the person can bound the key, such as by hashing that part, and move the site. Brevo keeps a key for 15 minutes, and PostHog keeps it for at least 7 days from the first request (for a scheduled email, 7 days from its scheduled time): within 7 days of the first request is the safe replay window, during which PostHog sends nothing new and answers the first send for the same email or refuses another email with `idempotency_key_reused`, and a later send with the same key is not guaranteed to send again. A key the code can send again for another email or more than 15 minutes after its first use, such as one built only from a user id and the email's kind, keeps the site too: Brevo sent a new email after 15 minutes, and PostHog wouldn't |
| `headers`, any other header | none | Always: no PostHog SDK takes headers yet |
| `tags` | none | Always: no PostHog SDK takes tags yet |
| `scheduledAt` | none | Always. These files don't map it to PostHog's scheduled time yet |
| `batchId` | none | Always. PostHog's send doesn't take it yet |
| `messageVersions` | none | Always: it sends several emails in one call |

A Brevo send without an idempotency key moves without one.

**Tracking.** Step 7 sets PostHog's `tracking` from the plan, as it says under "Sensitive emails and tracking", and never writes the deprecated `captureEngagement` field. Brevo tracks a transactional send's opens and clicks per recipient, unless an account setting changes that. Ask the person for those settings once, as `account.md` says under "Tracking settings", and work out what Brevo did for each site that sets no `contactPixelTrackingConsent`, `removeTrackingPixel: true` included:

- Anonymous tracking on: the site stays, and the reason is `account tracking anonymized`. Brevo counted opens without tying them to a recipient, and PostHog ties a moved send's events to the person it names.
- Per-contact tracking consent on: the site stays, and the reason is `per-contact tracking consent on`. Brevo tracked a recipient's opens only as their consent said, and PostHog's send takes no consent.
- The person can't say whether anonymous tracking or per-contact tracking consent is on: the site stays, and the reason is `account tracking not checked`.
- These three keep the site even when Brevo's open tracking was off: each setting limits, or might limit, how the account's tracking is tied to a recipient. Opens off doesn't cover that, since PostHog still ties a moved send's other events to the person it names.
- Otherwise, opens follow Step 3 under "Opens the provider didn't track". Brevo turned off open tracking for the account, the send sets `removeTrackingPixel: true`, or the person can't say whether Brevo turned it off: the site moves with opens off. Open tracking on: Brevo tracked opens per recipient, and the site moves with nothing to note. Never ask the person whether PostHog may add its pixel.
- Clicks: Step 7 marks every code send sensitive and never turns `clicks` on, so PostHog counts no clicks for a code send. When Brevo tracked a moved site's clicks, or nobody knows whether it did, note in the plan row that PostHog counts no clicks for it, unless it moves to a template made in PostHog that is not marked sensitive. When Brevo didn't track them, or nobody knows, a site that moves to a template made in PostHog follows Step 3 under "A template in PostHog".

## Calls

| Brevo call | A site stays on Brevo when |
|---|---|
| `transactionalEmails.sendTransacEmail`, `TransactionalEmailsApi.sendTransacEmail`, `send_transac_email`, `SendTransacEmail`, `SendTransacEmailAsync`, `POST /v3/smtp/email` | A field above keeps it |
| A send with `messageVersions`, or with more than one entry in `to` | Always |
| A loop that sends one email per address | Never for the call itself: each call is one send. Keep the loop |
| SMTP through `smtp-relay.brevo.com` | Always. PostHog has no SMTP relay |
| A framework mailer (Django Anymail, Symfony Mailer, Swoosh), or a delivery method the app registers with Rails ActionMailer that sends through Brevo | Always. PostHog has no mailer driver |
| A send in a language without a PostHog SDK that sends email, such as Java or Kotlin | Always. Step 7 lists the languages PostHog's SDKs cover |

## Code around the send

Brevo's guides show the Node.js, Python, and PHP SDKs throwing on an API error. `sdk-reference.md` names each error the docs describe, and says to read the installed package for the rest. The rewrite file says under "The answer" how PostHog's SDK reports an error in its language. Keep the site failing the same way it did, as the Rewrite section says.

| Code | A site stays on Brevo when |
|---|---|
| A `catch`, `except`, or `rescue` that reads the error's status, such as `err.statusCode`, `e.status_code`, `e.status`, `getCode()`, `code`, or `ErrorCode` | Never, but for a branch on a status of `0`, as below. A check of `400` or `422` reads PostHog's error name `validation_error`, and a check of any other status reads PostHog's status code. Brevo's docs don't say which failures an SDK reports with status `0`: read the installed SDK for them, and name the file you read in the plan row. When they are every network failure, the branch reads PostHog's error code `network_error`, as the Rewrite section says for its language, unless a row below keeps the site. When they are only some network failures, such as a TLS failure alone, the site stays, `catches one kind of network failure`, as Step 7 says. When the installed SDK doesn't settle it, the site stays, and the reason is `branches on status 0` |
| A branch on a Brevo error class, such as `Brevo.NotFoundError` or `Brevo.BadRequestError` | Never. `BadRequestError` (400) and `UnprocessableEntityError` (422) become a branch on PostHog's error name `validation_error`. The others become a branch on PostHog's status code: `UnauthorizedError` 401, `ForbiddenError` 403, `NotFoundError` 404. A branch on `TooManyRequestsError` (429) goes, as Step 7 says for the provider's rate limit. A check of an SDK's base error, such as `BrevoError` or `HttpError`, follows the Node.js bullet under "Errors" in the Rewrite section |
| A branch on `BrevoTimeoutError` | Always: it tells a timeout from other network failures, so the site stays, `catches one kind of network failure`, as Step 7 says |
| A `catch`, `except`, or `rescue` on a Brevo SDK's error, a base class such as `BrevoError` or `BrevoException` included, that does anything but throw the error again unchanged, such as going on after it, or throwing the app's own error in its place | Read the installed SDK for which network failures, if any, come in as that error, and name the file you read in the plan row. None of them, or every one: the site moves, as the Rewrite section says for its language. Only some, such as a timeout or a TLS failure alone: the site stays, `catches one kind of network failure`, as Step 7 says. When the installed SDK doesn't settle it, the site stays, and the reason is `network failures of the Brevo SDK not checked`. A handler that handles only one status, or one subclass such as `NotFoundError`, and throws every other error again unchanged doesn't count: it moves, as the Rewrite section says. A catch of a base class, such as `BrevoError`, `BrevoException`, `ApiError`, or `ApiException`, counts when it acts on every error it catches, such as logging and going on. One that handles one status, such as `except ApiException as e: if e.status == 404: ... else: raise`, and throws the rest again unchanged is the one-status case, and moves |
| A send the code can cancel, such as a request with a `signal` a caller passes in or an `AbortController` it aborts, on a `fetch` or axios request or as `abortSignal` in the request options of `@getbrevo/brevo` 4.x and later, or a Go `context` or .NET cancellation token that a caller can cancel | Unless the PostHog send in that language takes the same cancellation, as Go's `Send(ctx, ...)` and .NET's `SendAsync(..., cancellationToken)` do: pass it there. Otherwise always, as in Node.js, whose send takes no signal: an email the old code cancelled would go out. A fixed deadline, such as `AbortSignal.timeout(...)`, moves as "HTTP" under "Rewrite" says |
| A read of the response headers of a Brevo send, on its error or its response, such as `err.rawResponse.headers` in `@getbrevo/brevo`, `e.headers` in `brevo-python`, the headers of an HTTP response an SDK answers next to its result, or those of a raw HTTP response | When it reads anything but the retry delay of a refused send, the `x-sib-ratelimit-reset` header of a `429`, or a `Retry-After` header: PostHog's answer carries no headers, and its error carries only the retry delay. The reason is `reads the headers of a Brevo answer`. The retry delay moves as "The retry delay" says |
| A Python or PHP send that the Brevo SDK itself runs on a thread or a promise, whose answer the code reads only after it has gone on with other work, not with `await` | Always: PostHog's synchronous send answers only when it is done, so the site stays, and the reason is `sends without waiting for the answer`. A send the app puts on its own thread or executor, or whose thread or promise it waits on at once, moves as a synchronous send does, with the PostHog send in its place. An `async` Python site that awaits the send follows Step 7 |
| A branch on Brevo's error `code` or `message` text, such as `invalid_parameter` | Always |
| A check of an HTTP status, such as `res.ok`, `res.status`, or Go's `resp.StatusCode` | Never. Read PostHog's error instead, as the Rewrite section says |
| The `messageId` stored for a webhook or a status read | Always, when a webhook handler or a status read uses it |
| The `messageId` logged or stored for the app's own use | Never for a log line. Use PostHog's message id. A suppressed send has none: when the code after the send uses the id for more than a log line, such as returning it to its callers or storing it, the site stays, and the reason is `uses the message id of a suppressed send`, unless its callers already handle a send without an id |

## Attachments

Brevo's `attachment` is a list of files. Each has a `name`, its filename, and either `content`, the file's bytes in Base64, or `url`, an absolute URL that Brevo fetches. Brevo requires `name` with `content`. Its send takes no content type, content ID, or disposition for a file. Brevo's API reference, under "Send a transactional email", says so. Step 3 decides under "Files" whether a site with files moves. Each file of a site that moves keeps its fields, under the PostHog SDK's names, as its rewrite file gives them:

| Brevo | PostHog |
|---|---|
| `name` | The filename |
| `content`, the file's bytes in Base64 | The content, as the same bytes: decode the Base64 and pass the bytes, which every PostHog SDK takes, as its rewrite file says. Where the code encodes bytes it already holds, such as `buf.toString('base64')`, pass those bytes instead. A Base64 string can hold line breaks, such as the output of Python's `base64.encodebytes`, which some PostHog SDKs refuse as a string, and the decoded bytes are the same either way. Where the code hands a Brevo SDK something other than a Base64 string, such as a byte array, read the installed SDK in the app's dependencies, such as `node_modules`, the virtualenv, `vendor`, the bundle, or the Go module cache, to see what the SDK sends for it. Name the file you read in the plan row. When that file doesn't settle which bytes Brevo got, the site stays, and the reason is `file content not checked` |
| None: Brevo takes no content type | The content type of the filename's extension, such as `application/pdf` for `.pdf`, `image/png` for `.png`, or `text/calendar` for `.ics`, with no parameters. Take the type from a common extension table, such as the `mime-db` database, which also gives the `x-` types in common use, such as `application/x-tar` for `.tar`. A file without an extension, or with one the table doesn't know, which moves only as the extension rule below says, gets `application/octet-stream`. Brevo's reference doesn't say which content type it sends: note the one you set in the plan row |
| None: Brevo takes no content ID | None. Brevo's send can't show a file inline, so every file stays an attachment, as it was |
| `url`, a file Brevo fetches | None: the site stays, as Step 3 says, and the report says to read the file in the app and pass its bytes |

- Brevo's reference lists the extensions it supports: `xlsx`, `xls`, `ods`, `docx`, `docm`, `doc`, `csv`, `pdf`, `txt`, `gif`, `jpg`, `jpeg`, `png`, `tif`, `tiff`, `rtf`, `bmp`, `cgm`, `css`, `shtml`, `html`, `htm`, `zip`, `xml`, `ppt`, `pptx`, `tar`, `ez`, `ics`, `mobi`, `msg`, `pub`, `eps`, `odt`, `mp3`, `m4a`, `m4v`, `wma`, `ogg`, `flac`, `wav`, `aif`, `aifc`, `aiff`, `mp4`, `mov`, `avi`, `mkv`, `mpeg`, `mpg`, `wmv`, `pkpass`, and `xlsm`. PostHog takes each of them. A filename whose extension the code fixes to one not on this list, such as `` `report-${date}.json` ``, or a filename the code builds with no extension, such as `invoice` or `` `invoice-${order.id}` `` with an integer id, may never have gone out through Brevo: the site stays, and the reason is `Brevo doesn't list <extension or no extension>`, unless the person confirms, from Brevo's logs or an email the site sent, that its emails go out with the file. A yes moves the site, and its plan row notes it. A filename whose extension the code doesn't fix, such as an upload's own name, keeps the site, and the reason is `file extension not fixed`. A person's confirmation doesn't move it: one email shows one extension only.
- A send with `templateId` whose template uses Brevo's old template language ignores `attachment`, as the reference says, so its emails went out without the files. A template that reads `{{ params.… }}` uses the new language. Otherwise, ask the person which language the template uses when you ask for its content. For an old-language template, the moved send leaves the files out, as Brevo did, and the plan row notes it. When nobody can tell, the site stays, and the reason is `template language not checked`.
- Brevo's reference names no limit on a file's size or on the number of files. Step 3's limits, which are PostHog's, decide.

## Templates

A template site moves by bringing the template into the code, as `template-to-code.md` says. The check needs the template's content, because the code has only its id. `account.md` says how to get it. The code renders the template's HTML and subject with the site's `params`, and the send sets the rendered `subject` and `html`.

Brevo sends only with an active template. A template whose `isActive` is `false`, or that the dashboard lists as inactive, is one the account turned off, and the site's sends with it never went out. Its site stays, and the reason is `its template is inactive at Brevo`, unless the person explicitly agrees that PostHog sends that email. When nobody can tell whether a template is active, its site stays the same way, and the reason is `template status not checked`. Ask once, naming each such template. A yes moves the site, and its plan row notes that the person agreed to send the template.

A send with its own `htmlContent` or `textContent` and `params` moves the same way: the code renders that content with `params` under the table below, and sends the result. The docs don't say whether Brevo rendered such a send's `subject`. A subject without `{{` or `{%` is the same either way. A subject with them moves only when the person confirms, from an email the site sent, that the subject showed the values. Otherwise the site stays, and the reason is `subject rendering not checked`.

A send with its own content and no `params` whose `htmlContent`, `textContent`, or `subject` holds `{{` or `{%`, such as `{{ contact.FIRSTNAME }}` or `{{ unsubscribe }}`, or can hold them because the code doesn't hold it in full, is one the docs don't cover: Brevo may have filled it in or sent it as written. It moves only when the person confirms, from an email the site sent, which one Brevo did. When Brevo filled it in, the code renders it under the table below with no values, and every placeholder rule holds: for content the code doesn't hold in full, the person also confirms which placeholders it can hold, and each must pass. When Brevo sent it as written, it moves as it is. Otherwise the site stays, and the reason is `content rendering not checked`.

Brevo's template language works like Django's templates. In the code:

| Brevo | In the code |
|---|---|
| `{{ params.name }}` | The value, escaped. A missing value and `null` render as nothing. A string renders as it is. A number renders as the app's JSON encoder wrote it into `params`, such as `40` or `40.5`: the docs don't say how Brevo writes one, so note it in the plan row. A boolean, a list, or an object written out keeps the template: the docs don't say how Brevo writes them |
| `{{ params.user.first_name }}`, `{{ params.items.0.name }}` | The nested value, or the list entry at that position from 0, escaped. A missing step of the path renders as nothing |
| `{{ params.name\|safe }}`, and every value inside `{% autoescape off %}…{% endautoescape %}` | The value as it is, unescaped, under the rule of `template-to-code.md` |
| `{{ params.name\|escape }}` | The value, escaped once |
| `{{ params.name\|default:"there" }}` | The value, escaped, or `there` when Brevo's truth test below finds the value false: missing, `null`, `""`, `0`, `false`, an empty list, or an empty object |
| `{{ params.name\|default_if_none:"there" }}` | The value, escaped, or `there` only when it is missing or `null`. `""` stays `""` |
| `\|upper`, `\|lower` | The value as text, in upper or lower case, letter by letter in Unicode |
| `\|floatformat:N` | The number with N decimals when N is above 0. With `0`, a negative N, or no N: a whole number with no decimals, and any other number with as many decimals as N without its sign, or 1 with no N. The docs say it takes numbers only, so a value that is not always a number keeps the template. They don't say how a value exactly halfway rounds: when the code can pass one, such as `2.5`, note it in the plan row |
| `\|length` | The number of characters in a string, of entries in a list or an object, and `0` for anything else |
| `\|time_parse:"…"`, `\|time_parse_rfc3339` | The string read as a time, with the layout written as Go writes its reference time `Monday January 2 15:04:05 -0700 MST 2006`, English names, and UTC when the string names no zone. Parts the layout leaves out are 0 |
| `\|date:"…"` on a parsed time | The time written with the same kind of layout, in English, with the language's date formatting. The tokens are `2006` `06` `January` `Jan` `01` `1` `02` `2` `_2` `Monday` `Mon` `15` `03` `3` `04` `4` `05` `5` `PM` `pm` `-0700` `-07:00` `MST`. Any other token keeps the template |
| `{{ time_now }}` with `date` | The send time, in the time zone set in the Brevo account, or UTC when none is set: ask the person for it once. A time written without `date` keeps the template |
| `{% if a %}…{% elif b %}…{% else %}…{% endif %}` | A branch that tests each value for Brevo's truth, in order |
| `not`, `and`, `or`, and parentheses in a condition | The same test written out: `not` binds tightest, then `and`, then `or`, and parentheses group as written |
| `==`, `!=` | Two numbers equal by value, so `3` equals `3.0`. Any other two values equal only when they have the same type and value, so `"3"` doesn't equal `3`, and a string compares with its case. Brevo's docs warn that a test on a number with decimals may not give the right result: a `==` or `!=` on a value that can be one keeps the template |
| `>`, `<`, `>=`, `<=` | A comparison of numbers, after turning a string of a number, such as `"10"`, into that number. A side that can be anything else keeps the template: the docs don't say how Brevo compares it |
| `"x" in params.name` | Whether the string holds `x`, or the list holds an entry equal to `x` as `==` says. On an object, it keeps the template |
| `{% for item in params.items %}…{% endfor %}`, with `reversed` or `limit:N` | A loop over the list, in order, backwards, or over its first N entries. Inside it, `item` is the entry, and `params.name` still reads the send's value. A `for` over a value that can be anything but a list, `null`, or missing keeps the template: the docs describe lists only |
| `{% else %}` or `{% empty %}` before `{% endfor %}` | What shows when the list is empty, missing, or `null` |
| `forloop.Counter`, `forloop.Counter0`, `forloop.Revcounter`, `forloop.Revcounter0`, `forloop.First`, `forloop.Last`, `forloop.Parentloop` | The entry's position from 1 or from 0, how many entries are left counting this one or not, whether it is the first or the last, and the same values for the loop around this one. With `limit`, `Revcounter`, `Revcounter0`, and `Last` keep the template: the docs don't say whether they count the whole list |
| `{{ contact.ATTRIBUTE }}` | The value the app keeps for that attribute, only as the bullet below says. Otherwise it keeps the template |
| The template's `subject` | The send's `subject`, rendered with the same rules and no escaping |
| The template's `sender` | The send's `from`, as `'Name <email>'`, as the "Fields" table says for `sender` |
| The template's `replyTo` | The send's `replyTo` |
| The template's `toField` | Nothing: PostHog's `to` takes one address, and the To line loses the name the field set. Note it in the plan row |

Write the `\|` above as a plain `|`. The table escapes it.

- Brevo's truth: `false`, a missing value, `null`, `""`, `0`, `0.0`, an empty list, and an empty object are false. Everything else is true, including `"0"`, `"false"`, and `" "`. Write that test out in the code, as `template-to-code.md` says.
- `{{ contact.ATTRIBUTE }}` reads the contact saved in Brevo for the recipient. It moves only when the person names the value of the app that the attribute is copied from, and the site already holds that value for the same recipient, such as `FIRSTNAME` from the user record the site sends to. `{{ contact.EMAIL }}` is the site's `to` address. The code passes that value as a variable, and the plan row notes that the email now shows the app's value: a recipient that had no contact in Brevo, or an older copy of the value, got something else before. Otherwise the template stays, and the reason is `reads Brevo contact attribute <ATTRIBUTE>`.
- Any other filter or tag keeps the template on Brevo, such as `|slice`, whose docs don't agree with their own examples, `|urlencode`, `|escapejs`, `|aes_256`, the `hash_` filters, `{% for key, value in … %}`, `{% cycle %}`, `{% firstof %}`, `{% ifchanged %}`, `{% now %}`, `{% filter %}`, and `{% include %}`. So does `{{ feed.… }}`, a coupon code, and every link Brevo fills from its account: `{{ mirror }}`, `{{ unsubscribe }}`, `{{ update_profile }}`, `{{ revoke_open_pixel_tracking }}`, and `{{ doubleoptin }}`.
- A template in Brevo's old template language reads no `params`. When its placeholders are not `{{ … }}` and `{% … %}`, it stays.
- A Brevo template has no plain text part of its own and no separate preview text: a preheader is part of its HTML. Brevo's template API takes no text content and has no setting that turns a text part off, and Brevo's help center says Brevo makes a plain text version of HTML emails itself. So `template-to-code.md`'s check for a template sent with no text part doesn't keep a Brevo template: the send has `html` only, and PostHog makes the text part from the HTML. A React Email component renders its own text part instead, as `template-to-code.md` says. A send with its own `textContent` and no `templateId` sends it as `text`. The docs don't say whether Brevo escaped values in a text part or a subject: the code never does, as `template-to-code.md` says.
- A template's `tag` is not carried over. When the template has a tag and a webhook handler reads `tags` back, the site stays. When it has a tag and no handler reads it, note in the plan row that the tag is lost.
- A Brevo template can carry its own attachment, added in its advanced options, which Brevo's reference describes as a URL Brevo fetches (`attachmentUrl`). The send doesn't name it, and `account.md` says how to find it. A template with an attachment keeps the site on Brevo, as Step 3 says under "Files" for a file the provider fetches, and the reason is `the provider fetches the template's attachment`. The report says to keep the file in the app and pass its bytes.
- A template whose `sender` has an `id` and no `email` stays, as the "Fields" table says for `sender`.
- Brevo applies the template's sender and subject unless the send sets its own, so a site's `sender` and `subject` next to `templateId` win over the template's. The docs don't say how Brevo treated a site's subject that holds `{{` or `{%`: such a subject keeps the site. The docs don't say whether a site's `replyTo` wins over the template's: the site moves only when the template has no reply-to address, or the site's is the same in every send as the template's. Brevo ignores a site's `htmlContent` and `textContent` next to `templateId`, so the send drops them.
- Images uploaded to Brevo have URLs on `img.mailinblue.com`, or on another host with `brevo`, `sendinblue`, or `mailinblue` in its name. Keep them, and list them, as `template-to-code.md` says.
- A template site follows "Tracking" like any other site.

### Templates made in PostHog

Only for a template the person asks to make in PostHog, as Step 3 says. The person makes it from the Brevo template and gives you its template ID, and makes it transactional once a verified sender covers its address, as Step 3 says. Until they give the ID, the site stays on Brevo.

An email that carries a login code, a reset link, or another secret needs its PostHog template marked sensitive: PostHog then keeps no copy of each sent email's body or filled-in subject, and sends its links as they are, without its click redirect. Templates are not sensitive by default.

Brevo's template language becomes Liquid in the PostHog template. Values move from `params` to `variables`, and each name keeps its case:

| Brevo | PostHog |
|---|---|
| `{{ params.name }}` | `{{ variables.name }}` |
| `{{ params.user.first_name }}` | `{{ variables.user.first_name }}` |
| `{{ params.items.0.name }}` | `{{ variables.items[0].name }}` |
| `{% if params.paid %}…{% elif params.due %}…{% else %}…{% endif %}`, when `paid` and `due` are booleans | `{% if variables.paid %}…{% elsif variables.due %}…{% else %}…{% endif %}` |
| `{% if not params.paid %}…{% endif %}`, when `paid` is a boolean | `{% unless variables.paid %}…{% endunless %}` |
| `{% if params.plan == "pro" %}`, and `!=` the same way | `{% if variables.plan == 'pro' %}`, with the string in single quotes |
| `>`, `<`, `>=`, `<=` in a condition, when both sides are always numbers | the same |
| `and` or `or` in a condition, when it uses only one of the two, and each side is a comparison or a value that is always a boolean, `null`, or missing | the same |
| `{% for item in params.items %}{{ item.name }}{% endfor %}`, when `items` is a list | `{% for item in variables.items %}{{ item.name }}{% endfor %}` |
| `{% for item in params.items reversed %}`, when `items` is a list | `{% for item in variables.items reversed %}` |
| `{{ forloop.Counter }}`, `{{ forloop.Counter0 }}` | `{{ forloop.index }}`, `{{ forloop.index0 }}` |
| `{% if forloop.First %}`, `{% if forloop.Last %}` | `{% if forloop.first %}`, `{% if forloop.last %}` |
| `{{ params.name\|default:"there" }}`, when `name` is always a string, `null`, or missing | `{{ variables.name \| default: 'there' }}` |
| `{{ params.name\|upper }}`, `{{ params.name\|lower }}` | `{{ variables.name \| upcase }}`, `{{ variables.name \| downcase }}` |
| The template's subject | The PostHog template's subject, with the same conversions |
| The template's sender and reply-to address | The PostHog template's sender and reply-to address |

Write the `\|` above as a plain `|`. The table escapes it.

- Brevo's `if` treats `0`, an empty string, an empty list, and an empty object as false, and Liquid treats them as true. Read what the site sends for each value that a condition tests on its own: after `if`, `elif`, or `if not`, or on one side of `and` or `or`, such as `count` in `{% if params.count and params.paid %}`. A value that is not always a boolean, `null`, or missing keeps the template on Brevo.
- Brevo's `for` also walks the keys of an object. A `for` over a value that is not always a list keeps the template on Brevo.
- Brevo compares with `>`, `<`, `>=`, and `<=` as numbers, and turns a string such as `"10"` into a number first. Liquid compares two strings by their characters. A comparison whose sides are not always numbers keeps the template on Brevo.
- Brevo takes parentheses in a condition. Liquid takes none, and checks `and` and `or` from right to left, so a condition that mixes them can group differently. A condition that mixes `and` and `or`, or uses parentheses, keeps the template on Brevo. So does `not` anywhere but at the start of `{% if not … %}`, such as `{% elif not … %}` or `not` next to `and` or `or`.
- Any other tag, such as `{% empty %}`, `{% set %}`, `{% with %}`, or `{% include %}`, keeps the template on Brevo.
- `{{ contact.ATTRIBUTE }}` reads a contact saved in Brevo. A PostHog send has no contact to read, so a template that uses it stays on Brevo. So does a template with `{{ feed.… }}`, `{{ time_now }}`, `{{ mirror }}`, `{{ unsubscribe }}`, `{{ update_profile }}`, `{{ revoke_open_pixel_tracking }}`, or `{{ doubleoptin }}`, and a template whose `toField` reads a contact attribute.
- Any other filter, such as `|safe`, `|date`, `|floatformat`, `|capfirst`, `|title`, `|truncatechars`, `|lang_format`, `|time_parse`, `|base64_encode`, or `|aes_256`, keeps the template on Brevo. So does a condition with `in`, and `forloop.Revcounter`.
- PostHog's Liquid escapes HTML in a value. When the code passes a value that holds HTML markup, such as a block of rendered rows, the template stays on Brevo.
- Brevo's `default` replaces every value its `if` treats as false, such as `0`. Liquid's `default` doesn't replace `0`. A `default` on a value that is not always a string, `null`, or missing keeps the template on Brevo.
- A Brevo template has no plain text part. The PostHog template takes its HTML, and no text the person didn't write.
- The bullets above on the old template language, the template's tag, and its attachment hold for a template made in PostHog too.
- A site that sends `attachment` doesn't move to a template made in PostHog, since the template form takes no files, as Step 7 says. When the person asked for one for such a site, ask them once whether it moves into the code instead, as "Templates" says, or stays. When it stays, the reason is `a template made in PostHog takes no files`. A site on an old-language template, whose files Brevo ignored, as "Attachments" says, sends none, so it can move to a template made in PostHog.
- The PostHog template carries its own sender, reply-to address, and subject. A site that sets `sender`, `replyTo`, or `subject` next to `templateId` moves only when the value is the same in every send, and the person puts it into the PostHog template. Otherwise it stays.
- A template site follows "Tracking" like any other site.

## Webhooks

A Brevo webhook stops getting events for a site that moves. PostHog records the events of a moved send on the person it names with `distinctId`, when the project's **Capture email engagement events** setting is on and the send's tracking doesn't turn engagement off, as Step 7 says under "Sensitive emails and tracking":

| Brevo event | PostHog event |
|---|---|
| `request` | `$workflows_email_sent` |
| `delivered` | `$workflows_email_delivered` |
| `hard_bounce` | `$workflows_email_bounced` |
| `spam` | `$workflows_email_blocked` |
| `opened` | `$workflows_email_opened` |
| `unique_opened` | `$workflows_email_opened`, which PostHog can record for every opening, while `unique_opened` came only for the first. For a handler of `unique_opened`, the report says it keeps only the first `$workflows_email_opened` of each `send` |
| `click` | `$workflows_email_link_clicked`, only when PostHog tracks the email's clicks, as the table in Step 7 under "Sensitive emails and tracking" says. Step 7 marks every code send sensitive and never turns `clicks` on, so its links go out as they are, and PostHog counts no clicks |
| `blocked`, `invalid_email` | none. PostHog refuses the send instead, such as with `recipient_suppressed` |
| `soft_bounce`, `deferred`, `unsubscribed`, `proxy_open`, `unique_proxy_open` | none |

PostHog's events carry no Brevo `message-id`, no `tags`, and no `X-Mailin-custom`. A site whose events a handler matches by message id, by a tag, or by `X-Mailin-custom` stays on Brevo. For every other handler, such as one that matches by the recipient's address, the report tells the person which events it handles, which PostHog events take their place, and that a webhook destination in PostHog (Data pipelines, then Destinations) can post them to an endpoint. The handler itself keeps working for the sites that stay. Never change it.

A site whose emails a handler acts on for an event that has no PostHog event in the table, such as `soft_bounce` or `deferred`, stays, and the reason is `its <event> events feed a webhook handler`. A site whose emails a `click` handler acts on stays, and the reason is `its clicks feed a webhook handler`, as Step 3 says under "Opens the provider didn't track".

## Calls that change the blocked list

Step 3 and Step 5 say what to do with each of these calls. They are not sends, and they stay on Brevo. Each one goes by its name in every SDK's casing, as `sdk-reference.md` says, such as `block_new_domain` or `BlockNewDomain`, and a name with an `Async` ending, such as `BlockNewDomainAsync`, counts too. Match the names without regard to case or separators.

Calls that add to the list:

- `smtpBlacklistSender` on a contact create or update blocks the address for the senders it names.
- `POST /v3/smtp/blockedDomains`, which the SDKs name `blockNewDomain`, `block_new_domain`, or `BlockNewDomain`, blocks every address on a domain. PostHog's list takes no domain, as `account.md` says under "Blocked domains".

Calls that remove from it:

- `DELETE /v3/smtp/blockedContacts/{email}`, which the SDKs name `unblockOrResubscribeATransactionalContact`, `smtpBlockedContactsEmailDelete`, or `smtp_blocked_contacts_email_delete`, takes an address off Brevo's list.
- `POST /v3/smtp/deleteHardbounces`, `deleteHardbounces` in Brevo's API reference, removes the hard bounces of one `contactEmail`, or of every address in a date range when it names none, or of every address when it names neither.
- `DELETE /v3/smtp/blockedDomains/{domain}` unblocks a domain. PostHog's list holds no domain, so this call adds no "After cutover" item.

## Rewrite

How a site that moves is written with PostHog's SDK. Step 7 says when to use each part, and the rewrite file for the site's language has the client and the send.

**The PostHog client.** Set `migratedFrom: 'brevo'` on the client that Step 7 configures, when its client options take it.

**The call.** The Brevo send becomes one PostHog send. Build its fields from the message the site built:

- Node.js `sendTransacEmail({...})`, or a `SendSmtpEmail` whose properties the code sets: its fields.
- Python `send_transac_email(...)` keyword arguments, or `SendSmtpEmail(...)`: the same fields.
- PHP `new SendTransacEmailRequest([...])`, or a `SendSmtpEmail` and its setters: the same fields.
- Any other SDK's message object, such as a `SendSmtpEmail` in Ruby, Go, or .NET under the SDK's own module: the same fields, as the installed package names them.
- A raw HTTP body: the same fields.

**The fields.**

- `sender: { email: 'hello@mail.example.com', name: 'Example' }` becomes `from: 'Example <hello@mail.example.com>'`. A name with a comma, a quote, or another special character goes in double quotes, such as `'"Example, Inc." <hello@mail.example.com>'`, with each `\` and `"` in the name escaped with a `\`, so the address reads `"Jane \"JJ\" Doe" <hello@mail.example.com>`. A `sender` without a name becomes the bare address.
- `to: [{ email, name }]` becomes `to: email`. When a helper takes a list of recipients and every caller passes one address, change the parameter to one address and update the callers. Never send one email per address in a loop.
- `replyTo: { email }` becomes `replyTo: email`.
- `htmlContent` becomes `html`, and `textContent` becomes `text`. With `params`, they are the content the code rendered, as "Templates" says, and the send has no `params`.
- `headers: { idempotencyKey: key }` becomes `idempotencyKey: key`.
- `attachment` becomes `attachments`, each file rewritten as "Attachments" says.
- `tracking` turns `opens` off when the site's plan note says `opens off`, as "Tracking" and Step 7 say.
- A send with rendered content gets a `templateKey`, as Step 7 says.

**Templates brought into the code.** The site renders the email from `params`, as "Templates" says, and sends `templateKey`, the rendered `subject` and `html`, and the `from` and `replyTo` from the site or else from the template. It sends no `templateId` and no `templateData`.

**Templates made in PostHog.** The site sends `templateId` with the template ID the person gave, and `templateData` with the site's `params`. It sends no `templateKey`, `subject`, `html`, `text`, `from`, or `replyTo`: the template holds them. Brevo's `templateId` is a number and PostHog's is a UUID string: never reuse the Brevo number.

**Errors.** Keep the site failing the same way it did:

- **Node.js.** `posthog.emails.send` never throws on an API error: it answers `{ data, error }`. Where the Brevo send threw into a `catch`, throw from the error so the same `catch` runs, and keep each property the `catch` reads, under the name it reads, with PostHog's status code as the status: `if (error) throw Object.assign(new Error(error.message), { statusCode: error.statusCode, name: error.name, code: error.code })`, with `response: { statusCode: error.statusCode }` where the `catch` reads `err.response.statusCode`, or `status: error.statusCode` where it reads `err.status`. Set that `response` only when `error.code` is not `network_error`: a network failure had no `response` there, so a `catch` that checks `err.response` first keeps sending it down its network path. A network failure has no status: `err.code` is `network_error` then. A read of `err.body` or `err.response.body` becomes a read of `err.message`. A check of `400` or `422`, or an `instanceof` branch on `Brevo.BadRequestError` or `Brevo.UnprocessableEntityError`, becomes a check of `err.name === 'validation_error'`. An `instanceof` branch on another Brevo error class becomes a check of its status code, from the table under "Code around the send". A check of an SDK's base error, such as `instanceof BrevoError` or `instanceof HttpError`, matches no status, so mark the thrown error with `fromPostHog: true` in the `Object.assign` and check that instead: `err?.fromPostHog` where the installed SDK's base error took every network failure too, and `err?.fromPostHog && err.code !== 'network_error'` where it took none. Where it took only some, or the installed SDK doesn't settle it, the site stays, unless the `catch` handles only one status or subclass and throws every other error again unchanged, such as `err?.fromPostHog && err.statusCode === 404`, as the table under "Code around the send" says. When the `catch` handled only that class or status and threw the rest again, it keeps doing so: never widen it. A raw HTTP site that threw on `!res.ok` throws on `error` the same way.
- **Python.** PostHog's SDK raises too. Replace `except ApiError` (or `ApiException`) with the PostHog exception the rewrite file names, and `e.status_code` (or `e.status`) with its status code. A read of `e.body` becomes a read of its message. `ApiError` of `brevo-python` 4.x and later covers non-2xx answers, as Brevo's guide says. For it, and for an older package, read the installed SDK for what it raises on a network failure. PostHog's exception covers both. Where the caught class took no network failure, `network_error` takes the path a network failure took before, as Step 7 says: raised again first, or the code of a later handler on the same `try` that took it. Where it took every one, `network_error` takes the same branch. Where it took only some, the site stays, unless the handler handles only one status or subclass and throws every other error again unchanged, as the table under "Code around the send" says. A catch of one Brevo error class, or an `except` that handles one status, becomes a catch of the PostHog exception that checks for the same kind of error, and raises every other error again: `400` or `422` (`BadRequestError`, `UnprocessableEntityError`) checks the name `validation_error`, and another status checks the status code, as Step 7 says, but for `429` (`TooManyRequestsError`), which Step 7 removes.
- **PHP, Ruby, and .NET.** PostHog's SDK throws too. Replace the Brevo exception in the `catch` or `rescue` with PostHog's, and the status read, such as `getCode()`, with its status code. A `catch` or `rescue` that handled one status checks for the same kind of error, and throws or raises every other error again: a branch on `400` or `422` reads PostHog's error name `validation_error` (`getErrorName()`, `name`, `Name`), and a branch on another status reads PostHog's status code, but one on `429`, which Step 7 removes. A branch on a status of `0` follows the table under "Code around the send". In PHP 4.x and later, `BrevoApiException` covers non-2xx answers, and `BrevoException` is the base class of every SDK error, as Brevo's guide says. For those, for the legacy PHP SDK, whose errors the guide calls Guzzle exceptions, and for Ruby and .NET, read the installed SDK for what it throws on a network failure, and follow the Python bullet: where the caught class took no network failure, send `network_error` down the path a network failure took before, as Step 7 says, thrown again first or to the code of a later `catch` on the same `try` that took it; take the same branch where it took every one; and, where it took only some, keep the site, unless the handler handles only one status or subclass and throws every other error again unchanged, as the table says.
- **Go.** `err` stays the error to check. A check of `resp.StatusCode` becomes a check of `err`: a status of 400 or more becomes "there is an error", a branch on `400` or `422` reads `Name` (`validation_error`) from the `*posthog.EmailError` with `errors.As`, and a branch on another status reads its `StatusCode`, but one on `429`, which Step 7 removes. Every other error goes back the way it did before, such as returned to the caller.
- **A raw HTTP request.** It failed the way its client does, with the options the code gives it. These threw on a refused send: `axios` unless `validateStatus` accepts a failed status, `got` and `ky` unless `throwHttpErrors: false`, Guzzle unless `'http_errors' => false`, Faraday with `raise_error`, `requests` or `httpx` followed by `raise_for_status()`, and .NET `HttpClient` followed by `EnsureSuccessStatusCode()`. Their sites fail on every PostHog error, as the bullet for the language says, and a read of the client's status, such as axios's `err.response.status`, reads PostHog's status code. `fetch`, `requests`, `httpx`, Ruby `Net::HTTP`, Go `net/http`, PHP `curl_exec`, and .NET `HttpClient` without `EnsureSuccessStatusCode()` answered a refused send as a response. A site on one of them that never read the status logs PostHog's error and goes on, and raises or returns it when its code is `network_error`, as Step 7 says. PHP's `curl_exec` didn't raise on a network failure either: it returned `false`. A site that never checked that went on after a network failure too, so its moved site also logs `network_error` and goes on. Note each such site in the report.
- PostHog refuses a send to a suppressed address with `recipient_suppressed`. When the site throws or reports a failure on any error, handle `recipient_suppressed` before that branch the way the site handled a send that went out: log it and go on. A suppressed send has no message id, as the table under "Code around the send" says. Note each site that got this branch in the report.
- When the same `try`, `begin`, or error check also covers a call that stays on Brevo, such as a contact create, keep Brevo's handler for that call and add PostHog's next to it.

**HTTP.** A request to `https://api.brevo.com/v3/smtp/email` or `api.sendinblue.com`, through `fetch`, `axios`, `got`, `ky`, `requests`, `httpx`, `net/http`, Faraday, Guzzle, `HttpClient`, `Req`, or `curl`, becomes the SDK's send in that language, with the fields "The call" builds. The `api-key` header goes away. A site whose request had its own deadline keeps it, as Step 7 says under "Set up the client". These count as one: a timeout on the request, such as `signal: AbortSignal.timeout(5000)` or `requests.post(..., timeout=5)`, and a timeout the code gives a Brevo SDK's client or send, such as `timeoutInSeconds` on `@getbrevo/brevo` 4.x and later, `'timeout'` in the client or request options of `getbrevo/brevo-php` 4.x and later or of the Guzzle client handed to the legacy SDK, or a Go `context` with a deadline. An SDK's own default, such as the 60 seconds of `@getbrevo/brevo`, is not one. A timeout the code gives an SDK whose guide doesn't describe it, such as one on a `brevo-python` 1.x send or on Ruby's client, is a deadline too. Read the installed SDK for what it limits: each wait on the network, the whole request, or connecting and reading apart. Follow Step 7 for that kind of limit, which keeps the site when the PostHog SDK in that language can't keep it, and name the file you read in the plan row. When the installed SDK doesn't settle it, the site stays, and the reason is `Brevo SDK timeout not checked`. A Brevo SDK that retried the send is an HTTP client that retried the request, as Step 7 says under "Set up the client": Brevo's guides say that `@getbrevo/brevo` 4.x and later retried `408`, `429`, `500`, `502`, `503`, and `504` answers twice, and possibly other `5xx` answers, as the installed package shows, and `brevo-python` 4.x and later and `getbrevo/brevo-php` 4.x and later retried `408`, `429`, and `5xx` answers twice, unless the code set another count, and that `@getbrevo/brevo` 3.x, `brevo-python` 1.x, and the legacy PHP SDK had no retries built in. For those, and for the other SDKs, read the installed package for what its HTTP library retried. On a site without its own deadline, a count the code set, `0` included, never carries over: the send keeps the PostHog SDK's own retries, as Step 7 says. On a site with its own deadline, a count of `0` means the Brevo SDK never retried the request: the send gets the deadline and no retries unless the code retried the send itself, such as with a retry library around it, which counts as a retry, as Step 7 says. `timeoutInSeconds` and `'timeout'` limit each try. An `abortSignal` such as `AbortSignal.timeout(5000)` in the request options of `@getbrevo/brevo` 4.x and later covers every try, so with retries it is a deadline over all the tries, as Step 7 says. An axios or `ky` `timeout` is a limit the SDK can't keep, as Step 7 says.

**The answer.** The message id of a moved send is PostHog's. Code that logged Brevo's `messageId`, or stored it for the app's own use, takes PostHog's message id instead, for a send that goes out.

**The retry delay.** A site that reads the retry delay of a refused send, Brevo's `x-sib-ratelimit-reset` header on a `429`, in seconds as Brevo's rate-limit guide shows, or a `Retry-After` header, reads the PostHog error's instead, under the name and in the unit its rewrite file gives under "The answer". Convert where the units differ. PostHog sets it only when its answer named a wait, so keep the path the old code gave a missing header.

**The Brevo client.** Keep the Brevo client, its import, and the line that sets its key while any site or other call still uses them. When nothing uses them, remove the import and the client, and keep the package and its key: the person removes them after the cutover. Each Brevo SDK also serves Brevo's other APIs, such as contacts, email campaigns, SMS, WhatsApp, and CRM (`sdk-reference.md`, "Other APIs"). While any code calls one of them, or imports or re-exports the Brevo client for another part of the app, the package and its key stay after the cutover too.
