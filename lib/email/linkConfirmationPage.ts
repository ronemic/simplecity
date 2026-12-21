/**
 * Mail security scanners (Safe Links, Mimecast and others) fetch every link in a
 * received email. An emailed link that changes state on GET would let them
 * unsubscribe readers or confirm sign-ups nobody asked for, so these links open
 * a page whose button POSTs the token back.
 */
function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const COPY = {
  confirm: {
    title: "Confirm your SimpleCity email updates",
    heading: "Confirm your email updates",
    headingEs: "Confirme sus actualizaciones por correo",
    button: "Confirm / Confirmar"
  },
  unsubscribe: {
    title: "Unsubscribe from SimpleCity email updates",
    heading: "Unsubscribe from SimpleCity email updates?",
    headingEs: "¿Cancelar la suscripción a las actualizaciones de SimpleCity?",
    button: "Unsubscribe / Cancelar suscripción"
  }
} as const;

export function linkConfirmationPage(kind: keyof typeof COPY, actionPath: string, token: string) {
  const copy = COPY[kind];
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(copy.title)}</title>
<style>
body{font-family:system-ui,-apple-system,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1.25rem;color:#1f2937;line-height:1.5}
h1{font-size:1.375rem;margin:0 0 .25rem}
p{margin:0 0 1.5rem;color:#4b5563}
button{font:inherit;font-weight:600;padding:.75rem 1.25rem;border-radius:.5rem;border:0;background:#1f2937;color:#fff;cursor:pointer}
</style>
</head>
<body>
<h1>${escapeHtml(copy.heading)}</h1>
<p lang="es">${escapeHtml(copy.headingEs)}</p>
<form method="post" action="${escapeHtml(actionPath)}">
<input type="hidden" name="token" value="${escapeHtml(token)}">
<button type="submit">${escapeHtml(copy.button)}</button>
</form>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer"
    }
  });
}

/** The token from a form post, or from the query string for RFC 8058 one-click posts. */
export async function tokenFromPost(request: Request) {
  const queryToken = new URL(request.url).searchParams.get("token") || "";
  const contentType = request.headers.get("content-type") || "";
  let bodyToken = "";
  let oneClick = false;
  if (
    contentType.includes("application/x-www-form-urlencoded") ||
    contentType.includes("multipart/form-data")
  ) {
    const form = await request.formData().catch(() => null);
    const value = form?.get("token");
    bodyToken = typeof value === "string" ? value : "";
    oneClick = form?.get("List-Unsubscribe") === "One-Click";
  }
  return { token: (bodyToken || queryToken).trim(), oneClick };
}
