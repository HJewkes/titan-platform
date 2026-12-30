import type { LayoutNode } from "./schema.js";

export interface SizedPane {
  id: string;
  columns: number;
  rows: number;
}

type Direction = "vertical" | "horizontal";

/** One way a run of neighbouring panes could tile a rectangle. */
interface Tiling {
  node: LayoutNode;
  columns: number;
  rows: number;
  panes: number;
}

/** A terminal cell is about twice as tall as it is wide. */
const CELL_HEIGHT_IN_WIDTHS = 2;

/** Dividers and title bars cost a stacked pane a cell or two, so nested runs may differ by that. */
const slack = (a: Tiling, b: Tiling): number => 2 * (a.panes + b.panes - 2);

const childrenIn = (node: LayoutNode, direction: Direction): LayoutNode[] =>
  "split" in node && node.split === direction ? node.children : [node];

const joinNodes = (direction: Direction, a: LayoutNode, b: LayoutNode): LayoutNode => ({
  split: direction,
  children: [...childrenIn(a, direction), ...childrenIn(b, direction)],
});

function joins(a: Tiling, b: Tiling): Tiling[] {
  const panes = a.panes + b.panes;
  const found: Tiling[] = [];
  if (Math.abs(a.rows - b.rows) <= slack(a, b)) {
    found.push({ node: joinNodes("vertical", a.node, b.node), columns: a.columns + b.columns, rows: Math.max(a.rows, b.rows), panes });
  }
  if (Math.abs(a.columns - b.columns) <= slack(a, b)) {
    found.push({ node: joinNodes("horizontal", a.node, b.node), columns: Math.max(a.columns, b.columns), rows: a.rows + b.rows, panes });
  }
  return found;
}

/** Tilings of the same size are interchangeable to every larger run, so one of each is kept. */
const distinctSizes = (tilings: Tiling[]): Tiling[] => [
  ...new Map(tilings.map((tiling) => [`${tiling.columns}x${tiling.rows}`, tiling])).values(),
];

/** Every size the whole list can tile, built up from single panes to longer runs. */
function tilings(panes: readonly SizedPane[]): Tiling[] {
  const runs = new Map<string, Tiling[]>();
  const run = (start: number, end: number): Tiling[] => runs.get(`${start}:${end}`) ?? [];
  panes.forEach(({ id, columns, rows }, at) => runs.set(`${at}:${at + 1}`, [{ node: { pane: id }, columns, rows, panes: 1 }]));
  for (let length = 2; length <= panes.length; length++) {
    for (let start = 0; start + length <= panes.length; start++) {
      const end = start + length;
      const cuts = Array.from({ length: length - 1 }, (_, offset) => start + offset + 1);
      const found = cuts.flatMap((cut) => run(start, cut).flatMap((a) => run(cut, end).flatMap((b) => joins(a, b))));
      runs.set(`${start}:${end}`, distinctSizes(found));
    }
  }
  return run(0, panes.length);
}

/**
 * A split tree for one tab's panes, listed in iTerm2's order. iTerm2 does not say
 * how splits nest, and two equal panes fit side by side as well as stacked, so of
 * the trees the sizes allow this takes the one shaped most like the window.
 */
export function approximateSplits(panes: readonly SizedPane[], window: { width: number; height: number }): LayoutNode | undefined {
  const [first] = panes;
  if (first === undefined) return undefined;
  if (panes.length === 1) return { pane: first.id };
  const shape = Math.log(Math.max(window.width, 1) / Math.max(window.height, 1));
  const misfit = ({ columns, rows }: Tiling): number => Math.abs(Math.log(columns / (rows * CELL_HEIGHT_IN_WIDTHS)) - shape);
  const [best] = tilings(panes).sort((a, b) => misfit(a) - misfit(b));
  return best?.node ?? { split: shape >= 0 ? "vertical" : "horizontal", children: panes.map(({ id }) => ({ pane: id })) };
}
