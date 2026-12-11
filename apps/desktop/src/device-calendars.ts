import { invoke } from "@tauri-apps/api/core"
import { setDeviceCalendars, type DeviceCalendars } from "@even/plan-web/embed"

/** Where a refused calendar permission is undone on a Mac. */
const PRIVACY_SETTINGS = "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars"

/**
 * This Mac's calendars for Even plannen, read through EventKit
 * (src-tauri/src/calendar.rs). On Windows the status says they aren't there.
 */
const calendars: DeviceCalendars = {
  status: () => invoke("device_calendar_status"),
  request: () => invoke("device_calendar_request"),
  accounts: () => invoke("device_calendar_accounts"),
  events: (fromMs, toMs, calendarIds) => invoke("device_calendar_events", { fromMs, toMs, calendarIds }),
  create: (calendarId, input) => invoke("device_calendar_create", { calendarId, input }),
  update: (eventId, input) => invoke("device_calendar_update", { eventId, input }),
  remove: (eventId, series) => invoke("device_calendar_remove", { eventId, series }),
  // The window hands addresses that aren't its own to the system.
  openSettings: () => void window.open(PRIVACY_SETTINGS, "_blank"),
}

export function offerDeviceCalendars() {
  setDeviceCalendars(calendars)
}
