# Phone notifications

`TITAN_CONSOLE_PUSH` sets the mode. Any value but these three is refused.

| Value | What happens |
| --- | --- |
| `off` (default) | Nothing is read, logged or sent |
| `shadow` | Each notice is logged to `$TITAN_CONSOLE_STATE/push/shadow.jsonl`, and nothing leaves the machine |
| `on` | Each notice is logged to `push/on.jsonl`, then sent. No sender reaches a phone yet, so for now `on` neither logs nor sends. Turning it on is an owner step |

`policy.ts` is the one table of what may notify and when: the kinds, quiet hours, gather hours and limits. Its hours are
the machine's local time.

- **A message carries no item text.** A sender gets a fixed sentence, a random number, a count and an expiry. The log maps
  the number to the keys of its asks and stays on the machine.
- **The log line comes first.** It is synced to disk before the send, so a restart or a failed send never repeats a notice.
- **A later ask gets its own notice.** A question or background prompt that joins an already notified row is sent under
  its own kind and open time. A gate's own notifier ask is not, as the gate's notice stands for it.
- **A repeating alarm notifies once.** Its row lists every open repeat's source, so the earlier notice still covers it.
- **Gaps stop everything.** While the inbox cannot read one of its sources, no notice is sent and none is replaced. One
  malformed deposit file is enough, and the Config page then says notices are held back.
- **A new sender** implements `PushSender` in `sender.ts` and is returned by `senderFor("on")`.

`push.status` and the card on the Config page show the mode, counts and times, never an address or an item.
