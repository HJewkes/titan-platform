import SwiftUI
import WebKit

/// Owns the web view and refuses every page outside the console's address.
@MainActor
final class ConsoleWeb: NSObject, ObservableObject, WKNavigationDelegate {
    @Published private(set) var isUnreachable = false
    let webView = WKWebView()
    private let address: ConsoleAddress
    private var lastPage: URL

    init(address: ConsoleAddress) {
        self.address = address
        lastPage = address.home
        super.init()
        webView.navigationDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        load(address.home)
    }

    func open(_ link: URL) {
        if let page = address.itemPage(for: link) { load(page) }
    }

    func retry() {
        load(lastPage)
    }

    private func load(_ page: URL) {
        lastPage = page
        isUnreachable = false
        webView.load(URLRequest(url: page))
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = navigationAction.request.url, address.allows(url) else { return .cancel }
        // A link for a new tab has no frame to load in, so it opens in this one.
        guard navigationAction.targetFrame != nil else {
            load(url)
            return .cancel
        }
        return .allow
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        guard let url = navigationResponse.response.url, address.allows(url) else { return .cancel }
        return .allow
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        // A page this app refused, or one replaced by a newer load, fails outside NSURLErrorDomain or as cancelled.
        let failure = error as NSError
        isUnreachable = failure.domain == NSURLErrorDomain && failure.code != NSURLErrorCancelled
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        load(webView.url ?? lastPage)
    }
}

struct WebPage: UIViewRepresentable {
    let webView: WKWebView

    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
