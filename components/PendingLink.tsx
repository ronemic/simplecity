"use client";

import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from "react";
import { Loader2 } from "lucide-react";
import Link from "@/components/SiteNavigation";
import { useSearchParams } from "next/navigation";
import { useSitePathname as usePathname, useSiteRouter as useRouter } from "@/components/SiteNavigation";
import { useEffect, useState } from "react";
import { normalizeLocale, t } from "@/lib/i18n";
import { cn } from "@/lib/utils/cn";

function shouldIgnoreClick(event: MouseEvent<HTMLAnchorElement>) {
  return (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.altKey ||
    event.ctrlKey ||
    event.shiftKey
  );
}

function normalizeHref(href: string) {
  const url = new URL(href, "http://simplecity.local");
  return `${url.pathname}${url.search}`;
}

// The default label only renders after a click, so reading the document's
// language here never differs between the server and client render.
function defaultPendingLabel() {
  return t(normalizeLocale(typeof document === "undefined" ? null : document.documentElement.lang), "loading");
}

type PendingLinkProps = {
  href: string;
  children: ReactNode;
  className?: string;
  pendingLabel?: string;
  mode?: "inline" | "overlay";
  contentClassName?: string;
  // Leave unset for Next's default: dynamic pages prefetch only down to their
  // loading.tsx. `true` renders the whole page on the server for every link
  // that scrolls into view, which floods the server with renders.
  prefetch?: boolean;
} & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "children" | "className" | "onClick">;

export function PendingLink({
  href,
  children,
  className,
  pendingLabel,
  mode = "inline",
  contentClassName,
  prefetch,
  tabIndex,
  ...rest
}: PendingLinkProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, setPending] = useState(false);
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  const disabled = rest["aria-disabled"] === true || rest["aria-disabled"] === "true";

  useEffect(() => {
    if (!pending || !pendingHref) return;

    const currentHref = `${pathname}${searchParams.toString() ? `?${searchParams.toString()}` : ""}`;
    if (currentHref === pendingHref) {
      const timer = window.setTimeout(() => {
        setPending(false);
        setPendingHref(null);
      }, 0);
      return () => window.clearTimeout(timer);
    }
  }, [pending, pendingHref, pathname, searchParams]);

  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    if (disabled) {
      event.preventDefault();
      return;
    }
    if (shouldIgnoreClick(event)) return;

    event.preventDefault();
    setPendingHref(normalizeHref(href));
    setPending(true);
    router.push(href);
  }

  return (
    <Link
      href={href}
      prefetch={prefetch}
      onClick={handleClick}
      aria-busy={pending}
      tabIndex={disabled ? -1 : tabIndex}
      className={cn(
        className,
        "relative",
        mode === "overlay" && "overflow-hidden",
        pending && "pointer-events-none"
      )}
      {...rest}
    >
      {mode === "overlay" ? (
        <>
          <span className={cn("inline-flex items-center gap-2 transition-opacity", pending && "opacity-0", contentClassName)}>
            {children}
          </span>
          {pending ? (
            <span className="absolute inset-0 flex items-center justify-center gap-2 rounded-[inherit] bg-white/80 text-sm font-semibold text-black/70 backdrop-blur-sm">
              <Loader2 aria-hidden className="h-4 w-4 animate-spin text-civic" />
              <span className="sr-only">{pendingLabel || defaultPendingLabel()}</span>
            </span>
          ) : null}
        </>
      ) : (
        <>
          <span className={cn("inline-flex items-center gap-2 transition-opacity", pending && "opacity-0", contentClassName)}>
            {children}
          </span>
          {pending ? (
            <span className="absolute inset-0 flex items-center justify-center text-current">
              <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
              <span className="sr-only">{pendingLabel || defaultPendingLabel()}</span>
            </span>
          ) : null}
        </>
      )}
    </Link>
  );
}
