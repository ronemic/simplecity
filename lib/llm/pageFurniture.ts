// Agenda PDFs repeat page furniture on every page: Legistar prints
// "County of Santa Barbara Printed on 12/14/2026" or "Page 4 Printed at
// 10:23 pm on 4/9/26", and many cities add bare "Page 2 of 7" lines. The
// print date is not a meeting fact, but the model copied it into cards
// ("December 14, 2026"), where the validator rightly rejected it and paid for
// repairs.
//
// Only whole lines that are nothing but furniture are removed. A sentence that
// mentions printing, or a long line that happens to contain "Page 1 of 4", is
// kept. This is applied to the text sent to the model, never to stored text or
// to any source hash, so it does not make existing cards look changed.
const ISSUER = String.raw`(?:(?:City and County|City|County|Town) of [A-Z][A-Za-z .'-]{1,40}?\s*)`;
const PAGE = String.raw`(?:Page \d{1,4}(?: of \d{1,4})?\s+)`;
const PRINTED_FOOTER = new RegExp(
  String.raw`^${ISSUER}?${PAGE}?Printed (?:on|at) (?:\d{1,2}:\d{2} ?[ap]\.?m\.? on )?\d{1,2}/\d{1,2}/\d{2,4}$`,
  "i"
);
const PAGE_NUMBER = /^Page \d{1,4}(?: of \d{1,4})?$/i;

export function isPageFurnitureLine(line: string) {
  const trimmed = line.trim();
  return PRINTED_FOOTER.test(trimmed) || PAGE_NUMBER.test(trimmed);
}

export function stripPageFurniture(text: string) {
  if (!text) return text;
  return text
    .split("\n")
    .filter((line) => !isPageFurnitureLine(line))
    .join("\n");
}
