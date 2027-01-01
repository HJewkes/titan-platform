/** The fill writes the verdict as "<call>: <reason>"; the chip carries the call, so the heading keeps the reason. */
export const withoutCallPrefix = (verdict: string, call: string): string => {
  const prefix = `${call}: `;
  return verdict.toLowerCase().startsWith(prefix.toLowerCase()) ? verdict.slice(prefix.length) : verdict;
};
