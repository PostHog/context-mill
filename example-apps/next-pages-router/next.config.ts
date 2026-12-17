import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Required to support PostHog trailing-slash API requests when proxying via postHogMiddleware
  skipTrailingSlashRedirect: true,
};

export default nextConfig;
