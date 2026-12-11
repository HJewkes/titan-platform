export type ModuleImporter = (name: string) => Promise<unknown>;

export const importPeer: ModuleImporter = (name) => import(name);

export function missingPeerMessage(peer: string, feature: string): string {
  return `${peer} is not installed; run \`npm i ${peer}\` to use ${feature}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Imports an optional peer, naming the install command when it is absent. */
export async function loadOptionalPeer(
  importModule: ModuleImporter,
  peer: string,
  feature: string,
): Promise<Record<string, unknown>> {
  let mod: unknown;
  try {
    mod = await importModule(peer);
  } catch (err) {
    throw new Error(missingPeerMessage(peer, feature), { cause: err });
  }
  if (!isRecord(mod)) throw new Error(missingPeerMessage(peer, feature));
  return mod;
}
