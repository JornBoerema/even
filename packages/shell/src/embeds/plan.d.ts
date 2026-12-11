// The app is type-checked in apps/plan-web, where its "@/" imports resolve.
// The shell only needs what it mounts.
export declare function PlanEmbed(): React.JSX.Element

/** Mirrors DeviceCalendars in apps/plan-web/src/lib/device.ts; what crosses is the desktop app's own JSON. */
export type DeviceStatus = "granted" | "undecided" | "denied" | "unsupported"
export type DeviceCalendars = {
  status(): Promise<DeviceStatus>
  request(): Promise<DeviceStatus>
  accounts(): Promise<never[]>
  events(fromMs: number, toMs: number, calendarIds: string[]): Promise<never[]>
  create(calendarId: string, input: unknown): Promise<null>
  update(eventId: string, input: unknown): Promise<null>
  remove(eventId: string, series: boolean): Promise<void>
  openSettings(): void
}
export declare function setDeviceCalendars(calendars: DeviceCalendars | null): void
