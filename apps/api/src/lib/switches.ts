/**
 * Even doen and Even noteren are switched off in the Even apps since 2026-12-22. Evi then
 * doesn't make tasks or notes nobody can open, and task reminders aren't pushed to the
 * phone. The same switches as TODO_ON and NOTES_ON in `packages/ui/src/lib/switches.ts`
 * and `apps/mail-ios/EvenMail/Core/Switches.swift`: keep them in step.
 */
export const TODO_ON: boolean = false
export const NOTES_ON: boolean = false
