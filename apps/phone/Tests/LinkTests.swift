import Foundation
import XCTest

final class LinkTests: XCTestCase {
    private let itemRoute = "#/inbox/gate%3Arun-12%2Fapprove-merge"

    private func console() throws -> ConsoleAddress {
        try XCTUnwrap(ConsoleAddress(host: "console.example.test", port: "7500"))
    }

    private func url(_ text: String) throws -> URL {
        try XCTUnwrap(URL(string: text), text)
    }

    func testAnItemLinkOpensThatItem() throws {
        let page = try console().itemPage(for: url("https://console.example.test:7500/\(itemRoute)"))

        XCTAssertEqual(page?.absoluteString, "https://console.example.test:7500/\(itemRoute)")
    }

    func testAnItemLinkWithTheAppSchemeOpensTheSameItem() throws {
        let page = try console().itemPage(for: url("titan-console://console.example.test:7500/\(itemRoute)"))

        XCTAssertEqual(page?.absoluteString, "https://console.example.test:7500/\(itemRoute)")
    }

    func testAnItemLinkToAnyOtherAddressIsBlocked() throws {
        for origin in ["https://evil.example.test:7500", "titan-console://evil.example.test:7500", "http://console.example.test:7500"] {
            XCTAssertNil(try console().itemPage(for: url("\(origin)/\(itemRoute)")), origin)
        }
    }

    func testALinkThatNamesNoItemIsNotAnItemLink() throws {
        for path in ["", "#/inbox", "#/inbox/", "#/agents", "auth/login?code=x\(itemRoute)", "?next=x\(itemRoute)"] {
            XCTAssertNil(try console().itemPage(for: url("https://console.example.test:7500/\(path)")), path)
        }
    }

    func testEveryConsolePageMayLoad() throws {
        for page in ["https://console.example.test:7500/", "https://CONSOLE.example.test:7500/#/agents", "https://console.example.test:7500/auth/login"] {
            XCTAssertTrue(try console().allows(url(page)), page)
        }
    }

    func testAnyOtherAddressIsBlocked() throws {
        let others = [
            "https://example.org/",
            "http://console.example.test:7500/",
            "https://console.example.test/",
            "https://console.example.test:7501/",
            "https://console.example.test.evil.test:7500/",
            "https://evil.console.example.test:7500/",
            "https://console.example.test:7500@evil.test/",
            "https://someone@console.example.test:7500/",
            "file:///etc/hosts",
            "about:blank",
            "data:text/html,hello",
            "javascript:void(0)",
        ]
        for other in others {
            XCTAssertFalse(try console().allows(url(other)), other)
        }
    }

    func testTheDefaultHttpsPortNeedNotBeWritten() throws {
        let onDefaultPort = try XCTUnwrap(ConsoleAddress(host: "console.example.test", port: "443"))

        XCTAssertTrue(onDefaultPort.allows(try url("https://console.example.test/")))
    }

    func testPlaceholderSettingsGiveNoAddress() {
        for (host, port) in [("<host>.<tailnet>.ts.net", "7500"), ("", ""), ("console.example.test", "0"), ("console.example.test/x", "7500")] {
            XCTAssertNil(ConsoleAddress(host: host, port: port), "\(host):\(port)")
        }
    }
}
