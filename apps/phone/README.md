# Titan phone app

A small iPhone app that shows the live [console](../console/README.md) in a web view. The pages come from the running
console, so a console change needs no new app build.

- It loads only the console's own address: `https`, one host, one port. Every other page and frame is blocked, so links
  to other sites do nothing. Live stories in review rounds come from a second port, so they show their captured picture.
- The check covers pages and frames. Images, scripts and requests made by a console page are left to the console.
- An item link opens that item. Inside the app it is the console's own `#/inbox/<id>` link. From another app, use the
  same link with `titan-console://` in place of `https://`.
- Sign in with a code from `titan-console login-link`, typed on the console's "Not signed in" page.

## Settings

Copy `Settings.example.xcconfig` to `Settings.xcconfig` and fill in the console host, its port and the Apple team id.
Git ignores the copy. Never commit those values.

## Build

Only a Mac with Xcode and [XcodeGen](https://github.com/yonaskolb/XcodeGen) can build it; follow
[MAC-TASK.md](MAC-TASK.md). There is no `package.json` on purpose: pnpm, turbo and CI skip this folder, and CI compiles
no Swift.

`App/ConsoleAddress.swift` holds the address check and imports only Foundation, so it and `Tests/LinkTests.swift` also
run with a Linux Swift toolchain.
