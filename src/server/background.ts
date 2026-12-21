import { after } from "next/server";

/**
 * Runs work after the response is sent. Inside a request, Next.js `after` keeps a serverless
 * function alive until the work finishes; outside one (tests, scripts) the work starts at once
 * without blocking. Failures are logged and never thrown: background work must not break a request.
 */
export function runAfterResponse(label: string, task: () => Promise<unknown>): void {
  const run = () => task().catch((error: unknown) => console.error(`${label} failed`, error));
  try {
    after(run);
  } catch {
    void run();
  }
}
