#!/bin/sh
# Runs the app in a simulator with made-up data and touches it: holds, drags
# and taps that scripts/shot.sh can't do. Needs xcodegen (brew install xcodegen);
# the project it makes lives in build/ and is thrown away.
# scripts/touch.sh [device-udid]
set -eu
cd "$(dirname "$0")/.."
root=$(pwd)
device=${1:-$(xcrun simctl list devices available | grep -m1 "iPhone" | sed -E 's/.*\(([0-9A-F-]{36})\).*/\1/')}
rm -rf build/touch && mkdir -p build/touch/UITests
cp scripts/touch/*.swift build/touch/UITests/
cat > build/touch/project.yml <<YML
name: Touch
options:
  deploymentTarget: {iOS: "18.0"}
targets:
  App:
    type: application
    platform: iOS
    sources:
      - path: $root/EvenMail
    settings:
      base:
        PRODUCT_BUNDLE_IDENTIFIER: nl.jornboerema.even.touch
        GENERATE_INFOPLIST_FILE: YES
        INFOPLIST_FILE: $root/Info.plist
        INFOPLIST_KEY_UIApplicationSceneManifest_Generation: YES
        INFOPLIST_KEY_UILaunchScreen_Generation: YES
        SWIFT_VERSION: "5.0"
        CODE_SIGNING_ALLOWED: NO
  UITests:
    type: bundle.ui-testing
    platform: iOS
    sources: [UITests]
    dependencies:
      - target: App
    settings:
      base:
        PRODUCT_BUNDLE_IDENTIFIER: nl.jornboerema.even.touch.uitests
        GENERATE_INFOPLIST_FILE: YES
        SWIFT_VERSION: "5.0"
        CODE_SIGNING_ALLOWED: NO
schemes:
  Touch:
    build: {targets: {App: all, UITests: [test]}}
    test: {targets: [UITests]}
YML
cd build/touch
xcodegen generate >/dev/null
xcodebuild test -project Touch.xcodeproj -scheme Touch -destination "platform=iOS Simulator,id=$device" -derivedDataPath dd 2>&1 \
  | grep -E "error:|Test Case.*(passed|failed)|\*\* TEST"
