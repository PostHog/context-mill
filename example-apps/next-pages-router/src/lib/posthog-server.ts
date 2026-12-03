import { createPostHog } from '@posthog/next/pages';

export const { getPostHog } = createPostHog({
  options: {
    requestTimeout: 2000,
    fetchRetryCount: 0,
  },
});
