# Mailchimp Transactional to PostHog mapping

This file decides, field by field, whether PostHog can send a Mailchimp Transactional call site. A site moves only when every field it sets moves. Otherwise it stays on Mailchimp Transactional, and the reason names the first field or feature that keeps it there. `api.md` has the PostHog side in full, and the rewrite file for the site's language, which Step 7 names, has PostHog's names in that language.

PostHog fields are written in their Node.js names here, such as `replyTo`. Use the name the rewrite file gives for the site's language, such as `reply_to` in Python.

The site's fields are the fields of `message`, plus the top-level `async`, `ip_pool`, and `send_at`. A field set to `null` is not set.

A field the site doesn't set takes the account's Sending Defaults: `track_opens`, `track_clicks`, `inline_css`, `auto_html`, `merge_language`, and `bcc_address`. Classify the site with that value, as if the site set it. `account.md` says how to read them and what keeps a site when the person can't say.

## Fields

| Mailchimp Transactional | PostHog | A site stays on Mailchimp Transactional when |
|---|---|---|
| `from_email` with `from_name` | `from` | Never. `from_email` with `from_name` becomes `'Name <email>'`, with the name in double quotes when it holds a comma, a quote, or another special character. It needs a verified sender (Step 4) |
| `to` entries of type `to`, or without a type | `to` | There is more than one, or none, such as a send whose entries are all `cc` or `bcc`: PostHog's send needs one `to`. One entry moves as its bare address: note in the plan row when the To line loses its `name` |
| `to` entries of type `cc` | none | Always. PostHog's send doesn't take it yet |
| `to` entries of type `bcc` | none | Always. PostHog's send doesn't take it yet |
| `bcc_address`, from the send or the account's Sending Defaults | none | Always. PostHog's send doesn't take it yet |
| `subject` | `subject` | Never. A merge tag in it is rendered by the code, as the `merge` row says |
| `html`, `text` | `html`, `text` | The site sends `html` without `text`, or with a `text` that can be empty, and Mailchimp Transactional made no text part: `auto_text` is `false`, or the site leaves it out and the account's plain-text box in the Sending Defaults is off. PostHog makes a text part from the HTML whenever a send has no text, so it would add one. The reason is `turns the plain-text part off`. When the site leaves out `auto_text` and the person can't tell the box, the reason is `plain-text part not checked`, as `account.md` says. A merge tag in them is rendered by the code, as the `merge` row says |
| `headers` with `Reply-To` | `replyTo`, one address or a list | The value carries a name, there are more than 10 addresses, or the code builds the value at run time and you cannot tell that it holds bare addresses only |
| `headers` with any other header | none | Always: no PostHog SDK takes headers yet |
| `merge`, `merge_language`, `global_merge_vars`, `merge_vars` on a site with `html` or `text` | none: the code renders the merge tags in `subject`, `from_name`, `html`, and `text` before the send | A tag or a helper in them that "Templates" doesn't place, such as `*\|UNSUB:…\|*`, or "Templates" can't tell whether Mailchimp Transactional filled them. Otherwise it filled each merge tag in those four fields from the values, in the site's merge language, and the code does the same, as "Templates" says. Without a merge tag in them, the values change nothing, and the site moves without them |
| `merge_vars` with entries for more than one `rcpt` | none | Always: the site sends to several recipients |
| `track_opens`, `track_clicks`, set to `true` or `false` | none: Step 7 sets `tracking` from the plan, as "Tracking" says | `track_opens` changes from send to send, or nobody can tell whether it tracked opens and a webhook handler acts on the site's `open` events. See "Tracking" below |
| `auto_text` set to `true` or `false` | none | `false` on a send of `html` without `text`, as the `html`, `text` row says. `true` never keeps the site: PostHog makes the text part from `html` when the send has no `text` |
| `auto_html` set to `true` | none | The site sends no `html` |
| `inline_css` or `auto_html` set to `false` | none | Never. It overrides an account default that is on, and PostHog does neither |
| `inline_css` set to `true` | none | The HTML has a `<style>` element, or the code doesn't show that it has none, such as HTML loaded from a database: PostHog's send doesn't inline CSS yet. HTML without one had nothing to inline, and the site moves |
| `important` set to `true` | none | Always. PostHog's send doesn't take it yet |
| `view_content_link` set to `false` | none | Always. PostHog's send doesn't take it yet |
| `url_strip_qs`, `preserve_recipients` | none | Never on their own. They change only Mailchimp Transactional's reports, or what several recipients see |
| `async` | none | It is `true`, or can be, and the code reads a recipient's `status` or `reject_reason` from the answer. Mailchimp Transactional answered such a send `queued` for every recipient, where PostHog refuses a suppressed address at once, so the code would take a branch it never took. The reason is `reads the answer of an async send`. Otherwise never |
| `tags` | none | Always: no PostHog SDK takes tags yet |
| `metadata`, `recipient_metadata` | none | Always: no PostHog SDK takes metadata yet |
| `attachments` | `attachments` | Step 3 says under "Files", or a file has no `type` and its filename's extension names none. See "Attachments" |
| `images` | `attachments`, each with its content ID | Step 3 says under "Files", counting the images with the attachments. See "Attachments" |
| `subaccount` | none | Always. The subaccount has its own reports, quota, and denylist at Mailchimp Transactional |
| `tracking_domain` | none: dropped | Never. Note in the plan row that PostHog counts no clicks for the site when it moves in the code form |
| `signing_domain`, `return_path_domain` | none | Always. PostHog's send doesn't take it yet |
| `google_analytics_domains`, `google_analytics_campaign` | none | Always. PostHog's send doesn't take it yet |
| `ip_pool` | none | Always. PostHog's send doesn't take it yet |
| `send_at` | none | Always. These files don't map it to PostHog's scheduled time yet |

**Attachments.** Mailchimp Transactional takes a send's files in two lists of `{ type, name, content }`: `attachments`, the files the email carries, and `images`, the images its HTML shows inline. `send-template` takes both lists too, and a stored template holds no files, so a template site's files come only from its `message`. Each file of a site that moves becomes one entry of PostHog's `attachments`, under the PostHog SDK's names, as its rewrite file gives them:

| Mailchimp Transactional | PostHog |
|---|---|
| `attachments[].name` | The filename. A file without one keeps the site, as Step 3 says |
| `attachments[].type` | The content type, as it is: a type with parameters, such as `text/calendar; method=REQUEST`, follows Step 3 under "Files". When the site sets none, the reference doesn't say what Mailchimp Transactional sent: set the type the filename's extension names, such as `application/pdf` for `.pdf`, and note `content type set from the filename` in the plan row. When the extension names none, the site stays, and the reason is `a file without a content type` |
| `attachments[].content`, a Base64 string | The content, in the form the rewrite file gives: the same Base64 string where the SDK reads one, such as Node.js, Python on one line with its padding, and Ruby, or its decoded bytes where the SDK takes bytes only, such as PHP and Go |
| `images[].name`, the content ID | The content ID, the same bare ID the HTML shows with `<img src="cid:...">`. Mailchimp Transactional takes no filename for an image, and PostHog needs one: build it apart from the content ID, which stays as it is. Take the ID up to its first `@` or `.`, replace each character other than a letter, a digit, `-`, or `_` with `-`, use `image` when nothing is left, and add the extension of its `type`: `png`, `jpg` for `image/jpeg`, `gif`, `webp`, or `svg` for `image/svg+xml`. So `logo@example.com` with `image/png` becomes `logo.png`. Note the filename in the plan row. Any other image type keeps the site, and the reason is `an inline image of type <type>` |
| `images[].type`, starting with `image/` | The content type, as it is |
| `images[].content`, a Base64 string | The content, as for an attachment |

An attachment carries no content ID, so it stays a file the email carries, and an image stays inline: there is no other disposition to keep. Mailchimp Transactional fetches no file: the code reads each file and passes its Base64 content, so a site never stays for a fetched file. Its reference lists no file type it refuses, and PostHog refuses some, as Step 3 says. It takes an email of up to 25 MB with its files, which are 1/3 larger once Base64-encoded, and a request body under 10 MB, so its files fit under PostHog's 40 MB. Its reference gives no limit on the count, and PostHog takes at most 10 files, images included, as Step 3 says. A template made in PostHog takes no files, as Step 7 says: a site with files that the person wants on such a template stays, and the reason is `a template in PostHog takes no files`.

**Tracking.** No Mailchimp Transactional field maps directly in the call to PostHog's tracking: Step 7 sets `tracking` from the plan, as it says under "Sensitive emails and tracking", and never writes the deprecated `captureEngagement` field. Mailchimp Transactional tracks opens when the send's `track_opens` is `true`, and clicks when its `track_clicks` is `true`. A send that leaves either one out takes the account's Sending Defaults for it, as `account.md` says. Click tracking that the account turns on for HTML emails only, or for text emails only, counts as on for an email that has that part, and as off for one that hasn't. When `track_opens` changes from send to send, such as `track_opens: !user.optedOut`, the site stays, as Step 3 says under "Opens the provider didn't track". Otherwise work out whether Mailchimp Transactional tracked the site's opens:

- Opens tracked, in an email with an HTML part: the site moves with nothing to note.
- Opens untracked, from the send's `track_opens: false`, the Sending Defaults, or a rule, or because its emails had no HTML part for the pixel: a send with no `html` whose `auto_html`, from the send or the Sending Defaults, is off, whatever `track_opens` says. Its emails had no open pixel, and the site moves with opens off, as Step 3 says under "Opens the provider didn't track".
- A template site, brought into the code or moved to a template made in PostHog, follows the same rules.

When a site leaves out `track_opens`, and the person can't say what the Sending Defaults set for opens, nobody can tell whether it tracked the site's opens: the site moves with opens off, or stays when a webhook handler acts on its `open` events, as Step 3 says there. The API has no read of the Sending Defaults.

Clicks: Step 7 marks every code send sensitive and never turns `clicks` on, so PostHog counts no clicks for a code send. When Mailchimp Transactional tracked a moved site's clicks, or nobody knows whether it did, note in the plan row that PostHog counts no clicks for it, unless it moves to a template made in PostHog that is not marked sensitive. A site that moves to a template made in PostHog, with its clicks untracked or not known, follows Step 3 under "A template in PostHog", as `account.md` says under "Click tracking".

A Mailchimp Transactional send has no idempotency key, so the moved site sends none either. PostHog's SDK makes one for each call and reuses it on its own retries.

## Calls

| Mailchimp Transactional call | A site stays on Mailchimp Transactional when |
|---|---|
| `messages.send` in every SDK and older client, a community client's send, `POST /api/<version>/messages/send` | A field above keeps it |
| `messages.sendTemplate`, `send_template`, `POST /api/<version>/messages/send-template` | A field above keeps it, or "Templates" does |
| `messages.sendMcTemplate`, `send_mc_template`, `messages/send-mc-template` | A field above keeps it, or "Templates" does. Its content comes from Mailchimp, as `account.md` says |
| `messages.sendRaw`, `send_raw`, `messages/send-raw` | Always. PostHog takes no MIME document |
| Several entries of type `to`, with or without `preserve_recipients: false` | Always: each sends several emails, or one email to several people, in one call |
| SMTP through `smtp.mandrillapp.com` | Always. PostHog has no SMTP relay |
| A framework mailer (djrill, Anymail, `mandrill_mailer`, Swoosh, Bamboo) | Always. PostHog has no mailer driver |
| A send in a language without a PostHog SDK that sends email, such as Java or Kotlin | Always. Step 7 lists the languages PostHog's SDKs cover |
| A send through the older PHP client `mandrill/mandrill`, or through a copy of it kept in the app's own code, even under other class names, that posts to `mandrillapp.com/api` | Always. Mailchimp Transactional's reference doesn't describe this client, so the rewrite can't tell how the site failed |

## Code around the send

A Mailchimp Transactional SDK reports an error in one of two ways: it raises, or it answers the error object in place of the list. Its reference doesn't say which each SDK does, so read the installed SDK's source for what its send does on an API error and on a network error, as `sdk-reference.md` says, and the code's own checks, which show what it expected. A plain HTTP request does what its client does, with the options the code gives it:

- These throw or raise on a failed status: `axios` unless its `validateStatus` accepts the status, `got` and `ky` unless `throwHttpErrors: false`, Guzzle unless `'http_errors' => false`, Faraday with the `raise_error` middleware, and any request followed by `raise_for_status()` or `EnsureSuccessStatusCode()`.
- These answer a failed status as a response: `fetch`, `requests`, `httpx`, Ruby's `Net::HTTP`, PHP's `curl_exec`, Go's `net/http`, .NET `HttpClient` without `EnsureSuccessStatusCode()`, and Guzzle with `'http_errors' => false`.
- A community client does what its source does on a failed status: read it.

And in every SDK, a recipient that Mailchimp Transactional refused comes back in a successful answer with the status `rejected` or `invalid`. The rewrite file says under "The answer" how PostHog's SDK reports an error in its language. Keep the site failing the same way it did, as the Rewrite section says.

| Code | A site stays on Mailchimp Transactional when |
|---|---|
| A check of the answer for an error: `Array.isArray(response)`, `response instanceof Error`, `response.isAxiosError`, `response.response.status`, `instanceof RequestException` | Never. Read PostHog's error instead, as the Rewrite section says |
| A `catch`, `except`, or `rescue` of `ApiClientError`, `MailchimpTransactional::ApiError`, `mandrill.Error`, or `Mandrill::Error`, or an `onError` callback | It branches on a Mailchimp Transactional error `name` other than `ValidationError`, such as `Invalid_Key`, or a subclass other than `ValidationError`, such as `mandrill.InvalidKeyError`. A branch on `ValidationError`, by `name` or by a subclass such as `mandrill.ValidationError` or `Mandrill::ValidationError`, moves: it reads PostHog's error name `validation_error`, after `recipient_suppressed`. A branch on another HTTP status moves: read PostHog's status code. A branch on `429` follows Step 7's rule on the rate limit |
| A check of a recipient's `status` for `rejected` or `invalid`, or of `sent`, `queued`, and `scheduled` as success | Never. PostHog's SDK reports a send it refuses as an error, such as `recipient_suppressed` for a suppressed address. A branch on `invalid` alone becomes a check of the recipient's address before the send, as "Errors" says under "Rewrite": PostHog's `validation_error` also covers other invalid sends |
| A branch on one `reject_reason` | The site acts on a reason other than `hard-bounce`, such as `spam`, `custom`, or `soft-bounce`, in its own branch or in one that takes every other refused recipient, such as a retry on any other `rejected` result. PostHog refuses a transactional send only to an address that hard-bounced, as Step 5 says, and sends to one that complained or was added by hand, so that action would never run. A branch on `hard-bounce` alone, with nothing done for the other reasons, moves and runs for `recipient_suppressed` |
| A recipient's `_id` stored for a webhook or a status read | Always, when a webhook handler or `messages/info` uses it |
| A recipient's `_id` logged or stored for the app's own use | Never. Use PostHog's message id |

## Templates

A stored template site moves by bringing the template into the code, as `template-to-code.md` says. The check needs the content of the template's published version, because the code has only its slug. `account.md` says how to get it. The code renders the template's HTML, text, subject, and from name with the site's merge values, fills its `mc:edit` regions from `template_content`, and the send sets the rendered `subject`, `html`, `text`, and `from`. A `messages.send` site whose own content holds merge tags renders them the same way. A `messages.sendMcTemplate` site moves like a stored template, with the content of its Mailchimp template.

- The site's `merge_language` says which merge tags the content uses. When the site doesn't set it, the account's default decides, which the person gives as `account.md` says. When they can't tell it, content with any merge tag of either language, `*|NAME|*` or `{{name}}`, stays, and the reason is `merge language not checked`: a tag of the language the account doesn't use was sent as written. A tag of the other language is not a tag: it prints as it is written.
- The values are `global_merge_vars`, then the entries of the `merge_vars` entry whose `rcpt` is the recipient's address, which win over a global entry with the same name in any case. An entry for another address fills nothing. Mailchimp Transactional reads names in any case, so the code does too: `*|FIRST_NAME|*` reads `first_name`.
- Mailchimp Transactional fills merge tags when `merge` is `true` or the site sends merge vars, and leaves them as written with `merge: false` and no merge vars. With `merge: false` and merge vars, or with none of the three and a merge tag in the content, the docs don't say whether it filled them: the site stays, and the reason names it.
- A merge tag prints a string or a number as it is. A value that can be another type, such as a boolean, a list, or an object, printed by a tag keeps the template on Mailchimp Transactional: the docs don't say how it prints. A Handlebars loop or condition may still read such a value.

| Mailchimp merge language | In the code |
|---|---|
| `*\|NAME\|*` | The value, escaped. A value the code builds as HTML goes in as it is, under the rule of `template-to-code.md`: the docs don't say whether the plain tag escapes, and such a value showed as HTML only if it didn't. A missing value renders as nothing. Note both in the plan row: the docs don't say |
| `*\|HTML:NAME\|*` | The value as it is, unescaped, under the rule of `template-to-code.md` |
| `*\|UPPER:NAME\|*`, `*\|LOWER:NAME\|*` | The value in upper or lower case, escaped as `*\|NAME\|*` is |
| `*\|URL:NAME\|*` | The value URL-encoded: each UTF-8 byte other than a letter, a digit, `-`, `_`, or `.` becomes `%` and two uppercase hex digits. A value that can hold a space or a `~` keeps the template: the docs don't say how they encode |
| `*\|IF:NAME\|*…*\|ELSEIF:…\|*…*\|ELSE:\|*…*\|END:IF\|*` | A branch that tests each condition in order and shows the part of the first that is true, or the `ELSE:` part. `IF:NAME` tests whether a value is provided |
| `*\|IFNOT:NAME\|*…*\|ELSE:\|*…*\|END:IF\|*` | The same branch, with the test turned around |
| `*\|IF:NAME=value\|*`, `*\|IF:NAME!=value\|*`, and the same in `ELSEIF:` | A comparison of the value with the text after the operator, character by character. A missing value makes `=` false. A `!=` on a value that can be missing keeps the template: the docs say only what `=` does then. The docs don't say whether case counts: note it in the plan row |
| `*\|IF:NAME>3\|*`, with `>`, `<`, `>=`, or `<=`, with or without spaces | A comparison of numbers. A value that can be missing, or that is not always a number or a string of one, keeps the template: the docs don't say how it compares |
| `*\|EMAIL\|*` | The `to` address, escaped |
| `*\|FNAME\|*`, `*\|LNAME\|*` | The merge var of that name, when the site always sends one. Note in the plan row that the docs don't say whether it wins over the name Mailchimp Transactional reads from the `to` entry. Without one, the template stays: the docs don't say how it splits that name |
| `*\|CURRENT_YEAR\|*` | The current year at send time, in four digits |
| `*\|DATE:d/m/y\|*` | The current date at send time, with `d` the day in 2 digits, `m` the month in 2 digits, `y` the year in 2 digits, `Y` the year in 4 digits, and every other character as it is. Any other letter keeps the template: the docs name only these |
| `mc:edit="name"` on an element in the HTML, with a `template_content` entry of that `name` | The element, with its content replaced by the entry's `content`, inserted as it is under the rule of `template-to-code.md`. An element that no entry fills keeps the template's content. A region inside another region keeps the template: the docs say it may not be replaced as expected |

| Handlebars | In the code |
|---|---|
| `{{name}}`, `{{user.first_name}}` | The value, escaped. A missing value, or a missing step of the path, renders as nothing |
| `{{{name}}}` | The value as it is, unescaped, under the rule of `template-to-code.md` |
| `\{{name}}`, `\\{{name}}` | `{{name}}` as it is written, and a `\` followed by the value |
| `{{! … }}`, `{{!-- … --}}` | Nothing |
| `{{#if a}}…{{elseif b}}…{{else}}…{{/if}}`, also with `{{else if b}}` | A branch that tests each value for Handlebars truth, in order |
| `{{#unless a}}…{{else}}…{{/unless}}` | The same branch, with the test turned around |
| ``{{#if `a > 3`}}``, ``{{#if `a < 3`}}`` | A comparison of numbers. A value that can be missing, or that is not always a number, keeps the template: the docs don't say how it compares |
| ``{{#if `a == "text"`}}`` | A comparison of the value with the text in double quotes, character by character. A missing value makes it false. Any other operator in backticks keeps the template: the docs show only `<`, `>`, and `==` |
| `{{#each items}}…{{else}}…{{/each}}` | A loop over the list, or over the values of an object in key order. The `{{else}}` part shows when there is nothing to walk |
| `{{#items}}…{{/items}}` | The same loop, when `items` is always a list. Otherwise the template stays |
| Inside a loop: `{{this}}`, `{{this.name}}`, or a bare `{{name}}` | The current item, or its field. A bare name that the item can lack, while a value of that name exists outside the loop, keeps the template: the docs don't say which one it reads |
| Inside a loop: `{{@index}}`, `{{@key}}`, `{{@first}}`, `{{@last}}`, `{{../name}}`, `{{@root.name}}` | The item's position from 0, its key in an object, whether it is the first or the last, and the value one level out or at the top |
| `{{#with user}}…{{/with}}` | The part, with each name inside read from `user`, as `user.name`. A `user` that can be missing or empty keeps the template: Handlebars then skips the part, and the docs don't say whether Mailchimp Transactional does |
| `{{upper name}}`, `{{lower name}}`, also on a text in double quotes | The value in upper or lower case, escaped as the braces say |
| `{{striptags name}}` | The value with every `<…>` tag removed, then escaped as the braces say. The docs don't say what it does with entities or a `<` that opens no tag: note it in the plan row |
| `{{url name}}` | The value URL-encoded, as `*\|URL:NAME\|*` is |
| `{{date}}`, `{{date "Y-m-d"}}` | The current date at send time, with the letters of `*\|DATE:…\|*`. With no format, `d/m/Y` |

| The template | In the code |
|---|---|
| `publish_code` | The send's `html`. A template without HTML sends the site's `html` when the site sets one |
| `publish_text` | The send's `text`, with no escaping. A template without text sends `html` only when Mailchimp Transactional made its text part: the site's `auto_text` is `true`, or the site leaves it out and the account's plain-text box is on. A React Email component renders its own text part instead, as `template-to-code.md` says. Otherwise its emails had no text part, and the template stays, as `template-to-code.md` says: the reason is `turns the plain-text part off`, or `plain-text part not checked` when the person can't tell the box |
| `publish_subject` | The send's `subject`, rendered with no escaping |
| `publish_from_email` with `publish_from_name` | The send's `from`, with the name rendered with no escaping |

A Mailchimp template, sent with `messages.sendMcTemplate`, has no published subject or sender: read its `subject` for `publish_subject`, and `from_email` with `from_name` for the sender. Its `publish_code` and `publish_text` are the HTML and text, or `code` and `text` when the site sets `mc_template_version: 'draft'`, as `account.md` says.

Write the `\|` above as a plain `|`. The tables escape it.

- The truth tests, written out. Mailchimp's `IF:NAME` is true when a value is provided, and an empty string counts as none: true when the value is set and not `""`. A value that can be `false` or `0` keeps the template: the docs don't say how they test. Handlebars truth, as the docs list it: `false`, a missing value, `null`, `""`, `0`, and an empty list are false. Everything else is true, including `"0"`, `"false"`, and an empty object.
- In the text part, the subject, and the from name, nothing is escaped: Handlebars renders `{{name}}` there as `{{{name}}}`, as the docs say, and Mailchimp tags insert the value as it is.
- The current date and year: the docs don't say in which time zone. Use UTC, and note it in the plan row.
- These keep the template on Mailchimp Transactional: `*|UNSUB:…|*` and `{{unsub …}}`, whose link Mailchimp Transactional builds and which adds the address to its Rejection Denylist when clicked; `*|TITLE:NAME|*` and `{{title …}}`, whose title case keeps some short words lower, such as `is` in the docs' example, by a list the docs don't give; `*|DATE|*` with no format; `*|ARCHIVE|*`, `*|LIST:…|*`, `*|MC:SUBJECT|*`, and any other tag the tables don't place, which the docs say mostly don't work and don't say what they render; a partial (`{{> name}}`), which the docs say is not supported; and any other helper, such as `lookup` or `log`.
- Mailchimp Transactional stores no images. A template's images are on hosts of their own, and those on Mailchimp's, such as `mcusercontent.com` or `gallery.mailchimp.com`, from Mailchimp's Content Studio or a template sent from Mailchimp, belong to the provider. Keep them, and list them, as `template-to-code.md` says.
- The site's own fields win over the template's: a `subject`, `from_email`, or `from_name` in `message` replaces the template's, as the docs say. A `from_name` with a merge tag renders like the template's. When neither sets a `from_email`, ask the person for the address the emails came from, as Step 3 does for a site without `from`. A Mailchimp Transactional template holds no reply-to address: the site's `Reply-To` header gives it, as "Fields" says.
- The template's HTML is the site's `html` for every row of "Fields", such as `inline_css` and `auto_html`, and for "Tracking".
- A site that sets `text` next to the template stays: the docs don't say which text Mailchimp Transactional sent.
- With Handlebars, `template_content` fills nothing: regions work only with the Mailchimp merge language. The template's content stays as it is.

### Templates made in PostHog

Only for a template the person asks to make in PostHog, as Step 3 says. The person makes it from the Mailchimp Transactional template and gives you its template ID, and makes it transactional once a verified sender covers its address, as Step 3 says. Until they give the ID, the site stays on Mailchimp Transactional.

An email that carries a login code, a reset link, or another secret needs its PostHog template marked sensitive: PostHog then keeps no copy of each sent email's body or filled-in subject, and sends its links as they are, without its click redirect. Templates are not sensitive by default.

- The site's `merge_language` says which merge tags the template uses, as "Templates" says.
- A site that sends with `merge: false` and no merge vars stays when its template holds a merge tag: Mailchimp Transactional sent the tag as written, and Liquid would fill it.
- A site whose `template_content` holds an entry stays: it fills an `mc:edit` region with content, usually HTML, and PostHog's Liquid escapes HTML in a value. An empty `template_content`, such as `[]`, moves. So does a list whose entries have no `name`, such as `[{}]`, which the API's own examples send: an entry with no `name` fills no region.
- Mailchimp Transactional reads merge var names in any case. PostHog's Liquid doesn't: write each variable with the name the code sends, such as `{{ variables.first_name }}` for `{ name: 'first_name' }`, even when the template writes `*|FIRST_NAME|*`. Names that differ only in case are one variable, such as `reset_url` in `global_merge_vars` and `RESET_URL` in `merge_vars`: use one spelling in the template and in `templateData`.

Merge tags become Liquid in the PostHog template. Values move under `variables`.

| Mailchimp merge language | PostHog |
|---|---|
| `*\|NAME\|*` | `{{ variables.NAME }}` |
| `*\|IF:NAME\|*…*\|ELSE:\|*…*\|END:IF\|*`, when `NAME` is a boolean | `{% if variables.NAME %}…{% else %}…{% endif %}` |
| `*\|IF:NAME=value\|*`, `*\|IF:NAME!=value\|*`, when `NAME` is a string | `{% if variables.NAME == 'value' %}`, `{% if variables.NAME != 'value' %}` |
| `*\|ELSEIF:NAME=value\|*`, when `NAME` is a string | `{% elsif variables.NAME == 'value' %}` |
| `*\|IFNOT:NAME\|*…*\|END:IF\|*`, when `NAME` is a boolean | `{% unless variables.NAME %}…{% endunless %}` |
| `*\|UPPER:NAME\|*`, `*\|LOWER:NAME\|*` | `{{ variables.NAME \| upcase }}`, `{{ variables.NAME \| downcase }}` |

| Handlebars | PostHog |
|---|---|
| `{{name}}` | `{{ variables.name }}` |
| `{{user.first_name}}` | `{{ variables.user.first_name }}` |
| `{{#if paid}}…{{elseif due}}…{{else}}…{{/if}}`, when `paid` and `due` are booleans | `{% if variables.paid %}…{% elsif variables.due %}…{% else %}…{% endif %}` |
| `{{#unless paid}}…{{/unless}}`, when `paid` is a boolean | `{% unless variables.paid %}…{% endunless %}` |
| `{{#each items}}{{this.name}}{{/each}}` or `{{#each items}}{{name}}{{/each}}`, when `items` is a list | `{% for item in variables.items %}{{ item.name }}{% endfor %}` |
| `{{this}}` inside `{{#each items}}` | `{{ item }}` |
| `{{upper name}}`, `{{lower name}}` | `{{ variables.name \| upcase }}`, `{{ variables.name \| downcase }}` |
| The template's subject | The PostHog template's subject, with the same conversions |

Write the `\|` above as a plain `|`. The tables escape it.

- Handlebars `{{name}}` escapes HTML, and so does PostHog's Liquid, so plain values render the same. `{{{name}}}` and `*|HTML:NAME|*` insert HTML as it is: a template that uses either stays.
- A `*|NAME|*` value that can hold HTML, such as markup the code builds, keeps the template on Mailchimp Transactional: PostHog's Liquid escapes it.
- Any other merge tag or helper keeps the template on Mailchimp Transactional: `*|TITLE:|*`, `*|URL:|*`, `*|DATE:|*`, `*|UNSUB:|*`, `*|FNAME|*`, `*|LNAME|*`, `*|EMAIL|*`, `*|CURRENT_YEAR|*`, an `*|IF:|*` with `>`, `<`, `>=`, or `<=`, `{{#with}}`, a comparison in backticks, `title`, `url`, `date`, `striptags`, `unsub`, `{{@index}}`, a block that reads a value outside the loop with `../`, and a section that loops over a name, such as `{{#items}}…{{/items}}`.
- Both merge languages treat an empty string as false in an `if`, and Handlebars also `0` and an empty list. Liquid treats all three as true. Read what the site sends for each value an `if`, `unless`, `IF`, or `IFNOT` tests. A value that is not always a boolean, `null`, or missing keeps the template on Mailchimp Transactional, and so does a value that can be `false` in Mailchimp's `IF` or `IFNOT`, as the truth tests say.
- An `*|IF:NAME=value|*` compares text. Liquid's `==` also compares the type, so a value that is not always a string keeps the template on Mailchimp Transactional.
- Handlebars `{{#each}}` also walks the values of an object, and Liquid's `for` doesn't. An `each` over a value that is not always a list keeps the template on Mailchimp Transactional.
- Inside `{{#each}}`, a bare `{{name}}` reads the current item, as `{{this.name}}` does. It becomes `{{ item.name }}`, never `{{ variables.name }}`.
- The PostHog template carries its own sender, reply-to address, and subject. A site that sets `from_email`, `from_name`, `subject`, or a `Reply-To` header next to the template moves only when the value is the same in every send, and the person puts it into the PostHog template. Otherwise it stays.
- A template site follows "Tracking" like any other site, for its opens from the send's `track_opens` or from the account's Sending Defaults.
- A site that sets `html` or `text` next to the template stays: Mailchimp Transactional sends the site's `html` when the template has none, and the template form takes neither.

## Webhooks

The webhook stops getting events for a site that moves. PostHog records the events of a moved send on the person it names with `distinctId`, when the project's **Capture email engagement events** setting is on and the send's tracking doesn't turn engagement off, as Step 7 says under "Sensitive emails and tracking":

| Mailchimp Transactional event | PostHog event |
|---|---|
| `send` | `$workflows_email_sent` |
| `delivered` | `$workflows_email_delivered` |
| `hard_bounce` | `$workflows_email_bounced` |
| `spam` | `$workflows_email_blocked` |
| `open` | `$workflows_email_opened` |
| `click` | `$workflows_email_link_clicked`, only when PostHog tracks the email's clicks: for a template made in PostHog that is not marked sensitive and with tracking on, or a code send whose tracking leaves clicks on, as the table in Step 7 under "Sensitive emails and tracking" says. Step 7 marks every code send sensitive and never turns `clicks` on, so its links go out as they are, and PostHog counts no clicks |
| `reject` | none. PostHog refuses the send instead, such as with `recipient_suppressed` |
| `soft_bounce`, `deferral`, `unsub` | none |
| The denylist and allowlist sync events | none: they concern the account's lists, not a send |

PostHog's events carry no Mailchimp Transactional `_id` and no `msg.metadata`. A site whose events a handler matches by the `_id` the send answered stays on Mailchimp Transactional, and so does a site that sets `metadata` (see "Fields"). For every other handler, the report tells the person which events it handles, which PostHog events take their place, and that a webhook destination in PostHog (Data pipelines, then Destinations) can post them to an endpoint. The handler itself keeps working for the sites that stay. Never change it.

A site whose emails a handler acts on for a message event that has no PostHog event in the table, such as `soft_bounce`, `deferral`, `unsub`, or `reject`, stays, and the reason is `its <event> events feed a webhook handler`. A site whose emails a `click` handler acts on stays, and the reason is `its clicks feed a webhook handler`, as Step 3 says under "Opens the provider didn't track".

## Rewrite

How a site that moves is written with PostHog's SDK. Step 7 says when to use each part, and the rewrite file for the site's language has the client and the send.

**The PostHog client.** Set `migratedFrom: 'mandrill'` on the client that Step 7 configures, when its client options take it.

**The call.** The Mailchimp Transactional send becomes one PostHog send. Build its fields from the `message` the site built: the object in Node.js, the dict in Python, the hash in Ruby, the array in PHP, the JSON body of an HTTP request, or the struct of a community client. The older clients take the same `message`.

**HTTP.** A request to `https://mandrillapp.com/api/<version>/messages/send`, `send-template`, or `send-mc-template`, through `fetch`, axios, `got`, `ky`, `requests`, `httpx`, Faraday, `Net::HTTP`, Guzzle, `curl`, `net/http`, or `HttpClient`, becomes the SDK's send in that language, built from its JSON body as "The call" says. A request with its own deadline keeps it, as Step 7 says under "Set up the client". So does a send through a client with its own deadline:

- The official SDKs: a timeout the code sets on the client, or on the SDK for every client. Mailchimp Transactional's reference doesn't describe them, so read the installed SDK's source for the limit each sets: on each wait on the network, on the whole request, or on connecting and reading apart, and for one client or every client in the process. Follow Step 7 for that kind of limit: a limit the PostHog SDK in that language keeps moves with the site, and one it can't keep, such as connecting and reading apart, keeps the site. A limit on every client in the process holds for each send after it is set, which the SDK can't keep either, so such a site stays. Without a timeout of the code's own, the SDK's default is not a deadline of the site's own.
- An HTTP request: `signal: AbortSignal.timeout(5000)`, `got`'s `timeout: { request: 5000 }`, `requests.post(..., timeout=5)`, an `httpx` timeout the code sets, Guzzle's `'timeout' => 5`, `CURLOPT_TIMEOUT`, Faraday's or `Net::HTTP`'s timeouts, as the Ruby rewrite file says, Go's `http.Client{Timeout: ...}` or a context with a deadline, or .NET's `HttpClient.Timeout` or a cancellation token with one. An axios or `ky` `timeout` is a limit the SDK can't keep, as Step 7 says.
- A community client: the timeout its source sets on its request.

A send the code can cancel, such as a request with a `signal` a caller passes in or an `AbortController` it aborts, or a Go `context` or .NET cancellation token that a caller can cancel, moves only when the PostHog send in that language takes the same cancellation, as Go's `Send(ctx, ...)` and .NET's `SendAsync(..., cancellationToken)` do: pass it there. Otherwise it stays, and the reason is `the send can be cancelled`: an email the old code cancelled would go out.

**The fields.**

- `from_email: 'hello@mail.example.com'` with `from_name: 'Example'` becomes `from: 'Example <hello@mail.example.com>'`. A name with a comma, a quote, or another special character goes in double quotes, such as `'"Acme, Inc." <hello@mail.example.com>'`. A `from_email` without `from_name` becomes the bare address.
- The one `to` entry of type `to` becomes `to` as a bare address. When a helper takes a list of recipients and every caller passes one address, change the parameter to one address and update the callers. Never send one email per address in a loop.
- `headers: { 'Reply-To': 'support@example.com' }` becomes `replyTo: 'support@example.com'`. Several addresses in one value, separated by commas, become a list.
- `track_opens` and `track_clicks` are dropped. A site whose plan note says `opens off` turns off the `opens` switch of `tracking`, as Step 7 says. The send never gets `captureEngagement`.
- `attachments` and `images` become one `attachments` list, each file rewritten as "Attachments" says.
- The fields that move as none, such as `async`, `url_strip_qs`, and `preserve_recipients`, are left out.
- Merge tags in the site's own `subject`, `from_name`, `html`, and `text` are rendered in the code from the merge values, as "Templates" says, and the send carries the result. The content stays where the code builds it: replace each tag with code that inserts its value.
- A send with rendered content gets a `templateKey`, as Step 7 says.

**Templates brought into the code.** The site renders the email from its merge values and `template_content`, as "Templates" says, and sends `templateKey`, the rendered `subject`, `html`, and `text`, and `from` from the site's `from_email` and `from_name` or the template's. It sends `replyTo` from the site's `Reply-To` header. It sends no `templateId` and no `templateData`.

**Templates made in PostHog.** The site sends `templateId` with the template ID the person gave, and `templateData` with one entry per merge var: `{ [name]: content }` from `global_merge_vars`, then the entries of the `merge_vars` entry whose `rcpt` is the recipient's address, which win over a global entry with the same name in any case. An entry for another address fills nothing. It sends no `templateKey`, `subject`, `html`, `text`, `from`, or `replyTo`: the template holds them.

**Errors.** Keep the site failing the same way it did. Never widen a catch: a catch of one error class or one status becomes a catch of PostHog's error that checks its `code` or status code, and raises or returns every other error as before. A catch of every error around the send, such as a bare `except:`, `except Exception`, `rescue => e`, `rescue StandardError`, or `catch (\Throwable $e)`, stays as it is: it caught network errors before too, so it raises no `network_error` again, whatever the bullets below say for a narrower catch.

A refused recipient and an API error were two answers: Mailchimp Transactional answered a recipient it refused with a `status` in a successful answer, and an API or network error apart from it. Keep them two branches. A branch on a recipient's `status` of `rejected` runs only for PostHog's error code `recipient_suppressed`, and a branch on `invalid` becomes the address check of the bullet on malformed addresses below. Every other error takes the branch that handled the API's errors, or, where the code had none, goes the way it went before. A branch whose one condition took both, such as `!Array.isArray(response) || response[0].status === 'rejected'`, takes `recipient_suppressed` and every other error.

A network failure also reaches code outside the send. Where the installed SDK let the HTTP library's own error through on a network failure, as its source shows, such as `requests.RequestException` from `requests` or `GuzzleHttp\Exception\GuzzleException` from Guzzle, a handler around the site that takes it, such as in a caller, follows Step 7's rule on network failures like a catch at the site: one that takes every network failure also takes PostHog's error with the code `network_error`, next to the library's error, which other calls may still raise. One that takes only some, such as `requests.ConnectTimeout`, keeps the site, as Step 7 says. So does a handler in code the app doesn't own, such as a library, and the reason is `a handler outside the app takes the HTTP library's network error`. A retry around the send that takes it, such as tenacity's `retry_if_exception_type(requests.RequestException)`, goes, as Step 7 says.

An SDK or older client that raises may raise the same error class from every call, not only from sends, such as `ApiClientError`, which the guides' Python samples catch: its source shows it. When it does, and the `try` or `begin` around the send also holds a Mailchimp Transactional call that stays, such as `rejects.add` or `messages.info`, keep the provider's handler for that call, and add PostHog's handler next to it, before any broader handler of the same `try`, in place of the replacement the bullets below describe. Each handler then takes only its own SDK's errors.

- **Node.js.** `posthog.emails.send` answers `{ data, error }` and doesn't throw. Where the installed SDK answered the error in place of the list, such as an `AxiosError`, as its source and the code's checks show, and the code checked the answer for an error, check `error`, and run the same branch. Where the installed SDK's send threw instead, the moved site throws from `error` with the `if (error) throw` line below, and the `catch` around it changes as below. A check of a recipient's `status` follows the rule above. Where that branch threw the answer, throw from the error, `if (error) throw Object.assign(new Error(error.message), { statusCode: error.statusCode, name: error.name, code: error.code })`, so a network failure, which has no status, keeps `err.code` `network_error`, and change each read of the `AxiosError` in its `catch`, such as `err.response.status`, to `err.statusCode`, and `err.response.data` to `err.message`. A branch on the `AxiosError`'s transport code, such as `err.code === 'ECONNRESET'`, or axios's `ECONNABORTED` for its timeout, catches one kind of network failure: the site stays, as Step 7 says. A check of `ValidationError` in the error body, such as `response.response?.data?.name === 'ValidationError'` becomes `error?.name === 'validation_error'`, after `recipient_suppressed`. A check of a recipient's `status` for `invalid` alone becomes the address check of the bullet on malformed addresses below. A check of one other status becomes the same check of `error?.statusCode`, except one on `429`, which follows Step 7's rule on the rate limit. Every other error goes the way it went before. A site that never checked the answer never failed on an error: add no check.
- **Node.js, `mandrill-api`.** When `onSuccess` reads the list it gets, such as a recipient's `status`, `reject_reason`, `email`, or `_id`, the site stays, and the reason is `reads the recipient list in a callback`: a suppressed send has no list. Otherwise replace the callbacks with `const { data, error } = await posthog.emails.send(...)`. The body of `onSuccess` runs when there is no `error` or its code is `recipient_suppressed`, since the old client answered a rejected recipient as a success, and the body of `onError` runs for every other error, with `error` in place of the error body, reading `error.message`. A check of the body's `name` for `ValidationError` in `onError` becomes `error.name === 'validation_error'`, after `recipient_suppressed`. Without `onError`, the old client handled the error itself, for API and network errors alike, such as with an `onerror` method of its own that throws from inside the client's response handler, as the installed `mandrill-api` source shows. No `try` or `catch` around the call, and no caller, saw that error: it was an uncaught exception. A moved send can't fail that way, since its error reaches the code around it, where a `catch` that logs and goes on would swallow it. So the site stays, and the reason is `the old client threw its errors outside the call`. So does a site whose `onError` throws, or calls code that can throw: it threw from the same response handler. When the app replaced that method, such as `mandrill_client.onerror = (err) => { ... }`, its handler took those errors, and the site stays, with the reason `the client's onerror handler takes its errors`.
- **Python.** PostHog's SDK raises too. Replace `except ApiClientError` or `except mandrill.Error` with the PostHog exception the rewrite file names. A read of `e.status_code` stays `e.status_code`, and a read of `e.text` becomes `e.message`. Where the code checked a recipient's `status` after the call, move that branch into the `except`, as the rule above says. Where the installed client raised the HTTP library's own error on a network error, as its source shows, the old `except` saw only answers from the API, so the new `except` first raises again an error whose `code` is `network_error`. Where it raised the caught class for a network error too, `network_error` takes the same branch as every other error. A catch of `mandrill.ValidationError`, or a check of `e.text['name'] == 'ValidationError'`, becomes a check of `e.name == 'validation_error'`, after `recipient_suppressed`. A check of a recipient's `status` for `invalid` alone becomes the address check of the bullet on malformed addresses below. A check of one other status stays a check of `e.status_code`, except one on `429`, which follows Step 7's rule on the rate limit. Every other error is raised again as before.
- **Ruby.** Replace `rescue MailchimpTransactional::ApiError` or `rescue Mandrill::Error` with `rescue PostHog::EmailError`. A read of `e.status` becomes `e.status_code`, and `e.response_body` becomes `e.message`. Where the code checked a recipient's `status`, move that branch into the `rescue`, as the rule above says. Where the installed client raised the HTTP library's own error on a network error, as its source shows, the old `rescue` saw only answers from the API, so the new one first raises again an error whose `code` is `network_error`. Where it raised the rescued class for a network error too, `network_error` takes the same branch as every other error. A `rescue Mandrill::ValidationError` becomes a check of `e.name == 'validation_error'`, after `recipient_suppressed`. A check of a recipient's `status` for `invalid` alone becomes the address check of the bullet on malformed addresses below. A check of one other status becomes a check of `e.status_code`, except one on `429`, which follows Step 7's rule on the rate limit. Every other error is raised again as before.
- **PHP.** PostHog's SDK throws `PostHog\EmailError`. Where the installed SDK answered a `RequestException` in place of the list, as its source and the code's checks show, wrap the send in `try`, and run the branch of the old `instanceof RequestException` check, or of a recipient's `status` as the rule above says, in `catch (\PostHog\EmailError $e)`, with `getStatusCode()` for `getCode()` and `getMessage()` for the body. A check of the body's `name` for `ValidationError` becomes a check of `getErrorName() === 'validation_error'`, after `recipient_suppressed`. A check of a recipient's `status` for `invalid` alone becomes the address check of the bullet on malformed addresses below. A check of one other status becomes the same check of `getStatusCode()`, except one on `429`, which follows Step 7's rule on the rate limit. Every other error is handled as before. A site that never checked the answer never failed on an API error: catch `EmailError` and go on, and note the site in the plan. Read the installed SDK, with the Guzzle version in `composer.lock`, for what the send did on a connection error. Where it answered it like an API error, `network_error` takes the same branch as every other error. Where it threw it, the `catch` first throws an error whose `getErrorCode()` is `network_error` again. Where the installed SDK's send threw on an API error instead, replace the `catch` of its error with `catch (\PostHog\EmailError $e)`, and keep its branch, with the reads above.
- **Go, .NET, Elixir, and HTTP calls.** Where the code read the HTTP status, or a recipient's `status` in the body, read PostHog's error the way the rewrite file says under "The answer", and keep each branch: a status of 400 or more becomes "there is an error", and a `rejected` or `invalid` recipient follows the rule above. A branch on the body's `name` for `ValidationError` reads PostHog's error name `validation_error`, after `recipient_suppressed`. A branch on an `invalid` recipient alone becomes the address check of the bullet on malformed addresses below. A branch on one other status reads PostHog's status code, except one on `429`, which follows Step 7's rule on the rate limit. Every other error is handled as before. Where the code never read the status, the client decided, as "Code around the send" says. A client that threw or raised on a failed status: the moved site throws or raises PostHog's error the same way, in Node.js with the `if (error) throw` line of the Node.js bullet, and a catch of the client's status error, such as axios's `AxiosError` with a `response`, becomes a catch of PostHog's error that lets `network_error` through where a network failure passed it. A client that answered a failed status: the site went on after a refused send, so catch PostHog's error, log it and go on, and raise or return it when its code is `network_error`, as Step 7 says. PHP's `curl_exec` didn't raise on a network failure either: it returned `false`. A site that never checked that went on after a network failure too, so its moved site also logs `network_error` and goes on. Note the site in the plan.
- PostHog refuses a send to a suppressed address with `recipient_suppressed`, where Mailchimp Transactional answered a `rejected` recipient without an error. When the site throws or reports a failure on any error, but went on when a recipient was `rejected`, handle `recipient_suppressed` before that branch the way the site handled a rejected recipient: log it and go on. A suppressed send has no message ID, where a rejected recipient had an `_id`: when the code after the send uses the ID for more than a log line, such as returning it to its callers or storing it, the site stays, and the reason is `uses the message id of a suppressed send`, unless its callers already handle a send without an ID. Note each site that got this branch in the report.
- Mailchimp Transactional also answered a malformed address as an `invalid` recipient without an error, and PostHog's SDK reports a send it refuses as an error. When the site fails on any error but went on when a recipient was `invalid`, keep that: check the recipient's address before the send, and log and skip the send when it isn't a valid address, as the site went on. PostHog's `validation_error` also covers other invalid sends, which Mailchimp Transactional answered as errors, so the name alone can't stand for an `invalid` recipient. Note each site that got the check in its plan row and in the report.

**The answer.** Code that logged a recipient's `_id`, or stored it for the app's own use, takes PostHog's message id instead, for a send that goes out. A suppressed send has none, as "Errors" says.

**The Mailchimp Transactional client.** Keep the Mailchimp Transactional client, its import, and its key while any site or other call still uses them. The package serves more than sends: the same client also calls templates, rejects, webhooks, subaccounts, SMS, and Mailchimp Transactional's other APIs, so a call such as `messages.info` or `rejects.add` keeps it. The calls that change the main account's Rejection Denylist are `rejects.add` or `POST /api/<version>/rejects/add` without a `subaccount`, which adds an address, and the calls that take one off: `rejects.delete` or `POST /api/<version>/rejects/delete` without a `subaccount`, and `allowlists.add` or `POST /api/<version>/allowlists/add`, which also removes the address's denylist entry. List these calls with the calls that are not sends: Step 3 and Step 5 say what to do with each. The bounces that the sites still on Mailchimp Transactional add come in through the weekly re-import the report asks for, as Step 5 says under "Re-import only". A framework mailer that serves several providers, such as Anymail, Swoosh, or Bamboo, stays for the app's other mail. When nothing uses them, remove the import and the client, and keep the package and its key: the person removes them after the cutover.
