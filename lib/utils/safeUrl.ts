/**
 * Scraped source links go straight into <a href>. React 18 only warns on
 * javascript: URLs, so allow http(s) alone.
 */
export function safeHttpUrl(value?: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}
