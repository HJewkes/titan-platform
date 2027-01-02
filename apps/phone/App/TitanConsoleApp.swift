import SwiftUI

@main
struct TitanConsoleApp: App {
    private let address = ConsoleAddress(host: Self.setting("ConsoleHost"), port: Self.setting("ConsolePort"))

    var body: some Scene {
        WindowGroup {
            if let address {
                ConsoleScreen(address: address)
            } else {
                ContentUnavailableView(
                    "No console address",
                    systemImage: "gearshape",
                    description: Text("This build has no console address. Fill in Settings.xcconfig and build again.")
                )
            }
        }
    }

    private static func setting(_ key: String) -> String {
        Bundle.main.object(forInfoDictionaryKey: key) as? String ?? ""
    }
}

struct ConsoleScreen: View {
    @StateObject private var console: ConsoleWeb

    init(address: ConsoleAddress) {
        _console = StateObject(wrappedValue: ConsoleWeb(address: address))
    }

    var body: some View {
        WebPage(webView: console.webView)
            .overlay {
                if console.isUnreachable { UnreachableView { console.retry() } }
            }
            .onOpenURL { console.open($0) }
    }
}

struct UnreachableView: View {
    let retry: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label("Can't reach the console", systemImage: "wifi.slash")
        } description: {
            Text("Check that Tailscale is on.")
        } actions: {
            Button("Try again", action: retry)
        }
        .background(.background)
    }
}
