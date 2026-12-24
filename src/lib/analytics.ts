import type { BeforeSendEvent } from "@vercel/analytics/next";

// An id segment: a prefixed random id (ord_x8k2...), a UUID, or plain digits.
const ID_SEGMENT = /^(?:[a-z]{2,5}_[a-z0-9]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)$/i;

/** Page views carry only the path: no query string, no hash, and ids become [id]. O(length of the URL). */
export function redactAnalyticsUrl(event: BeforeSendEvent): BeforeSendEvent {
  const url = new URL(event.url);
  url.search = "";
  url.hash = "";
  url.pathname = url.pathname
    .split("/")
    // A group order link carries its secret as the segment after /group/, in a shape ID_SEGMENT does not know.
    .map((segment, i, all) => (ID_SEGMENT.test(segment) || all[i - 1] === "group" ? "[id]" : segment))
    .join("/");
  return { ...event, url: url.toString() };
}
