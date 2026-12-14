import { config } from "zod"

// Zod tries `new Function` to see whether it may compile its checks. The extension's
// content security policy forbids that, rightly; this keeps it from trying at all.
config({ jitless: true })
