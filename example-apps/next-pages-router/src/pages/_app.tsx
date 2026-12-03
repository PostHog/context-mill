import "@/styles/globals.css";
import type { AppProps } from "next/app";
import { PostHogPageView, PostHogProvider } from "@posthog/next/pages";
import { AuthProvider } from "@/contexts/AuthContext";

export default function App({ Component, pageProps }: AppProps) {
  return (
    <PostHogProvider
      clientOptions={{
        api_host: "/ingest",
        debug: process.env.NODE_ENV === "development",
        // @ignoreBlockStart
        // Disable request batching and bot detection in the test environment
        request_batching: false,
        opt_out_useragent_filter: true,
        // @ignoreBlockEnd
      }}
    >
      <PostHogPageView />
      <AuthProvider>
        <Component {...pageProps} />
      </AuthProvider>
    </PostHogProvider>
  );
}
