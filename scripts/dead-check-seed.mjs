// Seeds a --paths dead:check from just its packages' rows of the machine seed (TP-7251). Given the whole graph, the indexer
// takes every package outside the scope for deleted and re-extracts each file that imports one, which is nearly all of them.
import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { removeDb } from "./dag-check-seed.mjs";

// "0" sorts directly after "/", so each range holds exactly the ids under one dir, its files' symbols included.
const inDirs = (column, dirs) => `(${dirs.map(() => `(${column} >= ? AND ${column} < ?)`).join(" OR ")})`;
const dirBounds = (dirs) => dirs.flatMap((dir) => [`${dir}/`, `${dir}0`]);

function fileHasher(graph, root) {
  const hashes = new Map();
  return (id) => {
    if (!hashes.has(id)) {
      try {
        hashes.set(id, graph.hashContent(readFileSync(path.join(root, id), "utf8")));
      } catch {
        hashes.set(id, null);
      }
    }
    return hashes.get(id);
  };
}

/** The reusable snapshot sharing the most of the scope's files with the tree, the newest on a tie; null when none shares any. */
function pickBasis(db, { graph, root, dirs }) {
  const hashOf = fileHasher(graph, root);
  const fingerprints = db.prepare(`SELECT file_id, content_hash FROM seed.file_fingerprint WHERE snapshot_id = ? AND ${inDirs("file_id", dirs)}`);
  const snapshots = db.prepare("SELECT id FROM seed.snapshot WHERE index_version = ? ORDER BY taken_at DESC, id DESC").all(graph.INDEX_VERSION);
  let best = { id: null, shared: 0 };
  for (const { id } of snapshots) {
    const shared = fingerprints.all(id, ...dirBounds(dirs)).filter((f) => hashOf(f.file_id) === f.content_hash).length;
    if (shared > best.shared) best = { id, shared };
  }
  return best.id;
}

/** Leaves commit_hash out, as forgetSeedCommits does, and metrics, which dead:check never reads. */
function copyBasis(db, id, dirs) {
  const bounds = dirBounds(dirs);
  const copy = (table, columns, where, params) =>
    db.prepare(`INSERT INTO main.${table} (${columns}) SELECT ${columns} FROM seed.${table} WHERE ${where}`).run(...params);
  db.exec("BEGIN");
  copy("snapshot", "id, ref, taken_at, index_version", "id = ?", [id]);
  copy("file_fingerprint", "snapshot_id, file_id, content_hash, structural_hash", `snapshot_id = ? AND ${inDirs("file_id", dirs)}`, [id, ...bounds]);
  // A reused file's fragment names the npm packages it imports, and those nodes sit under no dir.
  copy("node", "snapshot_id, id, kind, name, parent_id, attrs, language, role", `snapshot_id = ? AND (kind = 'external' OR ${inDirs("id", dirs)})`, [id, ...bounds]);
  copy("edge", "snapshot_id, src_id, dst_id, kind, attrs", `snapshot_id = ? AND ${inDirs("src_id", dirs)}`, [id, ...bounds]);
  db.exec("COMMIT");
}

/**
 * Writes the work graph at `dbPath` and returns true, or leaves no file and returns false when the seed holds nothing to
 * reuse. Runs replace the seed by rename and never write it in place, so it is read as immutable: no lock, and no
 * -wal or -shm file left beside it for the next seed to inherit.
 */
export function writeScopedSeed({ graph, seedPath, dbPath, root, dirs }) {
  graph.openCodeGraph(dbPath).close();
  const db = new DatabaseSync(dbPath);
  let basis = null;
  try {
    db.prepare("ATTACH DATABASE ? AS seed").run(`${pathToFileURL(seedPath).href}?immutable=1`);
    basis = pickBasis(db, { graph, root, dirs });
    if (basis !== null) copyBasis(db, basis, dirs);
  } finally {
    db.close();
    if (basis === null) removeDb(dbPath);
  }
  return basis !== null;
}
