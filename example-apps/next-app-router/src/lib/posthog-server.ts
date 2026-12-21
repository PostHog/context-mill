import { createPostHog } from '@posthog/next';

export const { getPostHog } = createPostHog({
  options: {
    requestTimeout: 2000,
    fetchRetryCount: 0,
  },
});
