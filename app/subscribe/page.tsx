import type { Metadata } from "next";
import { cookies } from "next/headers";
import { SubscribeForm } from "@/components/SubscribeForm";
import {
  JURISDICTION_PREFERENCE_COOKIE,
  normalizeJurisdictionSelection
} from "@/lib/config/jurisdictions";
import { publicEmailJurisdictionOptions } from "@/lib/email/subscriptions";
import { LOCALE_COOKIE, normalizeLocale, t, type Locale } from "@/lib/i18n";
import { getPageLocale } from "@/lib/i18n/server";
import { localizedSeoUrls, seoLocale } from "@/lib/seo";

export async function generateMetadata({
  searchParams
}: {
  searchParams: Promise<{ status?: string; lang?: string }>;
}): Promise<Metadata> {
  const params = await searchParams;
  const locale = await getPageLocale(params.lang);
  const urls = localizedSeoUrls("/subscribe", seoLocale(params.lang));

  return {
    title: `${t(locale, "subscribe")} | SimpleCity`,
    description: t(locale, "subscribePageDescription"),
    alternates: { canonical: urls.canonical, languages: urls.languages },
    robots: params.status ? { index: false, follow: true } : undefined
  };
}

function statusMessage(status: string | undefined, locale: Locale) {
  if (status === "confirmed") {
    return {
      title: t(locale, "subscribeConfirmedTitle"),
      body: t(locale, "subscribeConfirmedBody"),
      className: "border-[#9fc6b2] dark:border-[#3c574f] bg-[#f1fbf4] dark:bg-[#1e352f] text-[#24613c] dark:text-[#a6debc]"
    };
  }

  if (status === "unsubscribed") {
    return {
      title: t(locale, "subscribeUnsubscribedTitle"),
      body: t(locale, "subscribeUnsubscribedBody"),
      className: "border-[#e5b6b3] dark:border-[#603638] bg-[#fff1f0] dark:bg-[#332227] text-[#9f2a20] dark:text-[#eaa099]"
    };
  }

  if (status === "invalid" || status === "invalid-unsubscribe") {
    return {
      title: t(locale, "subscribeInvalidTitle"),
      body: t(locale, "subscribeInvalidBody"),
      className: "border-[#e7ba6a] dark:border-[#6a552e] bg-[#fff7e8] dark:bg-[#332f27] text-[#7a4808] dark:text-[#f0c794]"
    };
  }

  if (status === "error") {
    return {
      title: t(locale, "subscribeErrorTitle"),
      body: t(locale, "subscribeErrorBody"),
      className: "border-[#e5b6b3] dark:border-[#603638] bg-[#fff1f0] dark:bg-[#332227] text-[#9f2a20] dark:text-[#eaa099]"
    };
  }

  return null;
}

export default async function SubscribePage({
  searchParams
}: {
  searchParams: Promise<{ status?: string; lang?: string }>;
}) {
  const [params, cookieStore] = await Promise.all([searchParams, cookies()]);
  const initialJurisdiction = normalizeJurisdictionSelection(
    cookieStore.get(JURISDICTION_PREFERENCE_COOKIE)?.value
  );
  const locale = normalizeLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  const message = statusMessage(params.status, locale);

  return (
    <div className="section-shell py-8 sm:py-10">
      <div className="max-w-3xl">
        <p className="label-eyebrow text-civic">{t(locale, "subscribeEyebrow")}</p>
        <h1 className="page-title mt-2">{t(locale, "subscribePageTitle")}</h1>
        <p className="page-copy mt-3 text-base">{t(locale, "subscribePageDescription")}</p>

        {message ? (
          <div className={`mt-4 rounded-lg border px-4 py-3 ${message.className}`}>
            <h2 className="text-base font-black">{message.title}</h2>
            <p className="mt-1 text-sm font-semibold leading-6 text-current/80">{message.body}</p>
          </div>
        ) : null}
      </div>

      <div className="mt-7">
        <SubscribeForm
          initialJurisdiction={initialJurisdiction}
          jurisdictions={publicEmailJurisdictionOptions(locale)}
          locale={locale}
        />
      </div>
    </div>
  );
}
