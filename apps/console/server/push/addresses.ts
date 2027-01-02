/** The phones a push goes to: one 0600 JSON file the console owns. An address names a device, so no command returns one. */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const pushAddress = z.object({ id: z.string().min(1), address: z.string().min(1).max(512), addedAt: z.number() });
export type PushAddress = z.infer<typeof pushAddress>;

export interface AddressStore {
  /** Throws on a malformed file rather than reading as no phone. */
  list(): Promise<PushAddress[]>;
  /** An address already held keeps its entry. */
  add(address: string, now: number): Promise<PushAddress>;
  remove(ids: readonly string[]): Promise<void>;
}

async function readAddresses(file: string): Promise<PushAddress[]> {
  const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "[]";
    throw error;
  });
  try {
    return z.array(pushAddress).parse(JSON.parse(text));
  } catch {
    // No cause: a JSON error quotes the file, which holds device addresses, and the logger and callers would carry it.
    throw new Error("the push addresses file is malformed");
  }
}

async function writeAddresses(file: string, addresses: readonly PushAddress[]): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(addresses, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  await rename(temp, file);
}

export function addressStore(file: string): AddressStore {
  let last: Promise<unknown> = Promise.resolve();
  /** One change at a time, so a phone added while a dead one is removed is not lost. */
  const inTurn = <T>(change: () => Promise<T>): Promise<T> => {
    const turn = last.then(change, change);
    last = turn.catch(() => undefined);
    return turn;
  };
  return {
    list: () => readAddresses(file),
    add: (address, now) =>
      inTurn(async () => {
        const held = await readAddresses(file);
        const known = held.find((each) => each.address === address);
        if (known !== undefined) return known;
        const added = pushAddress.parse({ id: randomUUID(), address, addedAt: now });
        await writeAddresses(file, [...held, added]);
        return added;
      }),
    remove: (ids) => inTurn(async () => writeAddresses(file, (await readAddresses(file)).filter((each) => !ids.includes(each.id)))),
  };
}
