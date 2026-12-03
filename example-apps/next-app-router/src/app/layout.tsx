import type { Metadata } from "next";
import { PostHogPageView, PostHogProvider } from "@posthog/next";
import "./globals.css";
import { AuthProvider } from "@/contexts/AuthContext";
import Header from "@/components/Header";

export const metadata: Metadata = {
  title: "Burrito Consideration App",
  description: "Consider the potential of burritos",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>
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
            <Header />
            <main>{children}</main>
          </AuthProvider>
        </PostHogProvider>
      </body>
    </html>
  );
}
