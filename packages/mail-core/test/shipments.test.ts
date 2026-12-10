import { describe, expect, it } from "vitest"
import { candidateLinks, findShipment, findShipmentInThread, looksLikeShipment, mergeReading, probablyDelivered, statusOf } from "../src/shipments"

const mail = (over: Partial<Parameters<typeof findShipment>[0]>) => ({
  subject: "",
  fromName: null,
  fromEmail: null,
  html: null,
  text: null,
  ...over,
})

describe("looksLikeShipment", () => {
  it.each([
    ["a carrier", { fromEmail: "noreply@notificatie.postnl.nl", subject: "Hallo" }],
    ["a shop's subject", { fromEmail: "service@coolblue.nl", subject: "Je bestelling is onderweg" }],
    ["an English subject", { fromEmail: "orders@shop.com", subject: "Your package has shipped" }],
  ])("is true for %s", (_name, input) => expect(looksLikeShipment(input)).toBe(true))

  it.each([
    ["a newsletter", { fromEmail: "news@shop.com", subject: "50% korting dit weekend" }],
    ["Amazon about something else", { fromEmail: "store-news@amazon.nl", subject: "Aanbevolen voor jou" }],
  ])("is false for %s", (_name, input) => expect(looksLikeShipment(input)).toBe(false))
})

describe("findShipment", () => {
  it("reads PostNL's own mail", () => {
    const found = findShipment(
      mail({
        subject: "Je pakket van Coolblue is onderweg",
        fromEmail: "noreply@notificatie.postnl.nl",
        html: `<p>Je pakket van Coolblue is onderweg.</p><a href="https://jouw.postnl.nl/track-and-trace/3SCBLU1234567890-NL-1234AB">Volg je pakket</a>`,
      })
    )
    expect(found).toEqual({
      carrier: "postnl",
      trackingCode: "3SCBLU1234567890",
      trackingUrl: "https://jouw.postnl.nl/track-and-trace/3SCBLU1234567890-NL-1234AB",
      merchant: "Coolblue",
      orderNumber: null,
      status: "in_transit",
    })
  })

  it("reads a shop's mail with a DHL link", () => {
    const found = findShipment(
      mail({
        subject: "Je bestelling is verzonden",
        fromName: "Zalando",
        fromEmail: "info@service-mail.zalando.nl",
        html: `<a href="https://www.dhl.com/nl-nl/home/tracking/tracking-parcel.html?submit=1&amp;tracking-id=JVGL06123456789012345">Track &amp; trace</a>`,
      })
    )
    expect(found?.carrier).toBe("dhl")
    expect(found?.trackingCode).toBe("JVGL06123456789012345")
    expect(found?.merchant).toBe("Zalando")
    expect(found?.status).toBe("in_transit")
  })

  it("builds a link from a printed code", () => {
    const found = findShipment(
      mail({ subject: "Verzonden", fromName: "Shop", fromEmail: "a@shop.nl", text: "Je trackingnummer is 1Z999AA10123456784." })
    )
    expect(found?.carrier).toBe("ups")
    expect(found?.trackingUrl).toBe("https://www.ups.com/track?tracknum=1Z999AA10123456784")
  })

  it("follows a shop's wrapped tracking link", () => {
    const found = findShipment(
      mail({
        subject: "Je pakket komt eraan",
        fromName: "bol",
        fromEmail: "noreply@bol.com",
        html: `<a href="https://click.bol.com/abc?x=1">Volg je pakket</a><a href="https://bol.com/unsubscribe">Afmelden</a>`,
      })
    )
    expect(found?.trackingUrl).toBe("https://click.bol.com/abc?x=1")
    expect(found?.carrier).toBeNull()
  })

  it("ignores an order confirmation without tracking", () => {
    expect(findShipment(mail({ subject: "Bedankt voor je bestelling", fromEmail: "a@shop.nl", text: "We gaan aan de slag." }))).toBeNull()
  })
})

describe("statusOf", () => {
  it.each([
    ["Je pakket is bezorgd", "delivered"],
    ["Je pakket wordt vandaag bezorgd", "out_for_delivery"],
    ["Your package was delivered", "delivered"],
    ["Your package will be delivered today", "out_for_delivery"],
    ["Je pakket ligt klaar bij het PostNL-punt", "pickup"],
    ["We konden je pakket niet bezorgen", "problem"],
    ["Je pakket is aangemeld", "announced"],
    ["Je bestelling is verzonden", "in_transit"],
  ])("%s", (subject, status) => expect(statusOf(subject, "")).toBe(status))
})

describe("findShipmentInThread", () => {
  it("keeps the link from the first mail and the status from the last", () => {
    const found = findShipmentInThread([
      mail({
        subject: "Je pakket is onderweg",
        fromEmail: "noreply@postnl.nl",
        html: `<a href="https://jouw.postnl.nl/track-and-trace/3SABCD123456789">Volg</a>`,
      }),
      mail({ subject: "Je pakket is bezorgd", fromEmail: "noreply@postnl.nl", text: "Je zending 3SABCD123456789 is bezorgd." }),
    ])
    expect(found?.status).toBe("delivered")
    expect(found?.trackingUrl).toContain("3SABCD123456789")
  })
})

describe("carriers' own habits", () => {
  it("takes a link whose text is the code", () => {
    const found = findShipment(
      mail({
        subject: "We bezorgen je pakket vandaag",
        fromEmail: "noreply@nl.dragonflyinternational.com",
        html: `<a href="https://notifications.nl.dragonflyinternational.com/x">AMZNL000009193730</a>`,
      })
    )
    expect(found).toMatchObject({ carrier: "dragonfly", trackingCode: "AMZNL000009193730", status: "out_for_delivery" })
  })

  it("reads Trunkrs' code from the subject", () => {
    const found = findShipment(
      mail({ subject: "[420986074] Je pakket van Lotgenootje is aangemeld", fromEmail: "noreply@trunkrs.nl", text: "Hoi!" })
    )
    expect(found).toMatchObject({ carrier: "trunkrs", trackingCode: "420986074", merchant: "Lotgenootje", status: "announced" })
  })

  it("follows bol's 'Waar is mijn pakket?'", () => {
    const found = findShipment(
      mail({ subject: "Je pakket is bezorgd!", fromName: "bol", fromEmail: "noreply@bol.com", html: `<a href="https://link.bol.com/abc">Waar is mijn pakket?</a>` })
    )
    expect(found).toMatchObject({ trackingUrl: "https://link.bol.com/abc", status: "delivered" })
  })

  it("ties Amazon's mails together by order number", () => {
    const found = findShipment(
      mail({
        subject: "Onderweg voor bezorging: Bestelnummer 405-0838423-3833942",
        fromEmail: "verzending@amazon.nl",
        html: `<a href="https://www.amazon.nl/gp/your-account/ship-track?orderId=405">Volg je pakket</a>`,
      })
    )
    expect(found).toMatchObject({ carrier: "amazon", trackingCode: "405-0838423-3833942", status: "out_for_delivery" })
  })
})

describe("tying a shop's mail to the carrier's", () => {
  it("reads GoParcel's reference and spelled-out code", () => {
    const found = findShipment(
      mail({
        subject: "Uw pakket is onderweg",
        fromName: "Lotgenootje via GoParcel",
        fromEmail: "noreply@goparcel.nl",
        html: `<p>Uw bestelling met referentie #LOTJE175909 succesvol is verzonden. U kunt uw zending volgen met de volgende track en trace code: 420986074</p><a href="https://v2.goparcel.nl/t/abc">Volg uw pakket</a>`,
      })
    )
    expect(found).toMatchObject({ merchant: "Lotgenootje", orderNumber: "LOTJE175909", trackingCode: "420986074" })
  })

  it("reads DPD's delivery mail, which has no tracking link, by its parcel number", () => {
    const found = findShipment(
      mail({
        subject: "Je pakket is bezorgd.",
        fromName: "DPD Pakketservice",
        fromEmail: "notificaties@dpd.nl",
        html: `<p>Beste Jorn, Jouw pakket is bezorgd.</p><p>Pakketnummer: 06555700281256<br>Pakketreferentie: 186427</p><a href="https://e.dpd.nl/link?id=abc">online</a>`,
      })
    )
    expect(found).toMatchObject({ carrier: "dpd", trackingCode: "06555700281256", orderNumber: "186427", status: "delivered" })
  })

  it("reads bol's order number from its structured data", () => {
    const found = findShipment(
      mail({
        subject: "Je pakket is nu bij DHL",
        fromName: "bol",
        fromEmail: "noreply@bol.com",
        html: `<script type="application/ld+json">{"@type":"ParcelDelivery","trackingNumber":"3SIJVT019395313","partOfOrder":{"@type":"Order","orderNumber":"C000JNHN6X"}}</script><a href="https://link.bol.com/x">Waar is mijn pakket?</a>`,
      })
    )
    expect(found).toMatchObject({ orderNumber: "C000JNHN6X", trackingCode: "3SIJVT019395313" })
  })

  it("reads an order number from the subject", () => {
    const found = findShipment(
      mail({
        subject: "Bestelling: [C000JNHN6X] Afgeleverd: je pakket van Plein.nl",
        fromEmail: "noreply@edm.postnl.nl",
        html: `<a href="https://jouw.postnl.nl/track-and-trace/3SIJVT019395313">Volg</a>`,
      })
    )
    expect(found).toMatchObject({ orderNumber: "C000JNHN6X", status: "delivered" })
  })
})

it("reads an order number from a link to the order", () => {
  const found = findShipment(
    mail({
      subject: "Je pakket is bezorgd!",
      fromName: "bol",
      fromEmail: "noreply@bol.com",
      html: `<a href="https://www.bol.com/nl/rnwy/account/order_details/C000JNHN6X?Referrer=x">Bestelling</a><a href="https://link.bol.com/y">Waar is mijn pakket?</a>`,
    })
  )
  expect(found?.orderNumber).toBe("C000JNHN6X")
})

it("knows bol's order numbers by their shape", () => {
  const found = findShipment(
    mail({
      subject: "Je pakket is bezorgd!",
      fromName: "bol",
      fromEmail: "noreply@bol.com",
      html: `<div style="display:none">C000JNHN6X</div><a href="https://link.bol.com/y">Waar is mijn pakket?</a>`,
    })
  )
  expect(found?.orderNumber).toBe("C000JNHN6X")
})

describe("test mail", () => {
  it("drops a shop's test barcode", () => {
    const found = findShipment(
      mail({
        subject: "Bestelling 1002 is onderweg",
        fromName: "BRM Customs",
        fromEmail: "noreply@brmcustoms.nl",
        html: `<p>Barcode: 3STEST163141227</p><a href="https://jouw.postnl.nl/track-and-trace/3STEST163141227-NL-8431EN">Volg je pakket</a>`,
      })
    )
    expect(found).toBeNull()
  })
})

describe("mergeReading", () => {
  const mails = [
    mail({
      subject: "Je bestelling is verzonden WP226-1266782",
      fromName: "Winparts Klantenservice",
      fromEmail: "klantenservice@winparts.nl",
      html: `<p>Bestelling WP226-1266782 is overgedragen. Verwacht morgen.</p><a href="https://postnl.nl/tracktrace/?B=3STIWJ256534308&P=8431EN">https://postnl.nl/tracktrace/?B=3STIWJ256534308&P=8431EN</a><a href="https://winparts.nl/account">Mijn account</a>`,
    }),
  ]
  const links = candidateLinks(mails)
  const reading = {
    kind: "shipment" as const,
    carrier: "postnl",
    trackingCode: "3STIWJ256534308",
    trackingLink: 1,
    merchant: "Winparts",
    orderNumber: "WP226-1266782",
    status: "in_transit",
    expectedDelivery: "2026-12-04",
  }
  const now = new Date("2026-12-03T22:25:00Z")

  it("keeps only tracking links", () => {
    expect(links.map((link) => link.href)).toEqual(["https://postnl.nl/tracktrace/?B=3STIWJ256534308&P=8431EN"])
  })

  it("takes the model's reading when the mail holds it", () => {
    expect(mergeReading(findShipmentInThread(mails), reading, { mails, links, now })).toMatchObject({
      carrier: "postnl",
      trackingCode: "3STIWJ256534308",
      merchant: "Winparts",
      orderNumber: "WP226-1266782",
      status: "in_transit",
      expectedAt: new Date("2026-12-04T12:00:00Z"),
    })
  })

  it("ignores a code, order number or link the mail doesn't hold", () => {
    const merged = mergeReading(
      null,
      { ...reading, trackingCode: "3SMADEUP1234567", orderNumber: "X999999", trackingLink: 7 },
      { mails, links, now }
    )
    // Nothing left to follow it by.
    expect(merged).toBeNull()
    const withRules = mergeReading(
      findShipmentInThread(mails),
      { ...reading, trackingCode: "3SMADEUP1234567", orderNumber: "X999999" },
      { mails, links, now }
    )
    expect(withRules?.trackingCode).toBe("3STIWJ256534308")
    expect(withRules?.orderNumber).not.toBe("X999999")
  })

  it("drops what the model calls a test or not a parcel", () => {
    expect(mergeReading(findShipmentInThread(mails), { ...reading, kind: "test" }, { mails, links, now })).toBeNull()
    expect(mergeReading(findShipmentInThread(mails), { ...reading, kind: "not_shipment" }, { mails, links, now })).toBeNull()
  })

  it("ignores an unbelievable day", () => {
    expect(mergeReading(null, { ...reading, expectedDelivery: "2031-01-01" }, { mails, links, now })?.expectedAt).toBeNull()
  })
})

describe("probablyDelivered", () => {
  const now = new Date("2026-12-10T12:00:00Z")
  const daysBefore = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000)

  it("guesses after ten quiet days on the way", () =>
    expect(probablyDelivered({ status: "in_transit", receivedAt: daysBefore(11), expectedAt: null }, now)).toBe(true))
  it("guesses two days after out for delivery", () =>
    expect(probablyDelivered({ status: "out_for_delivery", receivedAt: daysBefore(3), expectedAt: null }, now)).toBe(true))
  it("guesses two days past the expected day", () =>
    expect(probablyDelivered({ status: "in_transit", receivedAt: daysBefore(5), expectedAt: daysBefore(3) }, now)).toBe(true))
  it("waits while it is recent", () =>
    expect(probablyDelivered({ status: "in_transit", receivedAt: daysBefore(3), expectedAt: null }, now)).toBe(false))
  it("never guesses for a parcel at a pickup point or in trouble", () => {
    expect(probablyDelivered({ status: "pickup", receivedAt: daysBefore(20), expectedAt: null }, now)).toBe(false)
    expect(probablyDelivered({ status: "problem", receivedAt: daysBefore(20), expectedAt: null }, now)).toBe(false)
  })
})
