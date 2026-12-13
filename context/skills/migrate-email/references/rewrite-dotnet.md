---
title: Send with the PostHog .NET SDK
description: The PostHog side of a moved site in C# or F# on .NET
---

# Send with the PostHog .NET SDK

For a site in C# or F# on .NET. A site that sends through a mailer library, such as FluentEmail, stays on the provider: the provider's `mapping.md` says so.

## Install

`dotnet add package PostHog`, which adds its latest release.

## The client

Set these on `PostHogOptions`:

- `SecretKey`, from `POSTHOG_PROJECT_SECRET_API_KEY`. Read it where the app reads its provider key, such as an environment variable, user secrets, or `appsettings.json` with the value from the environment.
- `MigratedFrom`, set to `<provider>`, only when `PostHogOptions` has it.
- `AppHost`, the app host option.

Create a `PostHogClient` of its own for email, also when the app registers PostHog with ASP.NET's `builder.AddPostHog()`. That registration is the app's own client, and the `IPostHogEmails` it registers is that client's `Emails`, so setting `PostHog:SecretKey` there would change the app's client. Leave the app's `PostHog` configuration as it is:

```csharp
var emailClient = new PostHogClient(new PostHogOptions
{
    ProjectToken = configuration["POSTHOG_PROJECT_TOKEN"],
    HostUrl = new Uri(string.IsNullOrWhiteSpace(configuration["POSTHOG_HOST"]) ? "https://us.i.posthog.com" : configuration["POSTHOG_HOST"]!),
    SecretKey = configuration["POSTHOG_PROJECT_SECRET_API_KEY"],
    MigratedFrom = "<provider>", // only when PostHogOptions has it
});
```

Create it once, such as in a singleton class of the app's own that holds it, and send with `emailClient.Emails`, the `emails` below. Never inject the `IPostHogEmails` that `AddPostHog()` registers for these sites.

With `SecretKey` set, the client loads flag definitions from its host with it when it evaluates a flag. A client that only sends email never evaluates one, so it needs no other setting.

## The send

- Code send: `await emails.SendAsync(new SendCodeEmailOptions { To, TemplateKey, Subject, Html, Text, DistinctId, IdempotencyKey })`, with `From`, `ReplyTo`, `Sensitive`, and `Tracking` optional. `Tracking` takes `EmailTracking.All`, `EmailTracking.None`, or `new EmailTracking { Opens, Clicks, Engagement }`. Open tracking off is `Tracking = new EmailTracking { Opens = false }`. `CaptureEngagement` is deprecated: use `Tracking = new EmailTracking { Engagement = false }`. Sensitive is `Sensitive = true`.
- Files: `Attachments = [new EmailAttachment { Filename = ..., Content = ..., ContentType = ..., ContentId = ... }]`, from `PostHog.Emails`, up to 10, with `ContentType` and `ContentId` optional. `Content` is the bytes, a `byte[]` or `ReadOnlyMemory<byte>`: decode a Base64 string first with `Convert.FromBase64String`, and pass text as `Encoding.UTF8.GetBytes(text)`. A release whose send has no attachments field doesn't take files yet: upgrade as Step 7 says, and when the latest release has none either, the site stays.
- Template send: `await emails.SendAsync(new SendTemplateEmailOptions { To, TemplateId, TemplateData, DistinctId, IdempotencyKey })`.
- Scheduled time: `ScheduledAt`, a `DateTimeOffset`, on `SendCodeEmailOptions` and `SendTemplateEmailOptions`.
- Batch: `await emails.BatchAsync(...)` with a `SendCodeBatchOptions` or a `SendTemplateBatchOptions` and its recipients. It answers a `SendBatchResult` with a result per recipient. A class of the app's own that implements `IPostHogEmails`, such as a test fake, needs `BatchAsync` too. Both come with newer releases, as `7-rewrite.md` says under "Set up the SDK": check the installed package for them, and read their exact arguments and answer there.
- `ReplyTo` is a list, and `TemplateId` is a `Guid`.
- There is no synchronous send. A site in a method that is not `async` and doesn't return the send's `Task` stays, with the reason `synchronous .NET send`, unless the person agrees to make the method and its callers `async`. Never block on `SendAsync` with `.Result` or `.Wait()`.

## A deadline

For a site whose request had its own deadline, as `7-rewrite.md` says under "Set up the client":

- `SendAsync` keeps to its cancellation token: pass one with the site's deadline over the whole send, never one the code set for each try, which is `EmailRequestTimeout`, as Step 7 says, such as from `using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5))`, and set `MaxRetries = 0` on the email options when the code never retried the request, as Step 7 says. A token the caller can cancel, such as a request's `HttpContext.RequestAborted`, cancels the send the same way.
- The client also ends each request at its `EmailRequestTimeout`. A deadline up to that timeout needs no client of its own. A longer one needs a client of its own with `EmailRequestTimeout` set to it, or the send fails before the site's deadline.
- The client's `HttpClient` also ends each request at 100 seconds, .NET's default. A deadline longer than 100 seconds can't be kept: the site stays, as Step 7 says.
- `PostHogOptions.EmailRequestTimeout` is the time each email request may take, 15 seconds by default, and `EmailRequestMaxRetries` its retries, 2 by default.

## The answer

- The send returns a `SendEmailResult`. `Id` is the message ID, a `string`.
- On an API error it throws `EmailException`. `Code` is PostHog's error code, such as `recipient_suppressed`, `Name` is one of the coarse names that `7-rewrite.md` lists under "What every SDK's send takes and answers", and `StatusCode` is the HTTP status.
- Suppressed recipient: `catch (EmailException e) when (e.Code == "recipient_suppressed")`.
- A send with files throws `ArgumentException` for a missing file, a blank `Filename`, or an empty `Content`, and `EmailException` with `too_many_attachments` or `message_too_large`, all before any request, and with `attachment_upload_failed` when a file's upload failed, whose `StatusCode` is the file storage's status. Each sends nothing. Check that code before any branch on a status or an error name, as `7-rewrite.md` says under "Rewrite each site".
- It throws the same `EmailException` for a network error that is left after the retries, with the code `network_error`. `Message` is there too.
- An error PostHog answered with a wait carries it as `e.RetryAfter`, a `TimeSpan?`; it is `null` when PostHog named none.
- A bad argument throws `ArgumentException`, before any request.

## Check

`dotnet build` on the solution or the project that holds the sites.
