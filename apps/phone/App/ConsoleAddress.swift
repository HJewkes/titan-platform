import Foundation

/// The one origin this app may load. Foundation only, so the check also runs off a Mac.
struct ConsoleAddress {
    /// An item link from outside the app is the console's own link with this scheme in place of `https`.
    static let appScheme = "titan-console"
    private static let itemRoute = "/inbox/"

    let home: URL
    private let host: String
    private let port: Int

    /// Nil when the settings file still holds its placeholders.
    init?(host: String, port: String) {
        let isHostName = host.range(of: "^[a-z0-9-]+(\\.[a-z0-9-]+)+$", options: [.regularExpression, .caseInsensitive]) != nil
        guard isHostName, let port = Int(port), (1...65535).contains(port),
              let home = URL(string: "https://\(host.lowercased()):\(port)/")
        else { return nil }
        self.home = home
        self.host = host.lowercased()
        self.port = port
    }

    func allows(_ url: URL) -> Bool {
        url.scheme?.lowercased() == "https"
            && url.host?.lowercased() == host
            && (url.port ?? 443) == port
            && url.user == nil
            && url.password == nil
    }

    /// The page an item link opens, or nil for every other link.
    func itemPage(for link: URL) -> URL? {
        guard var parts = URLComponents(url: link, resolvingAgainstBaseURL: false) else { return nil }
        if parts.scheme?.lowercased() == Self.appScheme { parts.scheme = "https" }
        guard let page = parts.url, allows(page), ["", "/"].contains(parts.path), parts.query == nil,
              let route = parts.percentEncodedFragment, route.hasPrefix(Self.itemRoute), route != Self.itemRoute
        else { return nil }
        return page
    }
}
