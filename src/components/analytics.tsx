"use client";

import { Analytics } from "@vercel/analytics/next";

import { redactAnalyticsUrl } from "@/lib/analytics";

/** beforeSend is a function, so it must be given from client code. */
export function VercelAnalytics() {
  return <Analytics beforeSend={redactAnalyticsUrl} />;
}
