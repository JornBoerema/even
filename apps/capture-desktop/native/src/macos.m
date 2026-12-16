#import <AppKit/AppKit.h>

void capture_cursor(double *x, double *y) {
    NSPoint location = NSEvent.mouseLocation;
    *x = location.x;
    *y = NSMaxY(NSScreen.screens.firstObject.frame) - location.y;
}

// GPUI normally constrains popups to the visible frame, which excludes the Dock
// and menu bar. A frozen display has to align with every pixel on that display.
void capture_overlay(void *ptr, uint32_t display, bool active) {
    NSWindow *window = ((__bridge NSView *)ptr).window;
    for (NSScreen *screen in NSScreen.screens) {
        if ([screen.deviceDescription[@"NSScreenNumber"] unsignedIntValue] != display) continue;
        window.styleMask = NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel;
        window.level = CGWindowLevelForKey(kCGScreenSaverWindowLevelKey);
        window.hasShadow = NO;
        window.animationBehavior = NSWindowAnimationBehaviorNone;
        [window setFrame:screen.frame display:NO];
        if (active) [window makeKeyAndOrderFront:nil];
        break;
    }
}

#include <mimalloc.h>
void capture_configure_memory(void) {
    // Between captures there may be no further allocations for hours. Don't
    // wait for a future allocation to purge a closed editor's image pages.
    mi_option_set(mi_option_purge_delay, 0);
}

pid_t capture_frontmost_pid(void) {
    NSRunningApplication *app = NSWorkspace.sharedWorkspace.frontmostApplication;
    return app && ![app isEqual:NSRunningApplication.currentApplication] ? app.processIdentifier : 0;
}

void capture_restore_focus(pid_t pid) {
    if (pid <= 0 || !NSApp.isActive) return;
    NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    // Let AppKit restore the app's key window without raising all its windows.
    [app activateWithOptions:0];
}
