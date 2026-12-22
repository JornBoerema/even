/// Parts of the app that are switched off, not removed.
enum Switches {
    /// Tasks in Even doen, made from a mail and shown above it. Off since 2026-12-22, as
    /// in the web and desktop app (`TODO_ON` in `packages/ui/src/lib/switches.ts`): keep
    /// them in step. The tasks themselves and the user's own setting stay as they are.
    static let todo = false
}
