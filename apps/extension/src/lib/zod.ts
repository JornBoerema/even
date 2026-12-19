import { config } from "zod"

// Zod tries `new Function` to see whether it may compile its checks. The extension's
// content security policy forbids that, rightly; this keeps it from trying at all.
// It tries when a schema is made, so this goes first: the first import of every
// page of the extension that reaches a schema (background.ts, popup/main.tsx).
config({ jitless: true })
