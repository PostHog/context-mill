import { postHogMiddleware } from "@posthog/next/pages";

export default postHogMiddleware({ proxy: true });

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
