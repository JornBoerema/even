import SwiftUI
import WebKit

/// A small rich-text editor for signatures: an editable page of our own HTML
/// (never mail from outside), so what the web's editor made keeps its shape
/// here. Bold, italic, underline, a list and a link.
struct RichEditor: View {
    @Binding var html: String
    @State private var bridge = Bridge()

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 2) {
                tool("text-bold", t("Bold", "Vet")) { bridge.run("bold") }
                tool("text-italic", t("Italic", "Cursief")) { bridge.run("italic") }
                tool("text-underline", t("Underline", "Onderstrepen")) { bridge.run("underline") }
                tool("left-to-right-list-bullet", t("List", "Lijst")) { bridge.run("insertUnorderedList") }
                tool("link-01", t("Link", "Link")) { bridge.askLink = true }
                Spacer()
            }
            .padding(.horizontal, 6)
            .frame(height: 46)
            Rectangle().fill(Theme.border).frame(height: 1)
            EditorPage(html: $html, bridge: bridge)
                .frame(minHeight: 180)
        }
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.border))
        .alert(t("Link", "Link"), isPresented: $bridge.askLink) {
            TextField("https://", text: $bridge.link).keyboardType(.URL).textInputAutocapitalization(.never)
            Button(t("Add", "Toevoegen")) { bridge.addLink() }
            Button(t("Cancel", "Annuleren"), role: .cancel) {}
        }
    }

    private func tool(_ icon: String, _ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Icon(icon, size: 19).foregroundStyle(Theme.foreground).frame(width: 42, height: 42).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    @Observable
    @MainActor
    final class Bridge {
        weak var web: WKWebView?
        var askLink = false
        var link = ""

        func run(_ command: String, _ value: String? = nil) {
            let argument = value.map { "'\($0.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "'", with: "\\'"))'" } ?? "null"
            web?.evaluateJavaScript("document.execCommand('\(command)', false, \(argument)); report()")
        }

        func addLink() {
            var address = link.trimmingCharacters(in: .whitespaces)
            link = ""
            guard !address.isEmpty else { return }
            if !address.contains("://"), !address.hasPrefix("mailto:") { address = "https://" + address }
            guard address.hasPrefix("https://") || address.hasPrefix("http://") || address.hasPrefix("mailto:") else { return }
            run("createLink", address)
        }
    }
}

private struct EditorPage: UIViewRepresentable {
    @Binding var html: String
    let bridge: RichEditor.Bridge

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(context.coordinator, name: "changed")
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.navigationDelegate = context.coordinator
        bridge.web = web
        // Nothing may be fetched: the page is the signature and a few lines of script.
        let page = """
        <!doctype html><html><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
        <style>
        :root{color-scheme:light dark}
        html,body{margin:0;background:transparent}
        #e{min-height:160px;padding:14px 16px;outline:none;font:16px/1.5 -apple-system,system-ui,sans-serif;color:#171717;word-break:break-word}
        @media(prefers-color-scheme:dark){#e{color:#fafafa}a{color:#f5a524}}
        #e p{margin:0 0 .4em} img{max-width:100%;height:auto}
        </style></head><body><div id="e" contenteditable="true"></div>
        <script>
        const e=document.getElementById('e');
        function report(){webkit.messageHandlers.changed.postMessage(e.innerHTML)}
        e.addEventListener('input',report);
        function load(html){e.innerHTML=html}
        </script></body></html>
        """
        web.loadHTMLString(page, baseURL: nil)
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        let parent: EditorPage

        init(_ parent: EditorPage) { self.parent = parent }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard let data = try? JSONSerialization.data(withJSONObject: [parent.html]), let json = String(data: data, encoding: .utf8) else { return }
            webView.evaluateJavaScript("load(\(json)[0])")
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            if let html = message.body as? String { parent.html = html }
        }

        // The editor stays on its own page; a tapped link goes nowhere.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            action.navigationType == .other ? .allow : .cancel
        }
    }
}
