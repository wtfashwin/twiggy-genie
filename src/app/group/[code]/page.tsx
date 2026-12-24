import type { Metadata } from "next";
import { Suspense } from "react";

import { JoinGroup } from "./join";

// The link is a secret while the group is open: keep it out of search results and out of any Referer header.
export const metadata: Metadata = {
  title: "Join a group order · Twiggy Genie",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function GroupPage() {
  return (
    <Suspense>
      <JoinGroup />
    </Suspense>
  );
}
