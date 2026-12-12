import SwiftUI

/// Markdown as Evi writes it (`components/markdown.tsx`): paragraphs, headings,
/// lists, quotes, code and tables. Emphasis, links and `code` inside a line are
/// Foundation's; the blocks are read here, line by line, so a half-written
/// answer shows as far as it has come.
struct MarkdownView: View, Equatable {
    let text: String
    var size: CGFloat = 16

    var body: some View {
        let blocks = MarkdownBlock.parse(text)
        VStack(alignment: .leading, spacing: size * 0.7) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                view(block)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func view(_ block: MarkdownBlock) -> some View {
        switch block {
        case .paragraph(let text):
            line(text)
        case .heading(let level, let text):
            Text(inline(text, size: level <= 1 ? size + 5 : level == 2 ? size + 3 : size + 1, weight: .semibold))
                .tracking(-0.2)
                .foregroundStyle(Theme.foreground)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 4)
                .accessibilityAddTraits(.isHeader)
        case .list(let items):
            VStack(alignment: .leading, spacing: size * 0.38) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(item.marker)
                            .font(.inter(size, item.ordered ? .regular : .bold))
                            .monospacedDigit()
                            .foregroundStyle(Theme.mutedForeground)
                            .frame(minWidth: item.ordered ? 20 : 10, alignment: item.ordered ? .trailing : .center)
                        line(item.text)
                    }
                    .padding(.leading, CGFloat(item.depth) * 18)
                }
            }
        case .quote(let text):
            line(text, color: Theme.mutedForeground)
                .padding(.leading, 12)
                .overlay(alignment: .leading) { RoundedRectangle(cornerRadius: 1.5).fill(Theme.border).frame(width: 3) }
        case .code(let code):
            CodeBlock(code: code)
        case .rule:
            Rectangle().fill(Theme.border).frame(height: 1).padding(.vertical, 4)
        case .table(let header, let rows):
            ScrollView(.horizontal) {
                Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 0) {
                    GridRow {
                        ForEach(Array(header.enumerated()), id: \.offset) { _, cell in
                            Text(inline(cell, size: size - 2, weight: .semibold)).foregroundStyle(Theme.foreground).padding(.vertical, 8)
                        }
                    }
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                        Rectangle().fill(Theme.border).frame(height: 1).gridCellColumns(max(header.count, 1))
                        GridRow {
                            ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                                Text(inline(cell, size: size - 2)).foregroundStyle(Theme.foreground).padding(.vertical, 8)
                            }
                        }
                    }
                }
                .padding(.horizontal, 12)
            }
            .scrollIndicators(.hidden)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.border))
        }
    }

    private func line(_ text: String, color: Color = Theme.foreground) -> some View {
        Text(inline(text, size: size))
            .foregroundStyle(color)
            .lineSpacing(size * 0.28)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Emphasis, `code`, links and the marks that point at a source, in Inter.
    private func inline(_ text: String, size: CGFloat, weight: InterWeight = .regular) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
        var styled = (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
        for run in styled.runs {
            let intent = run.inlinePresentationIntent ?? []
            let strong = intent.contains(.stronglyEmphasized)
            if intent.contains(.code) {
                styled[run.range].font = .system(size: size - 1.5, design: .monospaced)
                styled[run.range].backgroundColor = Theme.muted
            } else if let link = run.link, link.scheme == EviLinks.sourceScheme {
                // A number that points at a mail, small and in the accent colour.
                styled[run.range].font = .inter(size - 4, .semibold)
                styled[run.range].baselineOffset = size * 0.3
                styled[run.range].foregroundColor = Theme.accentText
            } else {
                styled[run.range].font = .inter(size, strong ? (weight == .regular ? .semibold : .bold) : weight)
                    .italic(intent.contains(.emphasized))
                if run.link != nil {
                    styled[run.range].foregroundColor = Theme.accentText
                    styled[run.range].underlineStyle = .single
                }
            }
        }
        return styled
    }
}

private extension Font {
    func italic(_ on: Bool) -> Font { on ? italic() : self }
}

/// The addresses Evi's own links use inside an answer.
enum EviLinks {
    static let sourceScheme = "evi-source"

    /// "[2]" where a source has that number becomes a link to it.
    static func cite(_ text: String, _ sources: [ChatSource]) -> String {
        guard !sources.isEmpty else { return text }
        let known = Set(sources.map(\.n))
        return text.replacing(#/\[(\d{1,2})\](?!\()/#) { match in
            guard let n = Int(match.1), known.contains(n) else { return String(match.0) }
            return "[\(n)](\(sourceScheme):\(n))"
        }
    }
}

private struct CodeBlock: View {
    let code: String
    @State private var copied = false

    var body: some View {
        ScrollView(.horizontal) {
            Text(code)
                .font(.system(size: 13.5, design: .monospaced))
                .foregroundStyle(Theme.foreground)
                .textSelection(.enabled)
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
                .padding(.trailing, 36)
        }
        .scrollIndicators(.hidden)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.muted, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(alignment: .topTrailing) {
            Button {
                UIPasteboard.general.string = code
                copied = true
                Task {
                    try? await Task.sleep(for: .seconds(1.5))
                    copied = false
                }
            } label: {
                Icon(copied ? "tick-02" : "copy-01", size: 16)
                    .foregroundStyle(Theme.mutedForeground)
                    .frame(width: 40, height: 40)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(t("Copy code", "Code kopiëren"))
        }
    }
}

enum MarkdownBlock: Equatable {
    struct Item: Equatable {
        let marker: String
        let ordered: Bool
        let depth: Int
        var text: String
    }

    case paragraph(String)
    case heading(Int, String)
    case list([Item])
    case quote(String)
    case code(String)
    case rule
    case table([String], [[String]])

    static func parse(_ source: String) -> [MarkdownBlock] {
        var blocks: [MarkdownBlock] = []
        var paragraph: [String] = []
        var items: [Item] = []
        var quote: [String] = []
        var code: [String]?
        let lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")

        func flush() {
            if !paragraph.isEmpty { blocks.append(.paragraph(paragraph.joined(separator: "\n"))) }
            if !items.isEmpty { blocks.append(.list(items)) }
            if !quote.isEmpty { blocks.append(.quote(quote.joined(separator: "\n"))) }
            paragraph = []
            items = []
            quote = []
        }

        var index = 0
        while index < lines.count {
            let line = lines[index]
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            index += 1
            if code != nil {
                if trimmed.hasPrefix("```") {
                    blocks.append(.code(code!.joined(separator: "\n")))
                    code = nil
                } else {
                    code!.append(line)
                }
                continue
            }
            if trimmed.hasPrefix("```") {
                flush()
                code = []
                continue
            }
            if trimmed.isEmpty {
                flush()
                continue
            }
            if let heading = trimmed.firstMatch(of: #/^(#{1,6})\s+(.*)$/#) {
                flush()
                blocks.append(.heading(heading.1.count, String(heading.2)))
                continue
            }
            if trimmed.wholeMatch(of: #/(-{3,}|\*{3,}|_{3,})/#) != nil {
                flush()
                blocks.append(.rule)
                continue
            }
            if trimmed.hasPrefix(">") {
                if !paragraph.isEmpty || !items.isEmpty { flush() }
                quote.append(String(trimmed.dropFirst()).trimmingCharacters(in: .whitespaces))
                continue
            }
            // A table: a row of cells, and under it the row of dashes.
            if trimmed.hasPrefix("|"), index < lines.count, isDivider(lines[index]) {
                flush()
                let header = cells(trimmed)
                var rows: [[String]] = []
                index += 1
                while index < lines.count, lines[index].trimmingCharacters(in: .whitespaces).hasPrefix("|") {
                    var row = cells(lines[index])
                    while row.count < header.count { row.append("") }
                    rows.append(Array(row.prefix(header.count)))
                    index += 1
                }
                blocks.append(.table(header, rows))
                continue
            }
            if let item = line.firstMatch(of: #/^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/#) {
                if !paragraph.isEmpty || !quote.isEmpty { flush() }
                let marker = String(item.2)
                let ordered = marker.first?.isNumber == true
                let indent = item.1.reduce(0) { $0 + ($1 == "\t" ? 4 : 1) }
                items.append(Item(marker: ordered ? marker.replacingOccurrences(of: ")", with: ".") : "•", ordered: ordered, depth: min(indent / 2, 3), text: String(item.3)))
                continue
            }
            // A line under a list item that is set in belongs to it.
            if !items.isEmpty, line.hasPrefix("  ") || line.hasPrefix("\t") {
                items[items.count - 1].text += "\n" + trimmed
                continue
            }
            if !items.isEmpty || !quote.isEmpty { flush() }
            paragraph.append(trimmed)
        }
        // Code still being written shows as code.
        if let code { blocks.append(.code(code.joined(separator: "\n"))) }
        flush()
        return blocks
    }

    private static func isDivider(_ line: String) -> Bool {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        return trimmed.hasPrefix("|") && trimmed.contains("-") && trimmed.allSatisfy { "|-: ".contains($0) }
    }

    private static func cells(_ line: String) -> [String] {
        var trimmed = line.trimmingCharacters(in: .whitespaces)
        if trimmed.hasPrefix("|") { trimmed.removeFirst() }
        if trimmed.hasSuffix("|") { trimmed.removeLast() }
        return trimmed.components(separatedBy: "|").map { $0.trimmingCharacters(in: .whitespaces) }
    }
}
