# SMTP account

What the migration needs from the account behind the SMTP host. SMTP is only how the app hands mail over: the provider that runs the host, found from the table in `sdk-reference.md`, holds the DNS records and any suppression list. The agent never changes that account: it reads what the person exports or tells it.

Name that provider in the plan, such as `SMTP host: smtp.mailgun.org (Mailgun)`. When the host comes from a variable with no value in the repository, ask the person which provider runs it. The steps say "the provider" for it.

**Region.** The agent sends no request to the provider: the person reads its dashboard. When the host is regional, as `sdk-reference.md` says, the domain records and the suppression list belong to the account in that region. Tell the person to open the provider's dashboard in that region. For Amazon SES, open the console in the region the host names, such as `eu-west-1` for `email-smtp.eu-west-1.amazonaws.com`: SES keeps the suppression list per region. An app that sends through hosts in several regions has a list in each one. Read every region the app's hosts use.

## DNS records

A domain that sends through an SMTP provider carries that provider's records. Keep all of them until the cutover is done, and longer when the domain also gets or sends normal mail. The provider's dashboard shows the exact names, under its domain or sender settings.

| Record | Usual name | What it does |
|---|---|---|
| `TXT` (SPF) | The domain, or the provider's return-path label | Names the servers that may send for the domain, with an `include:` of the provider |
| `TXT` or `CNAME` (DKIM) | `<selector>._domainkey` | Signs the provider's mail. The selector is the provider's own |
| `CNAME` or `MX` | A return-path or bounce label, such as `bounce`, `pm-bounces`, or `em<digits>` | The provider's MAIL FROM, where its bounces go |
| `CNAME` | A tracking label | Link and open tracking, only when it is set up |
| `MX` | The domain | Where the domain's own mail arrives, when it has mailboxes |
| `TXT` (DMARC) | `_dmarc` | Shared by every provider on the domain |

- PostHog's sender uses its own label for its MAIL FROM, `feedback` by default. Never give PostHog a label the provider already uses. Check the domain's records for that label first.
- PostHog's DKIM records have their own selector names, so they sit next to the provider's `_domainkey` records.
- Keep the one `_dmarc` record. Never add a second one.
- A domain whose SPF record names the provider's `include:` keeps it. Merge PostHog's include into that record: a domain has one SPF record.
- **Gmail, Google Workspace, Microsoft 365, and other mailbox providers.** The domain's MX, SPF, and DKIM records also carry the person's normal mail. They stay after the cutover. Never suggest removing one.
- **A server the person runs.** Its records are what the person set up, such as an `A` record for the host, an SPF entry for its address, and its own DKIM selector. Keep them, and ask the person when you can't tell which labels it uses.

## Read-only key

A read key is usually not needed. The SMTP password sends mail and reads nothing. The templates are in the app's code, and the suppression list, when the provider keeps one, comes from its dashboard export. Don't ask for a key to the provider's API: this skill has no reference for it, and the steps never need one. The run creates no full-access provider key, so the plan gets no line for one, and Step 5 has no key to delete.

## Template content

SMTP stores no templates, so there is no template content to read from the provider. The content of each site is in the app's code, or in its template files, such as Handlebars views or `email-templates` folders. Read those in the repository.

A template the provider renders because a header names it stays with its site, so its content needs no check.

## Provider settings behind the host

Provider-level settings behind an SMTP host still apply to SMTP sends even when the code sets no provider header. Because this skill uses no provider API key, ask the person once per SMTP host (together with the open and click tracking question below) for the settings that affect delivery:

- **Sandbox or non-delivering servers (any provider host and every environment, including staging):** whether any environment uses a non-delivering SMTP sandbox, such as a Postmark server whose `DeliveryType` is `Sandbox` (or `POSTMARK_API_TEST` credentials), an Amazon SES account in sandbox mode, or a sandbox testing SMTP host (such as `sandbox.smtp.mailtrap.io`). Preserve non-delivery for sandbox environments as `mapping.md` says under "Code around the send" instead of switching them to real PostHog delivery unless the person explicitly accepts real delivery in that environment.
- **Mailgun (`smtp.mailgun.org`, `smtp.eu.mailgun.org`):** for each sending domain, whether `require_tls` is `true`, whether unsubscribe tracking adds a footer, and whether `archive_to` is set. PostHog has no matching strict-TLS requirement, unsubscribe footer, or archive-URL copy, so affected sites stay on SMTP as `mapping.md` says under "Calls".
- **Amazon SES (`email-smtp.*.amazonaws.com`):** check both account-level settings and each sending identity's default configuration set:
  - whether strict TLS (`DeliveryOptions.TlsPolicy: REQUIRE`), a delivery retry expiry (`DeliveryOptions.MaxDeliverySeconds` below 50400), S/MIME signing, or Mail Manager archiving is set;
  - whether Auto Validation is effectively enabled, checking both the account-level `SuppressionAttributes.ValidationAttributes` and any configuration-set `SuppressionOptions.ValidationOptions` override (when account-level Auto Validation is enabled and the default configuration set does not override it to `DISABLED`, the route inherits Auto Validation and stays on SMTP);
  - the route's effective `SuppressedReasons` (the default configuration set's `SuppressionOptions.SuppressedReasons` when set, else the account's `SuppressionAttributes.SuppressedReasons`): import `BOUNCE` entries only when at least one moved route's effective `SuppressedReasons` includes `BOUNCE`, and treat any route whose effective `SuppressedReasons` omits `BOUNCE` (including `[]` or `['COMPLAINT']` alone) as no-bounce-suppression in the suppression-boundary check below;
  - whether sending is turned off, shut down, or in sandbox mode, and whether any IAM policy on the SMTP user, identity authorization policy, permissions boundary, or service control policy (in repository IaC or outside the code) restricts `ses:SendRawEmail` (or a wildcard covering it) by `Resource` ARN or any `Condition` (such as `ses:Recipients`, `ses:FromAddress`, `ses:FromDisplayName`, `ses:FeedbackAddress`, or `aws:SourceIp`). Affected sites stay on SMTP as `mapping.md` says under "Calls".

## Open tracking

An SMTP server adds no open pixel on its own. A provider behind the host adds one only when its open tracking is on, by its own setting, such as SendGrid's tracking settings, Mailgun's tracking for the sending domain, Postmark's open tracking for the message stream, or, in Amazon SES, a configuration set that records opens, named by the sends or set as the sending identity's default, or the account's Virtual Deliverability Manager engagement tracking, unless the configuration set the sends use turns that engagement tracking off. Click tracking sits next to open tracking in each of these settings, and SES records clicks in the same configuration set or engagement tracking. Over SMTP, a send sets its own tracking only in a provider header, such as SendGrid's `X-SMTPAPI` or Amazon SES's `X-SES-CONFIGURATION-SET`, and a header keeps its site, as `mapping.md` says, so a site that moves followed the provider's setting. Ask the person once, for each host the moved sites use, whether open tracking and click tracking were on for these sends, in one question: this asks about the provider's settings, never whether PostHog may add its pixel. A host with no provider behind it, such as the company's own mail server, and open tracking that was off or never set up mean the site's emails had no open pixel, and no answer means nobody knows whether they had one: either way the site moves with opens off, as Step 3 says under "Opens the provider didn't track". When the host tracked clicks, or nobody knows, PostHog counts no clicks for a site that moves, as `mapping.md` says under "Tracking".

## Suppression list

Whether there is a list depends on the provider behind the host.

**Providers that keep one.** Sending services keep a list of addresses that hard-bounced or complained, and skip them on every send: SendGrid, Mailgun, Postmark, Resend, Brevo, Mailjet, SparkPost, Mandrill, and Amazon SES. Ask the person to export it from the provider's dashboard as a CSV file, and to tell you where they saved each file. Read the header row to find the address column and the column that says why each address is on the list. Don't read it from the provider's API: this skill has no key for it.

**Providers that keep none.** Gmail, Google Workspace, Microsoft 365, Zoho Mail, and other mailbox providers, and a server the person runs, keep no list to export. When no host's provider keeps a list (across this run and any earlier SMTP migration runs recorded in `posthog-migrate-email-smtp-report.md`), record the list as empty: `- [x] suppressions — empty list: <provider> keeps no suppression list`. When the app keeps its own list of bounced addresses, such as a column it sets from bounce mail, that list stays in the app and its sends keep checking it. Such a host adds nothing to re-import while its sites stay, so the report's weekly re-import leaves it out, as "For the report" says. To tell whether the provider keeps no suppression list at all, as Step 3 and Step 5 ask, in a migration or a re-import alone, check both the hosts in `posthog-migrate-email-smtp-report.md` (asking the person to confirm them on a re-import, and stopping before importing when no report exists and they can't say) and each host from the app's SMTP settings and its provider as `sdk-reference.md` says: it keeps none at all only when no host's provider keeps a list.

**Suppression boundaries across SMTP routes.** PostHog keeps one suppression list per project. Before classifying routes in a full migration, read any existing `posthog-migrate-email-smtp-report.md` at the project root for every SMTP host earlier runs moved (both suppression-backed hosts and no-suppression hosts, since an earlier route's SMTP config may have been removed after cutover; when moved SMTP sends already exist without a report or without that host list, ask the person once which hosts earlier runs moved from, and if they can't say, every site stays on SMTP with the reason `earlier migration hosts not checked`). Carry every previously moved host (both suppression-backed and no-suppression) into the plan and replacement report alongside this run's hosts. Whenever the combined moved sites (this run plus earlier runs) span more than one SMTP route and at least one route's provider keeps a suppression list (including mixing a suppression-backed host with a no-suppression host such as a self-hosted server or mailbox provider, or mixing two suppression-backed hosts), importing any host's bounces into PostHog's single project list causes PostHog to refuse moved sends from the other routes with `recipient_suppressed` for addresses those routes previously delivered to. Tell the person so, and ask once whether all those routes' moved sites (including previously moved no-suppression routes) may share one PostHog suppression list. When they say no, keep every site whose route would share PostHog's list with another host's suppression list on SMTP with the reason `SMTP route <host> keeps its own suppression boundary`: when no earlier run moved sites, ask which one host's sites move (or move only no-suppression routes when no suppression-backed route moves); when earlier runs moved only no-suppression routes, only additional no-suppression routes can move and every suppression-backed route stays; when earlier runs moved one suppression-backed host (and no other route), only additional sites on that same host can move; and when earlier runs already mixed multiple routes with a suppression-backed host, every site moving in this run stays with that reason. On a full migration or re-import, import lists only for the suppression-backed hosts in the confirmed set (never trying to export from a recorded no-suppression host), and never add a host whose sites all stayed across every run.

**Sites that rely on the list.** Step 3 asks which moving sites rely on the provider's list to stop mailing an address someone added to it. Ask it only about the sites whose host's provider keeps a list, and name that provider in the reason, such as `relies on Mailgun's suppression list`. A site whose host's provider keeps none, such as a mailbox provider or a server the person runs, has no list to rely on, so the question leaves it out. An SMTP send makes no call that adds an address to the provider's list: an address there was added by the provider after a bounce or a complaint, by hand in its dashboard, or by a call to its own API, which `mapping.md` sorts under "Calls that change the suppression list".

**Map each entry.**

| Entry on the provider's list | PostHog `reason` |
|---|---|
| Hard bounce, permanent failure, invalid or unknown address | `bounce` |
| Spam complaint or spam report | `complaint` |
| An address the person added by hand | `manual` |

When the export doesn't say why an address is on the list, ask the person which kind the file holds. For Amazon SES exports, filter rows by the moved routes' effective `SuppressedReasons`: omit `BOUNCE` entries whenever no moved route's effective `SuppressedReasons` includes `BOUNCE` (such as a configuration set with `SuppressedReasons: ['COMPLAINT']` or `[]`), and omit `COMPLAINT` entries when no moved route suppresses complaints. Before batching for import across one or more exports, merge entries by email address without case sensitivity (trimming surrounding whitespace) and import an address as `bounce` whenever any included entry is a hard bounce (`bounce` beats `complaint` and `manual`), because PostHog deduplicates repeated addresses by the first entry it receives and only `bounce` blocks moved transactional sends.

**Leave out the other entries.**

- **Soft bounces, deferrals, and blocks** are temporary refusals by a receiving server. The provider retries those addresses, and so does PostHog.
- **Unsubscribes** are marketing preferences, and PostHog's opt-outs apply to marketing messages only. Some providers also stopped transactional mail to them. Once the sends move, these addresses get transactional email again. Count them, as "For the report" says.

## For the report

- Every moved SMTP host across this run and any earlier `posthog-migrate-email-smtp-report.md` (or confirmed by the person when moved sends exist without a report), tagging each host as either **suppression-backed** (with effective suppression reasons recorded for Amazon SES, such as `BOUNCE` and/or `COMPLAINT`, so re-imports and later runs filter reasons accurately and know whether a route suppressed bounces) or **no-suppression** (carried forward so later migrations include already-moved self-hosted, mailbox, or non-bounce-suppressing routes in shared-list consent checks even after their SMTP config is removed, and skipped by re-imports). Step 9 replaces the migration report, so carrying every previously moved host keeps all suppression boundaries intact across runs.
- The number of unsubscribes in the export that the import left out, as "Leave out the other entries" says. Write the count, never an address.
- Each host whose provider keeps no list, as "Providers that keep none" says, as `no re-import for <host>: <provider> keeps no suppression list, so the report asks for no weekly or final re-import for the sites that stay on it, and none at all when every site that stays sends through such a host`.
