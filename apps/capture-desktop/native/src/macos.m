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

#import <Vision/Vision.h>

// Recognise text in straight RGBA pixels. Returns UTF-8 lines in reading order
// (top to bottom, left to right within a line), or NULL on failure. The caller
// releases the result with capture_free_text.
char *capture_recognize_text(const uint8_t *rgba, size_t width, size_t height) {
    @autoreleasepool {
        CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
        CGDataProviderRef provider = CGDataProviderCreateWithData(NULL, rgba, width * height * 4, NULL);
        CGImageRef image = CGImageCreate(width, height, 8, 32, width * 4, space,
                                         kCGBitmapByteOrderDefault | kCGImageAlphaLast, provider,
                                         NULL, false, kCGRenderingIntentDefault);
        CGDataProviderRelease(provider);
        CGColorSpaceRelease(space);
        if (!image) return NULL;

        VNRecognizeTextRequest *request = [[VNRecognizeTextRequest alloc] init];
        request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
        request.usesLanguageCorrection = YES;
        if (@available(macOS 13.0, *)) {
            request.automaticallyDetectsLanguage = YES;
        }
        // Prefer Dutch and English where this macOS version can read them.
        NSArray<NSString *> *supported = [request supportedRecognitionLanguagesAndReturnError:nil];
        NSMutableArray<NSString *> *languages = [NSMutableArray array];
        for (NSString *language in @[ @"nl-NL", @"en-US", @"de-DE", @"fr-FR" ]) {
            if ([supported containsObject:language]) [languages addObject:language];
        }
        if (languages.count > 0) request.recognitionLanguages = languages;

        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
        NSError *error = nil;
        BOOL ok = [handler performRequests:@[ request ] error:&error];
        CGImageRelease(image);
        if (!ok) return NULL;

        // Vision's origin is bottom left. Sort from the top, then group
        // observations whose centres share a line.
        NSArray<VNRecognizedTextObservation *> *found = [request.results
            sortedArrayUsingComparator:^NSComparisonResult(VNRecognizedTextObservation *a, VNRecognizedTextObservation *b) {
                CGFloat ya = CGRectGetMidY(a.boundingBox), yb = CGRectGetMidY(b.boundingBox);
                return ya > yb ? NSOrderedAscending : ya < yb ? NSOrderedDescending : NSOrderedSame;
            }];
        NSMutableArray<NSString *> *lines = [NSMutableArray array];
        NSMutableArray<VNRecognizedTextObservation *> *row = [NSMutableArray array];
        void (^flush)(void) = ^{
            if (row.count == 0) return;
            [row sortUsingComparator:^NSComparisonResult(VNRecognizedTextObservation *a, VNRecognizedTextObservation *b) {
                CGFloat xa = CGRectGetMinX(a.boundingBox), xb = CGRectGetMinX(b.boundingBox);
                return xa < xb ? NSOrderedAscending : xa > xb ? NSOrderedDescending : NSOrderedSame;
            }];
            NSMutableArray<NSString *> *words = [NSMutableArray array];
            for (VNRecognizedTextObservation *o in row) {
                VNRecognizedText *best = [o topCandidates:1].firstObject;
                if (best.string.length > 0) [words addObject:best.string];
            }
            if (words.count > 0) [lines addObject:[words componentsJoinedByString:@"  "]];
            [row removeAllObjects];
        };
        for (VNRecognizedTextObservation *o in found) {
            VNRecognizedTextObservation *first = row.firstObject;
            if (first) {
                CGFloat gap = fabs(CGRectGetMidY(first.boundingBox) - CGRectGetMidY(o.boundingBox));
                CGFloat height = MIN(first.boundingBox.size.height, o.boundingBox.size.height);
                if (gap > height / 2) flush();
            }
            [row addObject:o];
        }
        flush();
        return strdup([[lines componentsJoinedByString:@"\n"] UTF8String]);
    }
}

void capture_free_text(char *text) { free(text); }
