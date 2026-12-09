import SwiftUI

/// When a conversation should come back (`components/when-picker.tsx`): the
/// usual moments, or one picked by hand.
struct SnoozeSheet: View {
    let thread: MailThread

    @Environment(MailStore.self) private var store
    @Environment(Navigator.self) private var navigator
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        WhenSheet(title: t("Snooze", "Uitstellen"), confirm: { t("Snooze until \($0)", "Uitstellen tot \($0)") }) { date in
            navigator.act(.archive, on: thread, store: store, compact: sizeClass == .compact, until: date)
        }
    }
}

/// Picks a moment: for snoozing a conversation, or for sending a message later.
struct WhenSheet: View {
    let title: String
    /// The words on the button for a moment picked by hand, given that moment.
    let confirm: (String) -> String
    let pick: (Date) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var picking = false
    @State private var custom = Date().addingTimeInterval(24 * 3600)

    private struct Option: Identifiable {
        let id: String
        let icon: String
        let title: String
        let date: Date
    }

    private var options: [Option] {
        let calendar = Calendar.current
        let now = Date()
        func morning(_ day: Date) -> Date { calendar.date(bySettingHour: 8, minute: 0, second: 0, of: day) ?? day }
        func next(weekday: Int) -> Date {
            morning(calendar.nextDate(after: now, matching: DateComponents(weekday: weekday), matchingPolicy: .nextTime) ?? now)
        }
        var list: [Option] = []
        let hour = calendar.component(.hour, from: now)
        if hour < 15 {
            let later = calendar.date(byAdding: .hour, value: 3, to: now) ?? now
            let rounded = calendar.date(bySetting: .minute, value: 0, of: later) ?? later
            list.append(Option(id: "later", icon: "coffee-02", title: t("Later today", "Later vandaag"), date: rounded > now ? rounded : later))
        } else if hour < 20 {
            let evening = calendar.date(bySettingHour: 20, minute: 0, second: 0, of: now) ?? now
            list.append(Option(id: "evening", icon: "moon-02", title: t("This evening", "Vanavond"), date: evening))
        }
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: now) ?? now
        list.append(Option(id: "tomorrow", icon: "sunrise", title: t("Tomorrow", "Morgen"), date: morning(tomorrow)))
        list.append(Option(id: "weekend", icon: "sun-03", title: t("This weekend", "Dit weekend"), date: next(weekday: 7)))
        list.append(Option(id: "week", icon: "calendar-03", title: t("Next week", "Volgende week"), date: next(weekday: 2)))
        // On a Friday the weekend is tomorrow, on a Sunday next week is: each moment once.
        var seen: Set<Date> = []
        return list.filter { seen.insert($0.date).inserted }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 2) {
                    ForEach(options) { option in
                        Button { snooze(option.date) } label: {
                            HStack(spacing: 12) {
                                Icon(option.icon, size: 20).foregroundStyle(Theme.mutedForeground)
                                Text(option.title).font(.inter(16)).foregroundStyle(Theme.foreground)
                                Spacer()
                                Text(formatMoment(option.date))
                                    .font(.inter(14, relativeTo: .subheadline))
                                    .monospacedDigit()
                                    .foregroundStyle(Theme.mutedForeground)
                            }
                            .padding(.horizontal, 12)
                            .frame(minHeight: 50)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                    Button { withAnimation(.snappy(duration: 0.2)) { picking.toggle() } } label: {
                        HStack(spacing: 12) {
                            Icon("calendar-add-01", size: 20).foregroundStyle(Theme.mutedForeground)
                            Text(t("Pick a moment", "Kies een moment")).font(.inter(16)).foregroundStyle(Theme.foreground)
                            Spacer()
                        }
                        .padding(.horizontal, 12)
                        .frame(minHeight: 50)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    if picking {
                        DatePicker("", selection: $custom, in: Date().addingTimeInterval(60)..., displayedComponents: [.date, .hourAndMinute])
                            .datePickerStyle(.graphical)
                            .labelsHidden()
                            .tint(Theme.accentText)
                            .padding(.horizontal, 8)
                        PrimaryButton(title: confirm(formatMoment(custom))) { snooze(custom) }
                            .padding(.horizontal, 12)
                            .padding(.top, 4)
                    }
                }
                .padding(8)
            }
            .background(Theme.background)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(t("Cancel", "Annuleren")) { dismiss() }.foregroundStyle(Theme.foreground)
                }
            }
        }
    }

    private func snooze(_ date: Date) {
        dismiss()
        pick(date)
    }
}

/// A small segmented control, as the web draws its filters (`.invoice-filter`).
struct Segmented<Value: Hashable>: View {
    @Binding var selection: Value
    let options: [(Value, String)]

    var body: some View {
        HStack(spacing: 2) {
            ForEach(options, id: \.0) { value, label in
                let selected = selection == value
                Button {
                    withAnimation(.snappy(duration: 0.18)) { selection = value }
                } label: {
                    Text(label)
                        .font(.inter(14, .medium, relativeTo: .subheadline))
                        .foregroundStyle(selected ? Theme.foreground : Theme.mutedForeground)
                        .frame(maxWidth: .infinity, minHeight: 36)
                        .background {
                            if selected {
                                RoundedRectangle(cornerRadius: 7, style: .continuous)
                                    .fill(Theme.background)
                                    .shadow(color: .black.opacity(0.12), radius: 1, y: 1)
                            }
                        }
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .padding(2)
        .background(Theme.muted, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
    }
}
