import SwiftUI

// The pieces every screen is built from, so they all look alike: buttons,
// fields, and the grouped cards of settings and the first-run steps.

/// The web's default button: filled with the accent colour.
struct PrimaryButton: View {
    let title: String
    var icon: String?
    var busy = false
    var disabled = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if busy { ProgressView().tint(Theme.primaryForeground) } else if let icon { Icon(icon, size: 18) }
                Text(title).font(.inter(16, .medium))
            }
            .foregroundStyle(Theme.primaryForeground)
            .frame(maxWidth: .infinity, minHeight: 50)
            .background(Theme.primary.opacity(disabled ? 0.45 : 1), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .buttonStyle(PressStyle())
        .disabled(busy || disabled)
    }
}

/// The web's outline button.
struct OutlineButton: View {
    let title: String
    var icon: String?
    var busy = false
    var destructive = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if busy { ProgressView() } else if let icon { Icon(icon, size: 18) }
                Text(title).font(.inter(15, .medium)).lineLimit(1).minimumScaleFactor(0.85)
            }
            .foregroundStyle(destructive ? Theme.destructive : Theme.foreground)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(Theme.background, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.border))
        }
        .buttonStyle(PressStyle())
        .disabled(busy)
    }
}

/// A button that reads as a link, for the lesser choice under a form.
struct LinkButton: View {
    let title: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.inter(15, .medium, relativeTo: .subheadline))
                .foregroundStyle(Theme.accentText)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// Gives a little under the finger, as the web's buttons do on press.
struct PressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.82 : 1)
            .scaleEffect(configuration.isPressed ? 0.985 : 1)
            .animation(.snappy(duration: 0.12), value: configuration.isPressed)
    }
}

/// A labelled text field in the web's input shape.
struct Field: View {
    let label: String
    @Binding var text: String
    var prompt = ""
    var secure = false
    var keyboard: UIKeyboardType = .default
    var content: UITextContentType?
    var capitalization: TextInputAutocapitalization = .never
    var submit: SubmitLabel = .next
    var onSubmit: () -> Void = {}

    @State private var revealed = false
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(label)
                .font(.inter(14, .medium, relativeTo: .subheadline))
                .foregroundStyle(Theme.foreground)
            HStack(spacing: 8) {
                Group {
                    if secure, !revealed {
                        SecureField("", text: $text, prompt: Text(prompt).foregroundStyle(Theme.mutedForeground))
                    } else {
                        TextField("", text: $text, prompt: Text(prompt).foregroundStyle(Theme.mutedForeground))
                            .keyboardType(keyboard)
                    }
                }
                .font(.inter(16))
                .foregroundStyle(Theme.foreground)
                .textContentType(content)
                .textInputAutocapitalization(capitalization)
                .autocorrectionDisabled()
                .submitLabel(submit)
                .onSubmit(onSubmit)
                .focused($focused)
                if secure {
                    Button { revealed.toggle() } label: {
                        Icon(revealed ? "view-off-slash" : "view", size: 20)
                            .foregroundStyle(Theme.mutedForeground)
                            .frame(width: 32, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(revealed ? t("Hide password", "Wachtwoord verbergen") : t("Show password", "Wachtwoord tonen"))
                }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 50)
            .background(Theme.background, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(focused ? Theme.accentText : Theme.input, lineWidth: focused ? 1.5 : 1))
            .contentShape(Rectangle())
            .onTapGesture { focused = true }
        }
        .accessibilityElement(children: .contain)
    }
}

/// What went wrong, above the button that would try again.
struct ErrorLine: View {
    let text: String?

    var body: some View {
        if let text {
            HStack(alignment: .top, spacing: 8) {
                Icon("alert-02", size: 16).padding(.top, 1)
                Text(text).font(.inter(14, relativeTo: .subheadline))
                Spacer(minLength: 0)
            }
            .foregroundStyle(Theme.destructive)
            .transition(.opacity)
        }
    }
}

// MARK: Grouped screens

/// The background settings and steps sit on: a shade off white, so cards lift.
struct GroupedScreen<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 26) { content }
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .padding(.bottom, 32)
                .frame(maxWidth: 600)
                .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.sidebar.ignoresSafeArea())
    }
}

/// A titled card of rows, with a line of explanation under it.
struct Card<Content: View>: View {
    var title: String?
    var footer: String?
    @ViewBuilder var content: Content

    init(_ title: String? = nil, footer: String? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.footer = footer
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let title {
                Text(title)
                    .font(.inter(13, .medium, relativeTo: .footnote))
                    .foregroundStyle(Theme.mutedForeground)
                    .padding(.horizontal, 6)
                    .accessibilityAddTraits(.isHeader)
            }
            // Rows are told apart by a hairline that starts where their words do.
            _VariadicView.Tree(Divided()) { content }
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.border))
            if let footer {
                Text(footer)
                    .font(.inter(12.5, relativeTo: .caption))
                    .foregroundStyle(Theme.mutedForeground)
                    .padding(.horizontal, 6)
            }
        }
    }
}

private struct Divided: _VariadicView_MultiViewRoot {
    func body(children: _VariadicView.Children) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(children) { child in
                child
                if child.id != children.last?.id {
                    Rectangle().fill(Theme.border).frame(height: 1).padding(.leading, 16)
                }
            }
        }
    }
}

/// One line of a group: an icon, words, and a value or a way on.
struct Row<Trailing: View>: View {
    var icon: String?
    var iconColor: Color = Theme.mutedForeground
    let title: String
    var detail: String?
    var destructive = false
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(spacing: 12) {
            if let icon {
                Icon(icon, size: 20).foregroundStyle(destructive ? Theme.destructive : iconColor).frame(width: 24)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.inter(16))
                    .foregroundStyle(destructive ? Theme.destructive : Theme.foreground)
                if let detail {
                    Text(detail)
                        .font(.inter(13, relativeTo: .footnote))
                        .foregroundStyle(Theme.mutedForeground)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 8)
            trailing
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(minHeight: 52)
        .contentShape(Rectangle())
    }
}

extension Row where Trailing == EmptyView {
    init(icon: String? = nil, iconColor: Color = Theme.mutedForeground, title: String, detail: String? = nil, destructive: Bool = false) {
        self.init(icon: icon, iconColor: iconColor, title: title, detail: detail, destructive: destructive) { EmptyView() }
    }
}

/// A row that leads somewhere: its value, then a chevron.
struct LinkRow<Destination: View>: View {
    var icon: String?
    let title: String
    var detail: String?
    var value: String?
    @ViewBuilder var destination: Destination

    var body: some View {
        NavigationLink {
            destination
        } label: {
            Row(icon: icon, title: title, detail: detail) {
                if let value {
                    Text(value)
                        .font(.inter(15, relativeTo: .subheadline))
                        .foregroundStyle(Theme.mutedForeground)
                        .lineLimit(1)
                }
                Chevron()
            }
        }
        .buttonStyle(RowPressStyle())
    }
}

/// A row that does something when tapped.
struct ActionRow: View {
    var icon: String?
    let title: String
    var detail: String?
    var value: String?
    var destructive = false
    var external = false
    var busy = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Row(icon: icon, title: title, detail: detail, destructive: destructive) {
                if let value {
                    Text(value).font(.inter(15, relativeTo: .subheadline)).foregroundStyle(Theme.mutedForeground).lineLimit(1)
                }
                if busy { ProgressView() } else if external { Icon("arrow-up-right-01", size: 16).foregroundStyle(Theme.mutedForeground) }
            }
        }
        .buttonStyle(RowPressStyle())
        .disabled(busy)
    }
}

struct ToggleRow: View {
    var icon: String?
    let title: String
    var detail: String?
    @Binding var isOn: Bool

    var body: some View {
        Toggle(isOn: $isOn) {
            HStack(spacing: 12) {
                if let icon { Icon(icon, size: 20).foregroundStyle(Theme.mutedForeground).frame(width: 24) }
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.inter(16)).foregroundStyle(Theme.foreground)
                    if let detail {
                        Text(detail)
                            .font(.inter(13, relativeTo: .footnote))
                            .foregroundStyle(Theme.mutedForeground)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
        .tint(Theme.primary)
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(minHeight: 52)
    }
}

struct Chevron: View {
    var body: some View {
        Icon("arrow-right-01", size: 16).foregroundStyle(Theme.mutedForeground.opacity(0.7))
    }
}

struct RowPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.background(configuration.isPressed ? Theme.accent : .clear)
    }
}

/// A small word in a pill: a role, a state.
struct Badge: View {
    let text: String
    var tone: Color = Theme.mutedForeground

    var body: some View {
        Text(text)
            .font(.inter(12, .medium, relativeTo: .caption))
            .foregroundStyle(tone)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(tone.opacity(0.12), in: Capsule())
    }
}

/// An organization's initial on its own colour, as the web's picker shows it.
struct OrgMark: View {
    let name: String
    var size: CGFloat = 32

    var body: some View {
        Text(String(name.trimmingCharacters(in: .whitespaces).prefix(1)).uppercased())
            .font(.inter(size * 0.44, .semibold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(Theme.avatarColor(name), in: RoundedRectangle(cornerRadius: size * 0.28, style: .continuous))
            .accessibilityHidden(true)
    }
}

extension View {
    /// The title bar every pushed settings page has.
    func page(_ title: String) -> some View {
        navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.sidebar, for: .navigationBar)
    }
}
