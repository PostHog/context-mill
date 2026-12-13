---
title: Send with posthog-php
description: The PostHog side of a moved site in PHP
---

# Send with posthog-php

For a site in PHP, such as in a Laravel or Symfony app. A site that sends through Laravel's mailer stays on the provider: the provider's `mapping.md` says so.

## Install

`composer require posthog/posthog-php`, which installs or upgrades it to the latest release that the project's constraints allow. Raise the constraint in `composer.json` when it holds the package back.

The send needs PHP's curl extension, which Composer doesn't ask for: without it every send fails with the code `missing_curl`. Add `"ext-curl": "*"` to `require` in `composer.json`, so an install where it's missing fails instead. When the app's Dockerfile, buildpack, or server setup doesn't show that it installs the extension, such as the official `php` Docker image, which has it built in, or a `php-curl` or `php8.3-curl` package, note it for the report's "Before cutover" list: `before cutover: enable ext-curl where the app runs`.

## The client

```php
use PostHog\Client;

$posthog = new Client(
    getenv('POSTHOG_PROJECT_TOKEN') ?: null,
    [
        'host' => getenv('POSTHOG_HOST') ?: null,
        'migrated_from' => '<provider>', // only when the options take it
    ],
    loadFeatureFlags: false,
    secretKey: getenv('POSTHOG_PROJECT_SECRET_API_KEY') ?: null,
);
```

- Give email its own client, as above, and leave the app's `PostHog::init` as it is: calling `PostHog::init` again replaces the client the app's captures use. With a secret key, a client loads flag definitions with it when it starts, so the email client is built with `loadFeatureFlags: false`, which also keeps the key off a proxy.
- Create it once, such as in a service container binding, and use it where the sites send.
- The app host option is `app_host`.
- Read the env variables the way the app reads its provider key, such as `env()` or `$_ENV` in a framework.

## The send

- Code send: `$posthog->emails()->send(['to' => ..., 'template_key' => ..., 'subject' => ..., 'html' => ..., 'text' => ..., 'distinct_id' => ..., 'idempotency_key' => ...])`, with `'from'`, `'reply_to'`, `'sensitive'`, and `'tracking'` optional. `'tracking'` takes `true`, `false`, or an array with `'opens'`, `'clicks'`, and `'engagement'`. Open tracking off is `'tracking' => ['opens' => false]`. `'capture_engagement'` is deprecated: use `'tracking' => ['engagement' => false]`. Sensitive is `'sensitive' => true`.
- `'reply_to'` takes one address or a list of addresses.
- Files: `'attachments' => [['filename' => ..., 'content' => ..., 'content_type' => ..., 'content_id' => ...]]`, up to 10, with `'content_type'` and `'content_id'` optional. `'content'` is the file's raw bytes as a string, such as `file_get_contents()` gives. A Base64 string is sent as its text, so decode it first with `base64_decode()`. A release whose send has no attachments field doesn't take files yet: upgrade as Step 7 says, and when the latest release has none either, the site stays.
- Template send: `$posthog->emails()->send(['to' => ..., 'template_id' => ..., 'template_data' => [...], 'distinct_id' => ..., 'idempotency_key' => ...])`.
- Scheduled time: `'scheduled_at'`, a `DateTimeInterface` or an ISO 8601 string with a UTC offset, in either form.
- Batch: `$posthog->emails()->batch([...])`, with the code form's keys, or `'template_id'` and `'template_data'`, and `'recipients'`, each with `'to'` and optional `'distinct_id'`, `'template_data'`, and `'idempotency_key'`. It answers a `SendBatchResult` with a result per recipient. Both come with newer releases, as `7-rewrite.md` says under "Set up the SDK": check the installed package for them, and read their exact arguments and answer there.

## A deadline

For a site whose request had its own deadline, as `7-rewrite.md` says under "Set up the client":

- The client option `'email_request_timeout_ms'` is the time each email request may take, 15000 by default, and `'email_request_max_retries'` its retries, 2 by default. A send's `'max_retries' => 0` turns its retries off.
- The send takes no deadline of its own, so a deadline needs a client of its own with `'email_request_timeout_ms'` set to it.

## The answer

- The send returns a `SendEmailResult`. `getId()` is the message ID.
- On an API error it throws `PostHog\EmailError`. `getErrorCode()` is PostHog's error code, a string such as `recipient_suppressed`, `getErrorName()` is one of the coarse names that `7-rewrite.md` lists under "What every SDK's send takes and answers", and `getStatusCode()` is the HTTP status.
- Suppressed recipient: `catch (\PostHog\EmailError $e)` with `if ($e->getErrorCode() === 'recipient_suppressed')`.
- A send with files throws `PostHog\EmailError` with `invalid_attachment`, `too_many_attachments`, or `message_too_large` before any request, and with `attachment_upload_failed` when a file's upload failed, whose `getStatusCode()` is the file storage's status. Each sends nothing. Check that code before any branch on a status or an error name, as `7-rewrite.md` says under "Rewrite each site". posthog-php doesn't refuse a blank filename before the request: PostHog does.
- It throws the same `PostHog\EmailError` for a network error that is left after the retries, with the code `network_error`, and for a bad argument, with a code that starts with `invalid_`. `getMessage()` is there too.
- An error PostHog answered with a wait carries it as `$e->getRetryAfterMs()`, in milliseconds; it is `null` when PostHog named none.

## Check

`php -l` on each changed file, and the project's static analyzer on the whole project when it has one, such as PHPStan or Psalm.
