# Mailgun account

What the migration needs from the person's Mailgun account. The agent never changes the account: it reads what the person exports or allows.

**Regions.** Mailgun's regions are separate, and every read goes to the region of the sending domain: `api.mailgun.net` for the US, `api.eu.mailgun.net` for the EU. An app in the EU region names `api.eu.mailgun.net` in its client or its config, or `mailgun.APIBaseEU` in Go, as `sdk-reference.md` says under "EU region". For such an app, use `https://api.eu.mailgun.net` in every request of this file. Each request below names both hosts.

## DNS records

A sending domain verified at Mailgun, often a subdomain such as `mg.example.com`, carries these records. The Mailgun dashboard shows the exact names and values in the domain's DNS records, under Send, then Sending, then Domains.

| Record | Name | What it does |
|---|---|---|
| `TXT` (SPF) | the sending domain itself | `v=spf1 include:mailgun.org ~all`: lets Mailgun send for the domain |
| `TXT` (DKIM) | `<selector>._domainkey`, such as `mx._domainkey`, `smtp._domainkey`, or a selector the person chose | Signs Mailgun's mail |
| `CNAME` (DKIM) | `pdk1._domainkey` and `pdk2._domainkey` | Signs Mailgun's mail, in place of the `TXT` record, when Automatic Sender Security is on |
| `CNAME` | `email`, or the domain's own tracking prefix | Open, click, and unsubscribe tracking. Points to `mailgun.org`, or `eu.mailgun.org` in the EU region |
| `MX` | the sending domain itself | `mxa.mailgun.org` and `mxb.mailgun.org` (`mxa.eu.mailgun.org` and `mxb.eu.mailgun.org` in the EU): lets Mailgun receive mail for the domain, such as for its routes |
| `TXT` (DMARC) | `_dmarc` | Optional, shared by every provider on the domain |

- PostHog's sender uses its own label for its MAIL FROM, `feedback` by default. Never give PostHog a label Mailgun uses, such as the tracking prefix `email`.
- PostHog's DKIM records have their own names, so they sit next to Mailgun's `_domainkey` records.

## Read-only key

The app's own Mailgun key is often a domain sending key, which can only send, and it can't read templates or suppressions. When the person chooses the API over the dashboard, ask them to create an API key in Mailgun (Settings, then API Security) with the role that has the fewest rights and still reads templates, suppressions, and domain settings, and a short expiry when the form offers one. Ask them to store it in `MAILGUN_READ_API_KEY` in the git-ignored env file, and write it into the plan as Step 3's plan layout says. Its last use is the suppression import in Step 5. At the end of Step 5, on every way out of it, ask the person to delete the key in Mailgun and remove its variable from the env file, and note in the plan whether they did. The report reminds them when they didn't. Never print the key, and never write it into another file.

The steps call this key the full-access provider key.

## Template content

A site whose template moves needs the content of the version it sends, the active version or the one the site names with `t:version`: Step 3 checks it, and Step 7 brings it into the code, or the person makes a template in PostHog from it when they ask for one. Before reading a template, check which Mailgun account the sending client uses, including subaccount selection via `mg.setSubaccount(...)` or the `X-Mailgun-On-Behalf-Of` header. When the sending account can't be checked (for example, it is chosen at run time or unknown), keep the site on Mailgun, and the reason is `template sending account not checked`. The API returns the content, as the Handlebars or Go source of the version's HTML. A version has no text part of its own: `t:text` makes one at send time.

**Copy from the dashboard.** In the Mailgun dashboard for that same sending account (or subaccount), open the template and the version the site sends. Ask the person to confirm the copy comes from that account, and ask for the template's name, the version's engine, its HTML content with the `{{` placeholders as they are, and its `From`, `Reply-To`, and `Subject` headers when the version sets them. When the site names the template by its id, ask for its name too, and check that the template the person opened has that id.

**Read from the API.** With the user `api` and the password `$MAILGUN_READ_API_KEY` for that same sending account (or, when reading a subaccount's templates with a parent account's read key, pass the same `X-Mailgun-On-Behalf-Of` header on each request so the `/v4/templates` fallback reads the subaccount's account templates rather than a same-named template on the parent account):

- `GET https://api.mailgun.net/v3/<domain>/templates/<name>?active=yes`, or `https://api.eu.mailgun.net` for an EU domain, reads a template of the sending domain with its active version.
- `GET https://api.mailgun.net/v3/<domain>/templates/<name>/versions/<tag>`, or `https://api.eu.mailgun.net` for an EU domain, reads the version a site names with `t:version`.
- When the domain has no template of that name, `GET https://api.mailgun.net/v4/templates/<name>?active=yes`, or `https://api.eu.mailgun.net` for an account in the EU region, reads an account template with its active version.
- `GET https://api.mailgun.net/v4/templates/<name>/versions/<tag>`, or `https://api.eu.mailgun.net` for an account in the EU region, reads the account template's version a site names with `t:version`.

The answer holds `template`, with `name`, `id`, and `version`: `{ tag, template, engine, headers, active }`. `version.template` is the content, and `version.headers` can hold `From`, `Subject`, and `Reply-To`. When the site names the template by its id, take the answer only when its `template.id` is that id: a domain template and an account template can share a name. When neither the domain's nor the account's has that id, ask the person for the template. Take `version.template`, also when the version carries `version.mjml`.

Read the person's copies where they saved them. An API answer goes only into the temporary file Step 3 writes, which is deleted as `template-to-code.md` says. Never write the content into the plan or the report.

## Tracking settings

A site that sets no open or click tracking field sends with its domain's setting, as `mapping.md` says under "Tracking".

**Ask the person.** In the Mailgun dashboard, the sending domain's settings show whether open tracking and click tracking are on, whether click tracking is HTML only, and whether unsubscribe tracking, which adds an unsubscribe footer to each email, is on. This asks about Mailgun's settings, never whether PostHog may add its pixel.

**Read from the API.** `GET https://api.mailgun.net/v3/domains/<domain>/tracking`, or `https://api.eu.mailgun.net` for an EU domain, with the user `api` and the password `$MAILGUN_READ_API_KEY`. The answer holds `tracking.open.active`, `tracking.click.active`, and `tracking.unsubscribe.active`.

For a site that sets neither `o:tracking-opens` nor `o:tracking`, open tracking off means the site's emails had no open pixel, and no answer means nobody knows whether they had one. `mapping.md` says under "Tracking" what each means for the site.

For a site that moves to a template made in PostHog, click tracking off means Mailgun didn't track the site's clicks, and no answer means nobody knows, as Step 3 says under "A template in PostHog". A send's own tracking fields override the domain's setting, as `mapping.md` says under "Tracking".

## Archive and TLS settings

A domain can post a copy of each delivered message to a URL, its `archive_to`, with no field on the send, and can require TLS for every message it delivers, its `require_tls`, including sends that set no `o:require-tls`, as `mapping.md` says under "Tracking".

**Ask the person** whether the sending domain posts a copy of each delivered message to a URL, and whether it requires TLS for delivery.

**Read from the API.** `GET https://api.mailgun.net/v4/domains/<domain>`, or `https://api.eu.mailgun.net` for an EU domain, with the user `api` and the password `$MAILGUN_READ_API_KEY` (preserving `X-Mailgun-On-Behalf-Of` when using a parent read key for a subaccount domain). The answer's `domain.archive_to` holds the URL when one is set, and `domain.require_tls` is `true` when the domain delivers only over TLS.

## Suppression list

Mailgun keeps suppression lists per sending domain. It drops a send to an address on any of them, transactional mail included. Its bounce list holds permanent failures only, such as a mailbox that doesn't exist. Take the lists of every domain the moved sites send from, and of no other domain: when the person keeps some domains' sites on Mailgun for their own suppression lists, as `mapping.md` says under "Domains", leave those domains' lists out. A re-import has no plan to name them: ask the person which sending domains' lists to import. A sending domain is the one the old code passed to Mailgun's client or API, such as `mg.example.com`, which can differ from the domain of its `from` address.

**Export from the dashboard (preferred).** In the Mailgun dashboard, the Suppressions tab of each sending domain lists Bounces, Complaints, and Unsubscribes. Ask the person to download Bounces and Complaints where the dashboard offers it, and to tell you where they saved each file. Read the header row to find the address column. When the dashboard offers no download, use the API.

**Read from the API.** With the user `api` and the password `$MAILGUN_READ_API_KEY`:

- `GET https://api.mailgun.net/v3/<domain>/bounces?limit=1000`, or `https://api.eu.mailgun.net` for an EU domain
- `GET https://api.mailgun.net/v3/<domain>/complaints?limit=1000`, or `https://api.eu.mailgun.net` for an EU domain

Each answers `{ items, paging }`, and each item holds the entry's `address`. Read the next page from the URL in `paging.next`, until a page has no items. Wait and retry on `429`.

**Map each entry.**

| Mailgun list | PostHog `reason` |
|---|---|
| Bounces | `bounce` |
| Complaints | `complaint` |

Before batching for import, merge all selected domains' Bounces and Complaints entries by address without case sensitivity (trimming surrounding whitespace). When an address appears as both `bounce` and `complaint`, on the same domain or across domains, import it as `bounce` only: PostHog deduplicates repeated addresses by the first entry it receives, and only `bounce` blocks moved transactional sends (a `complaint` entry blocks only PostHog's marketing email, as Step 5 says).

**Leave out unsubscribes.** Mailgun keeps an unsubscribe for one sending domain, or for some of its tags only, while PostHog's list covers the whole project: imported, it would block PostHog's marketing email that the recipient never unsubscribed from. They are not suppressions.

**Leave out allowlists.** An allowlist holds addresses and domains that Mailgun never adds to its bounce list. They are not suppressions.

**Unsubscribes and Step 3's question.** An unsubscribe is a recipient who clicked a Mailgun unsubscribe link, or the unsubscribe footer, in an email from the domain, for the whole domain or for the message's tags. Mailgun then skips the address on every send from that domain, or with that tag, transactional ones included. The import leaves them out, so a moved send reaches the address. When you ask Step 3's question about the suppression list, name these recipients next to the addresses added by hand or by a call: a site relies on the list when it must not mail a recipient who unsubscribed from the domain's emails, or from a tag the site sends.
