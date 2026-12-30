type Row = Record<string, unknown>;

/**
 * Adds the reads that protect accuracy corrections to a hand-written database
 * double: the log of corrections, and the stored results they apply to. Every
 * other call still goes to the double, so its own checks keep working.
 */
export function withCorrectionLog<T extends { from: (table: string) => unknown }>(
  double: T,
  stored: { log?: Row[]; results?: Row[]; written?: Row[] } = {}
): T {
  const answer = (rows: Row[] | undefined, key: string) => ({
    in: async (_column: string, ids: unknown[]) => ({
      data: (rows || []).filter((row) => ids.includes(row[key])),
      error: null
    })
  });
  return {
    ...double,
    from(table: string) {
      if (table === "admin_audit_log") {
        return {
          select: () => answer(stored.log, "entity_id"),
          insert: async (row: Row) => {
            stored.written?.push(row);
            return { error: null };
          }
        };
      }
      if (table !== "decision_outcomes") return double.from(table);
      return new Proxy({} as Row, {
        get(_target, property) {
          if (property !== "select") return Reflect.get(double.from(table) as Row, property);
          return (columns: string, ...rest: unknown[]) =>
            columns.includes("source_text")
              ? answer(stored.results, "summary_card_id")
              : (Reflect.get(double.from(table) as Row, "select") as (...args: unknown[]) => unknown)(columns, ...rest);
        }
      });
    }
  };
}
