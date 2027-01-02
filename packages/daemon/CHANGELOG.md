# @titan-design/daemon

## 0.10.0

### Minor Changes

- e114f17: `closeOnSignal(handle, onClose?)` closes a started daemon on SIGINT or SIGTERM after running a caller's `onClose`, and closes the handle even when `onClose` rejects. The console and codewatch apps drop their identical local copies.
- c759bad: Export `touchedPaths`, the build-closure path rule (TP-5798), so the console self-updater and the factory deployer share one copy.
- d1aa2f5: The signed-out page has a box to type or paste a sign-in code, for a web view or home-screen app that keeps its own cookies. It spends the same one-time code through the same same-origin `POST /auth/login`.

### Patch Changes

- eb89eaf: `/rpc` and `/mcp` now read request bodies with one parser. A whitespace-only `/mcp` body is treated like an empty one: the MCP transport answers 400 with JSON-RPC error `-32700`, where it used to get the `Invalid JSON body` envelope (code 64). `/rpc` behaves as before.
- 7890835: `McpServerOptions` takes an optional `toolSchema` (`ToolSchemaOptions`), which `listTools` passes to the registry's `commandToTool`.
- 240a2fd: A command can declare `mcp: false` to stay off the MCP surface: the daemon neither lists it nor runs it over MCP, while the CLI and `/rpc` still serve it. `factory.land` and `autoresearch.start` now declare it, so agents are no longer offered them as tools.
- 3d19ff3: Stop exporting symbols used only inside their own file; no public API change.
- 15f0901: `StartDaemonOptions` takes an optional `toolSchema`, which `startDaemon` passes to its `/mcp` route.
- dcee235: `watchTree` runs one rescan walk at a time on Linux. A walk slower than the debounce window used to overlap with the next, so a busy large tree piled up walks until the process ran out of heap and aborted (TP-7329).
- Updated dependencies [240a2fd]
- Updated dependencies [89cbb67]
  - @titan-design/registry@0.7.0

## 0.9.0

### Minor Changes

- 1ac0fa2: `startDaemon` takes `contentOrigin: { port, mountRoutes }`: a read-only origin on its own port for untrusted content, such as a built Storybook shown in an iframe. It serves only the product's routes, answers every method but GET and HEAD with 405, and has no `/rpc`, `/events`, `/health`, `/mcp` or `/auth/*`. It binds loopback and, with `remote`, the remote address behind the same TLS pair, port-bound Host check and auth gate, so the main listener's session cookie authenticates there with no sign-in route of its own. Every listener binds or none does; `handle.contentPort` reports the port. The new `containedFile(root, pathname)` resolves a URL path to a real file under a root chosen per request, refusing `..`, encoded separators and symlinks that leave the root, and returns the file's content type for `fileResponse`.
- 24f1577: Add `trackSecretFile(file, parse)`: the tracked, stat-checked secret file reader (symlink, not-regular, owner, mode refusals; re-read on change) for any secret shape. The caller injects the path and the parser; a parser's error text is never copied into the refusal. `trackTokenFile` is now `trackSecretFile(file, parseBase64Secret)`. Also exports `SecretRejection`, `SecretParser` and `parseBase64Secret`.
- 6554538: `onRpc` on `HttpAppOptions` and `startDaemon` reports `{ name, ms, bytes, status, surface }` for every `/rpc` answer. `bytes` is the exact length of the body sent, an unknown command reports `(unknown)`, and a sample never carries arguments, ids or the body. An observer that throws is ignored, so telemetry cannot fail a call.
- 9dd8d1c: `watchTree` takes an `ignore` list of directories under the root. It attaches no watcher to them and their events never fire `onChange`, so a host can keep its own state inside the watched tree.

### Patch Changes

- c8c02da: `startDaemon` now treats a reused pid as the running daemon only when the `/health` answer on the pid file's port reports that same `pid`. A 200 from a different daemon on that port no longer blocks start; the stale pid file is removed.
- e52ea15: A daemon started on an inherited socket (`listenFd`) now checks the socket's real address after binding and before the pid file is written. A socket listening beyond loopback throws `NonLoopbackBindError` unless `allowUnauthenticatedNonLoopback` is set, and with a `remote` listener configured it throws `RemoteBindError` even then. Before, only the `host` string was checked, which the inherited path never binds.
- 9b42150: Use the shared `isRecord`, `isObjectLike` and `errorCode` from `@titan-design/rpc-protocol/narrow` in place of local copies. Behaviour is unchanged.
- 90c93cf: An `/mcp` request on a daemon that inherits its listen socket now waits for the pid file to be written, as every other route already did. Before, the MCP handler was spliced in ahead of the readiness latch and answered during startup.
- 00fb3ee: Typed-lint burn-down: the daemon narrows caught errors, parsed JSON and the hono environment instead of asserting their types. A pid-file meta with wrongly typed fields now reads as the default for that field.
- 147ff5d: The file-watch test "never fires once closed" no longer races a real 10ms sleep against a 20ms debounce; fake timers hold the debounce pending until close. Test only; no production code changes.
- Updated dependencies [aa5085c]
- Updated dependencies [b6ce883]
- Updated dependencies [b6ce883]
- Updated dependencies [d184763]
- Updated dependencies [4515002]
- Updated dependencies [820d4d2]
- Updated dependencies [5edd38d]
- Updated dependencies [709ab1e]
  - @titan-design/registry@0.6.0
  - @titan-design/rpc-protocol@0.4.0

## 0.8.0

### Minor Changes

- 9b5d49f: Add `fileResponse(request, file, { contentType, cacheControl? })`: serves one already-resolved file with single-range `206`/`416` answers, HEAD, `Accept-Ranges` and `nosniff`, streaming from a `O_NOFOLLOW` open and refusing symlinks and non-regular files. Lets a daemon route serve media a browser can seek in.

## 0.7.0

### Minor Changes

- 448bcea: Add the `@titan-design/daemon/service` subpath: systemd value escaping (`noSpecifiers`, `quoteIfNeeded`, `execArg`), `userUnitDir`, the Homebrew-stable `stableNodePath`, `SYSTEM_PATH` and `servicePath(which, nodePath, binaries)`, so factory and titan stop carrying their own copies (TP-2473 a).
- 8f37474: Serve on an inherited listening socket: `StartDaemonOptions.listenFd` and `systemdListenFd()` (systemd `LISTEN_FDS`/`LISTEN_PID`). With no fd passed the daemon binds its port as before (TP-2346).

### Patch Changes

- 3fafd2e: The signed-out pages now say how to get a sign-in link: who to ask, that a link works once for ten minutes and dies on restart, that a session lasts 30 days, and that a home-screen app keeps its own cookies. `createDaemonAuth` and `remote` take an optional `signInHint` so a product names its own command; the console passes `titan-console login-link`.
- Updated dependencies [54b6d69]
  - @titan-design/registry@0.5.0

## 0.6.0

### Minor Changes

- 948d6de: `/events` is bounded. A new `eventLimits` option on `startDaemon` and `buildHttpApp` sets `maxSubscribers` (default 64, counted across both listeners; one more stream answers 503) and `maxQueued` (default 256 unwritten broadcasts per stream; one more disconnects that stream, so a slow client reconnects instead of silently missing a frame). `EventLimits` and `DEFAULT_EVENT_LIMITS` are exported.
- 875eee0: The remote listener now speaks only HTTPS. `RemoteListenerOptions.tls: { certFile, keyFile }` is required; a `remote` without it throws `RemoteBindError` before anything binds, so no setting serves plain HTTP beyond loopback. The pair is checked before binding (`TlsFileError` for a missing or unreadable file, a key that is not private to this user or not the certificate's, an expired certificate, or one that does not cover every `allowedHosts` name), and re-read every `tlsReloadMs` (60s) so a renewed certificate is served with no restart; a renewal that fails the checks keeps the last good pair. Remote origins are `https://` only (new `RequestGuardOptions.httpsOnly`), and the session cookie is always `Secure`.
- 718eda8: Cap every `POST /rpc/:name` body before it is buffered. The cap is 1 MiB by default (`DEFAULT_RPC_BODY_LIMIT`). Set `rpcBodyLimit: { maxBytes, perCommand }` on `startDaemon` or `buildHttpApp` to change it for all commands or for one. A body over the cap gets 413, whether the client sent a `Content-Length` or streamed it chunked. The auth gate's record survives the request swap the limit makes, so a gated `/rpc` call still reaches `createContext` with its credential.

### Patch Changes

- 84bd62f: A `/rpc` `Content-Length` that is not a number now gets 413 from the body cap instead of passing it. The daemon README names the remaining loopback residual: the cap bounds one body, not how many are in flight. The console's `inbox.deposit` body cap is now three times the stored 64 KB cap, so a valid deposit whose non-ASCII characters arrive as `\uXXXX` escapes is no longer refused with 413.
- Updated dependencies [1893149]
  - @titan-design/registry@0.4.0

## 0.5.0

### Minor Changes

- f8b7be1: Add session, login-code and bearer auth for a listener beyond loopback. New exports: `ensureTokenFile`, `rotateTokenFile`, `TokenFileError`, `mintLoginCode`, `consumeLoginCode`, `createLoginCodeLedger`, `signSession`, `verifySession`, `createDaemonAuth`, `authGate`, `mountAuthRoutes`, `getRequestAuth`, the constants `SESSION_COOKIE`, `LOGIN_PATH`, `LOGOUT_PATH`, `LOGIN_CODE_TTL_MS` and `SESSION_MAX_AGE_MS`, and the types `DaemonAuth`, `DaemonAuthOptions`, `LoginCodeLedger`, `RequestAuth` and `TokenFileProblem`. Login is two steps: `GET /auth/login?code=` renders an inert page, and its same-origin JSON `POST /auth/login` spends the code and sets the cookie. `createContext` now receives what the gate recorded as an optional second argument; nothing is gated by default, so loopback behaviour is unchanged.
- bf5cd2a: Add an authenticated remote listener. `startDaemon` takes `remote: { host, tokenFile, allowedHosts? }` and opens a second listener on that address and the same port. The loopback listener is unchanged. On the remote listener the Host/Origin guard and then the auth gate run before every route, Host and Origin match only with the bound port, and `/mcp` is never served. Both listeners bind or neither does, and `close()` shuts both. A loopback, wildcard or non-IP `remote.host`, or a remote listener beside an unauthenticated non-loopback `host`, throws the new `RemoteBindError`. New guard option `portOnly`. `RequestAuth` gains `peerLocal`, true when the peer is one of this machine's own addresses. New exports: `RemoteBindError` and the type `RemoteListenerOptions`.

### Patch Changes

- f88ac00: Answer a throwing `/mcp` handler with a JSON `errorEnvelope` (status 500, code `EXIT.SOFTWARE`) instead of a bare `String(err)` body.
- f320219: Fix a flaky port-conflict test: the first daemon now binds an ephemeral port instead of a probed one that a parallel test could take before the bind.
- 490489b: Split `watchTree` into small module-level helpers over a shared state object. Behavior is unchanged.
- ff6ff86: Pin in a test that closing a tree watcher clears its pending debounce timer. No runtime change.
- 37c2689: Add `EXIT.NOPERM` (77) and `RPC_STATUS.FORBIDDEN`. `rpcFailureStatus` maps a command that refuses its caller with `NOPERM` to 403, so `POST /rpc/:name` answers 403 for it instead of 500.
- 3c5b114: Add `EXIT.TEMPFAIL` (75) and `RPC_STATUS.TOO_MANY_REQUESTS`. `rpcFailureStatus` maps a command that refuses a caller over its limit with `TEMPFAIL` to 429, so `POST /rpc/:name` answers 429 for it instead of 500.
- d4ef157: Gate the daemon's built-in routes. `buildHttpApp` takes a `gate: DaemonAuth` option that runs right after the Host/Origin guard, so `/health`, `/version`, `/events`, `/rpc` and every `mountRoutes` route answer 401 without a credential; it also adds `POST /auth/logout`. The gate answers `/auth/login` itself (`GET`, `HEAD`, `POST`) and 405s every other method there, so a product catch-all can no longer receive them. On a gated app `/rpc` answers 401 rather than call `createContext` with no auth. `authGate` and `mountAuthRoutes` are no longer exported: mounting the gate inside `mountRoutes` or ahead of the guard left routes open. Ungated apps are unchanged.
- Updated dependencies [45f05b1]
- Updated dependencies [37c2689]
- Updated dependencies [3c5b114]
  - @titan-design/registry@0.3.3
  - @titan-design/rpc-protocol@0.3.0

## 0.4.1

### Patch Changes

- 179706a: Correct the watchTree platform-split docs and three stale comments (TP-1353, TP-1354).

## 0.4.0

### Minor Changes

- a20a6e3: `@titan-design/daemon` exports `getProcessStartTime(pid)`, which reads when a process started from `ps -o lstart=` in the C locale, or null when the pid has no process.

  `titan-factory service check` no longer reports a crash loop right after `service restart` or `launchctl kickstart -k`: a process under 5 minutes old whose `/health` body names the launchd pid is healthy, even though launchd recorded the killed run's non-zero exit. It reads process start time through the daemon helper instead of its own `ps` parser.

- 0e67551: `startDaemon` now rejects when the server fails to bind instead of raising an uncaught exception. A port already in use rejects with the new exported `DaemonPortInUseError` (carrying `port` and `host`); other bind errors such as `EACCES` reject with the original error.

## 0.3.3

### Patch Changes

- b62813c: `startDaemon` no longer refuses to start when the pid file names a live process that is not this daemon. After a reboot the OS can reuse the pid, which crash-looped supervised daemons. A live pid is treated as reused only when its start time is proven later than the pid file's mtime and the recorded port does not answer `/health`; the file is then logged as stale and removed. If the start time cannot be read, startup refuses and keeps the pid file. `StartDaemonOptions` gains an optional `processStartTime` seam.
- 3a4d4ed: Build README example paths from `os.homedir()`; Node never expands a literal `~`.

## 0.3.2

### Patch Changes

- Updated dependencies [1712421]
  - @titan-design/registry@0.3.2

## 0.3.1

### Patch Changes

- 17b952e: `startDaemon` now throws `NonLoopbackBindError` before binding when `host` is not loopback (127.0.0.0/8, `::1`, `::ffff:127.x.y.z`, `localhost`), because the daemon has no auth. The explicit `allowUnauthenticatedNonLoopback: true` option lifts the check; no environment variable does. `isLoopbackHost` is exported.

## 0.3.0

### Minor Changes

- dede06c: The daemon's guards now refuse a state-changing request (POST, PUT, PATCH, DELETE, including `/rpc/:name` and `/mcp`) that carries neither an `Origin` header nor a non-empty `X-Titan-Client` header, with a 403. Before, a missing `Origin` skipped the origin check. Non-browser callers must add `x-titan-client: <name>`; `CLIENT_HEADER` is exported from `@titan-design/rpc-protocol` and re-exported by `@titan-design/daemon`, and `liveSource` in `@titan-design/rpc-client` now sends it. `GuardedRequest` gains a `client` field (TP-238).

### Patch Changes

- Updated dependencies [dede06c]
  - @titan-design/rpc-protocol@0.2.0
  - @titan-design/registry@0.3.1

## 0.2.0

### Minor Changes

- f2c70e0: Add `mountStaticApp(app, { root, base, immutableDir })` for the `mountRoutes` seam (TP-140). It serves a built front end, or a single-file build, under a path prefix. It sets content types, `nosniff`, immutable caching for hashed assets, and `no-cache` elsewhere. Client routes fall back to `index.html`, and a missing asset gets 404. The page answers 503 until the app is built. Traversal is refused, by encoded segment, by symlink, and for dotfiles. It registers `GET` only, behind the existing guards.

### Patch Changes

- cb3b7e2: The wire contract now comes from `@titan-design/rpc-protocol`. `registry` re-exports `JsonEnvelope`, `EXIT`, `successEnvelope`, and `errorEnvelope`, and `daemon` re-exports `SseMessage`, so existing imports keep working. The bytes on the wire are unchanged (TP-138).
- Updated dependencies [cb3b7e2]
- Updated dependencies [cb3b7e2]
- Updated dependencies [e3128f0]
  - @titan-design/registry@0.3.0
  - @titan-design/rpc-protocol@0.1.0

## 0.1.4

### Patch Changes

- 18e3cf0: Guard every daemon route with a Host allowlist, an Origin allowlist, and a JSON-only body
  gate. A `text/plain` POST from a cross-origin page, or a request whose `Host` names a
  rebinding attacker, previously reached the registry and ran the command.

## 0.1.3

### Patch Changes

- Updated dependencies [4ce40d1]
  - @titan-design/registry@0.2.0

## 0.1.2

### Patch Changes

- a69ca96: Use one recursive `fs.watch` on macOS and Windows instead of a handle per directory.

  Per-directory watching cost one FSEvents handle per directory, and each close is a
  semaphore round-trip serialized on the main thread: measured at 7.9ms across 1,593
  directories, which is 12.6s of a daemon's SIGTERM handler. Linux keeps the hand-rolled
  crawl, where recursive `fs.watch` is version-dependent. `isWatching` and `whenWatching`
  keep their meaning — "writes here reach the change feed" — which under a recursive root
  watch is any existing path beneath it.

## 0.1.1

### Patch Changes

- 87ae1ee: Destroy lingering sockets on shutdown so SIGTERM always terminates the process.

  `server.close` resolves only once every open connection ends, and an MCP or `/events`
  client holds one for its whole session, so a daemon could outlive SIGTERM indefinitely
  and leave its port held against a restart. `close` now sweeps idle connections at once
  and destroys the rest after `shutdownGraceMs` (default 2000).

## 0.1.0

### Minor Changes

- 744fb7c: Extract the daemon host from active-work: a hono app serving `/health`, `/version`,
  `/events`, and `/rpc/:name`, with MCP spliced in at `/mcp`. Product concerns become
  parameters (`registry`, `createContext`, `stateDir`, `port`, `watchRoot`, `health`,
  `mountRoutes`, `formatError`, `logger`), and `startDaemon` returns a closable handle so the
  lifecycle is testable and never calls `process.exit`.

### Patch Changes

- Updated dependencies [48eace6]
  - @titan-design/registry@0.1.0
