/** For failures that are caught and answered politely, or happen after the response. */
export function report(where: string, error: unknown) {
  console.error(where, error instanceof Error ? error.message : "unknown")
}
