// jornboerema.nl/download: Even, the desktop app with Evi, mail, calendar, tasks and notes,
// Even vastleggen, the screenshot app, and Even inloggen, the password manager (Mac only) with
// its browser extension (a zip the release workflow puts beside Even's installers, until it is
// in the Chrome Web Store).
import { latestReleaseUrl, releaseUrl, startDownloadPage, type DownloadTexts } from "./download"

const en = {
  download: { mac: "download for mac", "mac-intel": "download for mac (intel)", windows: "download for windows" },
  platform: { mac: "mac · apple silicon", "mac-intel": "mac · intel", windows: "windows" },
  file: { mac: "dmg ↓", "mac-intel": "dmg ↓", windows: "exe ↓" },
  version: (version: string) => `version ${version}`,
  switchTo: "Nederlands",
  intro: "Evi, Even mailen, Even plannen, Even doen and Even noteren in one desktop app.",
  introCapture: "Screenshots in a moment: capture, draw on it, copy or save.",
  introInloggen: "A password manager: logins, two-factor codes, passkeys and cards, encrypted on your Mac. Free.",
  introExtension: "It fills in your logins in Chrome, Edge, Brave and Arc, and needs the app.",
  extension: "With a browser extension",
  downloadExtension: "Download the extension (zip)",
  installExtension:
    "Not in the Chrome Web Store yet. Unpack the zip, open chrome://extensions, switch on Developer mode, choose Load unpacked and pick the folder.",
  alsoFor: "also for",
  source: "source",
} satisfies DownloadTexts & Record<string, unknown>

const nl: typeof en = {
  download: { mac: "download voor mac", "mac-intel": "download voor mac (intel)", windows: "download voor windows" },
  platform: en.platform,
  file: en.file,
  version: (version) => `versie ${version}`,
  switchTo: "English",
  intro: "Evi, Even mailen, Even plannen, Even doen en Even noteren in één desktop-app.",
  introCapture: "Screenshots in een moment: vastleggen, erop tekenen, kopiëren of bewaren.",
  introInloggen: "Een wachtwoordmanager: logins, tweestapscodes, passkeys en kaarten, versleuteld op je Mac. Gratis.",
  introExtension: "Die vult je logins in, in Chrome, Edge, Brave en Arc, en heeft de app nodig.",
  extension: "Met browserextensie",
  downloadExtension: "Download de extensie (zip)",
  installExtension:
    "Nog niet in de Chrome Web Store. Pak de zip uit, open chrome://extensions, zet Ontwikkelaarsmodus aan, kies Uitgepakte extensie laden en wijs de map aan.",
  alsoFor: "ook voor",
  source: "broncode",
}

startDownloadPage({
  tagPrefix: "even-v",
  // Even keeps its newest installers in a release of its own; "latest" belongs to Even vastleggen.
  downloadUrl: releaseUrl("even-updates"),
  assets: { mac: "Even-mac-apple-silicon.dmg", "mac-intel": "Even-mac-intel.dmg", windows: "Even-windows-setup.exe" },
  texts: { en, nl },
  more: {
    // Even vastleggen's releases are this repo's latest ones.
    capture: {
      tagPrefix: "capture-v",
      downloadUrl: latestReleaseUrl,
      assets: {
        mac: "Even-vastleggen-mac-apple-silicon.dmg",
        "mac-intel": "Even-vastleggen-mac-intel.dmg",
        windows: "Even-vastleggen-windows-setup.exe",
      },
    },
    // Only for the Mac so far.
    inloggen: {
      tagPrefix: "inloggen-v",
      downloadUrl: releaseUrl("inloggen-updates"),
      assets: { mac: "Even-inloggen-mac-apple-silicon.dmg", "mac-intel": "Even-inloggen-mac-intel.dmg" },
    },
  },
})
