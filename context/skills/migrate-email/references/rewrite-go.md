---
title: Send with posthog-go
description: The PostHog side of a moved site in Go
---

# Send with posthog-go

For a site in Go.

## Install

`go get github.com/posthog/posthog-go/v2@latest`, and import `posthog "github.com/posthog/posthog-go/v2"`. If `go.mod` already requires `github.com/posthog/posthog-go` (v1), run `go get github.com/posthog/posthog-go@latest` instead and keep its import path. Run `go mod tidy` only after the sites import it, in Step 8: before that, it removes the new requirement.

## The client

```go
client, err := posthog.NewWithConfig(os.Getenv("POSTHOG_PROJECT_TOKEN"), posthog.Config{
    Endpoint:     os.Getenv("POSTHOG_HOST"),
    SecretKey:    os.Getenv("POSTHOG_PROJECT_SECRET_API_KEY"),
    MigratedFrom: "<provider>", // only when posthog.Config has it
})
```

- With `SecretKey` set, the client starts polling flag definitions from `Endpoint` with it as soon as it's built, and there is no option to turn that off. Give the key the feature flag read scope too, or it logs a failed poll each time. Tell the person.
- The app host option is `AppHost`.
- Close the client when the app exits.

## The send

- Code send: `client.Emails().Send(ctx, posthog.CodeEmail{To, TemplateKey, Subject, HTML, Text, DistinctID, IdempotencyKey})`, with `From`, `ReplyTo`, `Sensitive`, and `Tracking` optional. `Tracking` takes `posthog.EmailTrackingOn()`, `posthog.EmailTrackingOff()`, or `posthog.EmailTrackingWith(posthog.EmailTrackingOptions{Opens, Clicks, Engagement})` with `posthog.Ptr` values. Open tracking off is `Tracking: posthog.EmailTrackingWith(posthog.EmailTrackingOptions{Opens: posthog.Ptr(false)})`. `CaptureEngagement` is deprecated: use `Tracking: posthog.EmailTrackingWith(posthog.EmailTrackingOptions{Engagement: posthog.Ptr(false)})`. Sensitive is `Sensitive: posthog.Ptr(true)`.
- Files: `Attachments: []posthog.EmailAttachment{{Filename: ..., Content: ..., ContentType: ..., ContentID: ...}}`, up to 10, with `ContentType` and `ContentID` optional. `Content` is a `[]byte`: decode a Base64 string first with `base64.StdEncoding.DecodeString`, and pass text as `[]byte(text)`. A release whose send has no attachments field doesn't take files yet: upgrade as Step 7 says, and when the latest release has none either, the site stays.
- Template send: `client.Emails().Send(ctx, posthog.TemplateEmail{To, TemplateID, TemplateData, DistinctID, IdempotencyKey})`.
- Scheduled time: `ScheduledAt`, a `time.Time`, on `posthog.CodeEmail` and `posthog.TemplateEmail`.
- Batch: `client.Emails().Batch(ctx, ...)` with a `posthog.CodeEmailBatch` or a `posthog.TemplateEmailBatch`, whose `Recipients` are `posthog.BatchRecipient` values with `To` and optional `DistinctID`, `TemplateData`, and `IdempotencyKey`. It answers a `*posthog.SendBatchResult` with a result per recipient. Both come with newer releases, as `7-rewrite.md` says under "Set up the SDK": check the installed package for them, and read their exact arguments and answer there.
- `ReplyTo` is a `[]string`, a list of addresses: wrap one address as `[]string{addr}`.
- A site with no `context.Context` passes `context.Background()`.

## A deadline

For a site whose request had its own deadline, as `7-rewrite.md` says under "Set up the client":

- `Send` keeps to its context: pass a context with the site's deadline over the whole send, never one the code set for each try, which is `EmailRequestTimeout`, as Step 7 says, such as `ctx, cancel := context.WithTimeout(ctx, 5*time.Second)` and `defer cancel()`, and set `MaxRetries: posthog.Ptr(0)` on the email when the code never retried the request, as Step 7 says. A context the caller can cancel cancels the send the same way.
- The client also ends each request at its `EmailRequestTimeout`. A deadline up to that timeout needs no client of its own. A longer one needs a client of its own with `EmailRequestTimeout` set to it, or the send fails before the site's deadline.
- `posthog.Config`'s `EmailRequestTimeout` is the time each email request may take, 15 seconds by default, and `EmailRequestMaxRetries` its retries, 2 by default.
- The email send uses `posthog.Config`'s `Transport`. A limit the request set on its `http.Transport`, such as a `net.Dialer`'s `Timeout` in its `DialContext`, `TLSHandshakeTimeout`, or `ResponseHeaderTimeout`, is kept by giving the email client that transport, or one with the same limits, as `Transport`. Such a client is one of its own, like a client for a longer deadline.

## The answer

- The send returns a `*posthog.SendEmailResult` and an error. `ID` is the message ID.
- An API error is a `*posthog.EmailError`: read it with `errors.As`. `Code` is PostHog's error code, such as `recipient_suppressed`, `Name` is one of the coarse names that `7-rewrite.md` lists under "What every SDK's send takes and answers", and `StatusCode` is the HTTP status.
- Suppressed recipient: `var emailErr *posthog.EmailError` and `if errors.As(err, &emailErr) && emailErr.Code == "recipient_suppressed"`.
- A send with files returns an `*posthog.EmailError` with `invalid_attachment` (a blank filename or an empty file), `too_many_attachments`, or `message_too_large` before any request, and with `attachment_upload_failed` when a file's upload failed, whose `StatusCode` is the file storage's status. Each sends nothing. A `network_error` from an upload whose answer broke off midway carries the storage's status in `StatusCode` too. Check that code before any branch on a status or an error name, as `7-rewrite.md` says under "Rewrite each site".
- Every error from the send is a `*posthog.EmailError`: also a network error that is left after the retries, with the code `network_error`, and a bad argument, with a code that starts with `invalid_`. `Message` is there too.
- An error PostHog answered with a wait carries it as `RetryAfter`, a `time.Duration`; it is `0` when PostHog named none.

## Check

`go build ./...` and `go vet ./...`.
