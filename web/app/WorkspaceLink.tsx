"use client";

import Link from "next/link";

export function focusWorkspace() {
  document.getElementById("workspace")?.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

// The old link disappears on navigation. Start Tab at the new view's first control.
export default function WorkspaceLink(props: React.ComponentProps<typeof Link>) {
  return <Link {...props} onNavigate={focusWorkspace} />;
}
