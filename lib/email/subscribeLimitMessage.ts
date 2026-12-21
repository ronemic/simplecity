import type { Locale } from "@/lib/i18n";

export type SubscribeLimitReason = "confirmation-recent" | "daily-limit" | string | undefined;

function waitText(locale: Locale, retryAfterSeconds: number | undefined) {
  const seconds = Math.max(1, Math.ceil(Number(retryAfterSeconds) || 60));
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  if (minutes < 60) {
    if (locale === "es") return minutes === 1 ? "1 minuto" : `${minutes} minutos`;
    return minutes === 1 ? "1 minute" : `${minutes} minutes`;
  }

  const hours = Math.ceil(seconds / (60 * 60));
  if (locale === "es") return hours === 1 ? "1 hora" : `${hours} horas`;
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

/** The sign-up form's message for a 429 from /api/email/subscribe, with how long to wait. */
export function subscribeLimitMessage(
  locale: Locale,
  reason: SubscribeLimitReason,
  retryAfterSeconds: number | undefined
) {
  const wait = waitText(locale, retryAfterSeconds);
  const spanish = locale === "es";

  if (reason === "confirmation-recent") {
    return spanish
      ? `Acabamos de enviar un correo de confirmación a esta dirección. Revisa tu bandeja de entrada o solicita otro en ${wait}.`
      : `We just sent a confirmation email to this address. Check your inbox, or request another in ${wait}.`;
  }

  if (reason === "daily-limit") {
    return spanish
      ? `Esta dirección alcanzó el límite diario de correos de confirmación. Inténtalo de nuevo en ${wait}.`
      : `This address has reached today's limit of confirmation emails. Try again in ${wait}.`;
  }

  return spanish
    ? `Hubo demasiadas solicitudes desde esta red. Inténtalo de nuevo en ${wait}.`
    : `There have been too many requests from this network. Try again in ${wait}.`;
}
