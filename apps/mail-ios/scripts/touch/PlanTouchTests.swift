import XCTest

final class PlanTouchTests: XCTestCase {
    func launch() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment = ["EVEN_DEMO": "1", "EVEN_SHOW": "plan", "EVEN_LANG": "nl"]
        app.launch()
        sleep(4)
        return app
    }

    func shot(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot()); a.name = name; a.lifetime = .keepAlways; add(a)
        try? app.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "/tmp/probe-\(name).png"))
    }

    func testDragEvent() {
        let app = launch()
        let event = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Lunch met Marit'")).firstMatch
        XCTAssertTrue(event.waitForExistence(timeout: 5), "event not found")
        let from = event.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let to = from.withOffset(CGVector(dx: 0, dy: 108))
        from.press(forDuration: 0.8, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.3)
        sleep(1)
        shot(app, "after-drag")
        let moved = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS '14:30 – 15:30' AND label BEGINSWITH 'Lunch'")).firstMatch
        XCTAssertTrue(moved.exists, "event did not move")
    }

    func testTapStillOpens() {
        let app = launch()
        let event = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Lunch met Marit'")).firstMatch
        XCTAssertTrue(event.waitForExistence(timeout: 5))
        event.tap()
        sleep(1)
        shot(app, "after-tap")
        XCTAssertTrue(app.staticTexts["Café De Hoek"].exists, "sheet did not open")
    }

    func testHoldEmptyCreates() {
        let app = launch()
        let event = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Lunch met Marit'")).firstMatch
        XCTAssertTrue(event.waitForExistence(timeout: 5))
        // Empty room an hour and a half above the lunch.
        event.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0)).withOffset(CGVector(dx: 0, dy: -20)).press(forDuration: 0.8)
        sleep(1)
        shot(app, "after-hold")
        XCTAssertTrue(app.staticTexts["Nieuwe afspraak"].exists, "form did not open")
    }

    func testScrollOverEvent() {
        let app = launch()
        let event = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Lunch met Marit'")).firstMatch
        XCTAssertTrue(event.waitForExistence(timeout: 5))
        let before = event.frame.minY
        let from = event.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -150)))
        sleep(1)
        shot(app, "after-scroll")
        XCTAssertLessThan(event.frame.minY, before - 60, "did not scroll")
        XCTAssertFalse(app.staticTexts["Café De Hoek"].exists && app.buttons["Deelnemen"].exists)
    }

    func testDeleteEvent() {
        let app = launch()
        let event = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Lunch met Marit'")).firstMatch
        XCTAssertTrue(event.waitForExistence(timeout: 5))
        event.tap()
        sleep(1)
        let delete = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'verwijder'")).firstMatch
        XCTAssertTrue(delete.exists, "no delete button")
        delete.tap()
        sleep(1)
        shot(app, "delete-ask")
        let confirm = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'verwijder'")).allElementsBoundByIndex.last!
        confirm.tap()
        sleep(1)
        shot(app, "after-delete")
        XCTAssertEqual(app.state, .runningForeground)
        XCTAssertFalse(event.exists, "event still there")
    }
}
