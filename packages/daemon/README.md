# @titan-design/daemon

Host a `@titan-design/registry` on a loopback socket: JSON-RPC over HTTP, MCP over
streamable HTTP, Server-Sent Events, a recursive file watcher, and a pid file.

Tier 1 of the titan-platform DAG. Extracted from active-work's `src/server/` (TP-3).
Depends on `hono`, `@hono/node-server`, `@modelcontextprotocol/sdk`, and its tier-1 sibling
`@titan-design/registry`; `zod` is a peer (v4).

The package knows nothing about any product: paths, port, context, and error formatting
are all parameters.

## Run a daemon

```ts
import os from "node:os";
import path from "node:path";
import { mountStaticApp, startDaemon } from "@titan-design/daemon";

const stateDir = path.join(os.homedir(), ".local/state/my-product");
const watchRoot = path.join(os.homedir(), "my-product/data");

const handle = await startDaemon({
  registry,                                   // CommandRegistry<Ctx>
  createContext: (surface) => ({ warnings: [], format: "json", surface }),
  version: "1.4.0",
  stateDir,                                   // holds daemon.pid + daemon.meta.json
  port: 7400,                                 // 0 binds an ephemeral port
  toolPrefix: "my__",                         // omit to skip the /mcp route
  watchRoot,                                  // omit to skip live reload
  health: () => ({ index: indexer.status() }),
  mountRoutes: (app) => mountStaticApp(app, { root: "dist/ui", base: "/ui" }),
});

await handle.close(); // stops the watcher, closes the socket, releases the pid file
```

`handle.port` is the bound port, so `port: 0` is usable in tests. `runDaemonUntilSignal`
takes the same options, starts, waits for SIGTERM/SIGINT, then closes. Neither calls
`process.exit` — the caller decides how the process terminates.

## Surfaces

| Route | Behavior |
| --- | --- |
| `GET /health` | 503 `{ ok: false, starting: true }` until the pid file exists, then version, pid, uptime, port, and your `health()` fields |
| `GET /version` | `{ version }` |
| `GET /events` | SSE; `ready` on connect, `change` on every watch-tree change, `ping` every 25s |
| `POST /rpc/:name` | Runs the command: 403 bad Host/Origin or no Origin and no `X-Titan-Client`, 415 non-JSON Content-Type, 413 a body over `rpcBodyLimit` (1 MiB by default, checked before buffering), 404 unknown, 400 bad JSON or bad args (code 65), 403 a command refusing its caller (code 77), 429 a command refusing a caller over its limit (code 75), 500 on any other thrown error |
| `POST /mcp` | Stateless MCP; one server and transport per request |

The paths, the `/rpc` failure statuses, and the SSE event names come from
`@titan-design/rpc-protocol`, which a browser client can import on its own.

## Request guards

Every route is behind four checks, because an unauthenticated daemon on loopback is
reachable from every browser on the machine:

| Check | Applies to | Refusal |
| --- | --- | --- |
| `Host` is in the allowlist | every request | 403 |
| `Origin`, when sent, is in the allowlist | POST/PUT/PATCH/DELETE | 403 |
| `Origin` or a non-empty `X-Titan-Client` is sent | POST/PUT/PATCH/DELETE | 403 |
| `Content-Type` is `application/json` | POST/PUT/PATCH/DELETE | 415 |

The default allowlist is `localhost`, `127.0.0.1`, and `[::1]`, each with and without the
bound port, plus a non-default `host` option; origins are the `http://` and `https://`
forms of those. A state-changing request with no `Origin` header must send
`X-Titan-Client` with any non-empty value, conventionally the caller's name. `GET /health`
and `GET /version` need neither. A state-changing request must also carry a JSON
`Content-Type`. A cross-origin page can send neither the JSON body nor the custom header
without a preflight the daemon never answers.

A missing `Origin` alone is not trusted: browsers have omitted it (old releases, privacy
extensions, webviews), and a loopback peer address proves nothing because the attacking
page runs on this machine too. The header is not a secret and authenticates no one; any
local process can send it. It only proves the sender is not a web page.

Non-browser callers opt in explicitly. `liveSource` from `@titan-design/rpc-client` sends
the header already. A CLI or script adds `x-titan-client: <name>` to its `fetch`. An MCP
client configures it as a transport header, for example `"headers": { "x-titan-client":
"claude-code" }` in `.mcp.json` or `requestInit.headers` on the SDK's
`StreamableHTTPClientTransport`. `CLIENT_HEADER` is exported from `@titan-design/rpc-protocol`
and re-exported here.

```ts
await startDaemon({
  guards: { allowedHosts: ["daemon.internal"], allowedOrigins: ["https://console.internal"] },
  // ...
});
```

`createRequestGuard(options, () => port)` is exported on its own for a product that hosts
its own surfaces.

`/rpc` and MCP `CallTool` both go through the registry's `invokeCommand`, so the envelope
and exit codes are identical across surfaces. `ListTools` uses `commandToTool`, so tool
names are `${toolPrefix}${command.replaceAll(".", "__")}`. A command declaring `mcp: false` is
left out of `ListTools`, and `CallTool` answers it as an unknown tool; `/rpc` still serves it.

`rpcBodyLimit` bounds one body, not how many are in flight. A `Content-Length` that is not a
number gets 413 like one over the cap. N slow bodies on loopback can hold N times the cap
until Node's request timeout (300 s by default) drops them. This is left unbounded on
purpose: a loopback caller already runs as the owner's account and can spend memory in
plainer ways, while a bound would refuse honest callers, such as several agents posting at
once, with a status no client retries. The remote listener checks credentials before it
reads a body, so this residual is loopback's alone.

`/mcp` is spliced in ahead of hono on the raw Node server because the SDK's
`StreamableHTTPServerTransport` takes ownership of the response object.

## Port in use

If the requested port is taken, `startDaemon` rejects with `DaemonPortInUseError` (carrying
`port` and `host`, with the socket error as `cause`) rather than letting the server's
`error` event become an uncaught exception. Other bind failures such as `EACCES` reject with
the original error. The listener is removed once the server is listening, so a later runtime
error is not reported as a bind failure.

## Inherited socket (systemd socket activation)

Pass `listenFd` to serve on a socket that is already listening instead of binding
`host:port`. `systemdListenFd()` returns fd 3 when systemd passed exactly one socket to this
process (`LISTEN_PID` is this pid and `LISTEN_FDS` is 1). It removes `LISTEN_PID`,
`LISTEN_FDS` and `LISTEN_FDNAMES` from the environment so no child sees them. It returns
`undefined` when none were passed, or when `LISTEN_PID` names another process. It throws when
`LISTEN_FDS` is anything but 1.

```ts
import { startDaemon, systemdListenFd } from "@titan-design/daemon";

await startDaemon({ ...options, listenFd: systemdListenFd(), port: 7400 });
```

With no fd the daemon binds `port` exactly as before. With one, `handle.port`, `/health`
and the pid metadata report the socket's real port, and the `daemon started` log line names
`listenFd`. Requests the socket queued before this process listened are held until the pid
file exists rather than answered 503. `close()` closes this process's copy of the socket
only, so its owner keeps it listening and the next process accepts what queues in between.
A restart then refuses no connections. The remote listener still binds its own port.

The daemon checks the socket's real address after binding, not `host`. A socket that is not
bound to loopback throws `NonLoopbackBindError` before the pid file is written, unless
`allowUnauthenticatedNonLoopback` is set; with a `remote` listener it throws `RemoteBindError`
even then.

## Bind address

The daemon has no authentication, so `startDaemon` throws `NonLoopbackBindError` (carrying
the rejected `host`) before it binds unless the host is loopback: any `127.0.0.0/8`
address, `::1`, `::ffff:127.x.y.z`, or `localhost`. Hostnames are never resolved, so every
other name is refused, as are `0.0.0.0`, `::`, and the empty string. Passing
`allowUnauthenticatedNonLoopback: true` lifts the check and exposes every route to the
network; no environment variable does.

## Serving a built front end

`mountStaticApp(app, { root, base?, immutableDir? })` serves a built app through
`mountRoutes`:

```ts
mountRoutes: (app) => mountStaticApp(app, { root: path.resolve(here, "dashboard"), base: "/ui" }),
```

- `root` is a build directory holding `index.html`, or a single-file build's HTML file.
  Without it, every page answers 503 "not built", so a daemon can start before its front
  end exists.
- `GET <base>/<file>` serves the file with its content type and `nosniff`. Files under
  `immutableDir` (default `assets`, where Vite writes hashed names) get
  `public, max-age=31536000, immutable`. Everything else, `index.html` included, gets
  `no-cache`.
- A path with no extension is a client route and gets `index.html`. A missing file with an
  extension gets 404, because HTML in place of a script hides the real error. `<base>`
  redirects (308) to `<base>/`.
- Traversal is refused. Each segment is decoded once. `.`, `..`, an encoded `/` or `\`,
  NUL, a drive letter, or a bad escape gets 403. The resolved real path must stay inside
  the root's real path, so a symlink leading out also gets 403. Dotfiles are never served.
- Only `GET` is registered, after the core routes and behind the same guards. It cannot
  shadow `/rpc`, `/events`, or `/health`, and the Host check applies to every file.
- Range requests are not honoured: every file comes back whole, with no `Accept-Ranges`,
  so byte-range use such as large source maps or media is out of scope.

## A content origin

`contentOrigin: { port, mountRoutes }` opens a read-only origin on its own port for content
the daemon must not trust: product routes only, `GET` and `HEAD` only, no `/rpc`, `/events`,
`/health`, `/mcp` or `/auth/*`. With `remote` it also binds the remote address behind the
same TLS pair, Host check and auth gate, so the main listener's session cookie works there.
`handle.contentPort` reports the bound port. `containedFile(root, pathname)` resolves a URL
path under a root chosen per request with `mountStaticApp`'s traversal rules, for
`fileResponse` to serve. Details: `site/reference/daemon.md`.

## The seams

- `createContext(surface)` builds the per-request context. The daemon never knows what a
  product's context contains; `surface` is `"http"` or `"mcp"`.
- `health()` extends the `/health` payload with product state. Core fields win a collision.
- `mountRoutes(app)` adds product routes (a dashboard, static assets) to the same hono app.
- `formatError` maps a thrown value to `{ message, code }` for every surface.
- `logger` accepts anything with pino's `(fields, message)` shape; `consoleLogger` (stderr)
  is the default and `silentLogger` is available for tests.

## Utilities

Exported on their own because they are the reusable pieces:

- `watchTree(root, onChange, { debounceMs, onError, ignore })` — recursive watcher that debounces
  bursts into one callback. Directories listed in `ignore` are neither watched nor reported. On macOS and Windows it holds one native recursive `fs.watch`
  handle on `root`; elsewhere (Linux), where `recursive` is version-dependent, it walks
  the tree and holds one handle per directory, re-walking after changes to attach to new
  directories, one walk at a time. `isWatching(dir)` is true for any existing
  path under a recursive root even though it has no handle of its own. `whenWatching(dir)`
  resolves when a path is covered, so tests never sleep.
- `EventHub` — subscribe/broadcast fan-out that drops throwing subscribers rather than
  letting one dead connection wedge the rest.
- `daemonPaths(stateDir)`, `writePidFile`, `readPidFile`, `removePidFile` — atomic
  (temp-file + rename) pid and metadata files. `removePidFile(paths, pid)` only unlinks
  while the file still names `pid`, so a supervised restart cannot delete its successor's.
- `isProcessAlive(pid)`, `getProcessCommand(pid)` — liveness plus the identity check that
  catches a recycled pid.
- `probeHealth(port, { host, timeoutMs })` — `GET /health`, null on any failure.
- `buildHttpApp(options)` — the hono app alone, testable through `app.request()`.
- `createMcpServer`, `attachHandlers`, `listTools`, `invokeTool`, `runMcpStdio` — the MCP
  projection, usable over stdio without running a daemon.

## Service units (`./service`)

`@titan-design/daemon/service` holds the pieces a product needs to write its own systemd
user unit or launchd plist for a daemon. It is a separate entry so `node:fs` stays out of
the main one.

- `noSpecifiers`, `quoteIfNeeded`, `execArg` — systemd expands `%` specifiers in every
  value and `$VAR` in `ExecStart`, and splits on whitespace; these double the literal `%`
  and `$` and quote a word with whitespace, a quote or a backslash, so a path such as
  `/srv/my x/50%` reaches the process unchanged.
- `userUnitDir(home, xdgConfigHome?)` — `<config>/systemd/user`, ignoring a relative
  `XDG_CONFIG_HOME` as the XDG spec requires.
- `stableNodePath(execPath, probe?)` — prefers the Homebrew prefix symlink
  (`/opt/homebrew/bin/node`, or `opt/<formula>` for `node@20`) over a versioned Cellar
  path, which `brew upgrade` deletes, but only when the symlink resolves to the same binary.
- `servicePath(which, nodePath, binaries)` and `SYSTEM_PATH` — a supervisor starts a job
  with the four system directories only, so this builds a PATH from the directories of the
  binaries the service runs by bare name, then node's, then `SYSTEM_PATH`, de-duplicated.
  It throws on a directory containing `:` and reports binaries `which` did not find.
