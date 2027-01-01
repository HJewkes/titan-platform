/** The commands that merge a PR, each as a session-read command head and as it reads in raw Bash text. */
export const MERGE_COMMANDS: readonly { head: RegExp; text: RegExp }[] = [
  { head: /^gh pr merge\b/, text: /gh pr merge/ },
  // The method flag can sit on either side of the endpoint; `;`, `|` and `&` keep the match inside one command.
  { head: /^gh api PUT pulls\/merge$/, text: /gh api (?=[^\n;|&]*(?:-X ?|--method[ =])PUT\b)[^\n;|&]*pulls\/[^\s/]+\/merge\b/ },
  { head: /^(?:(?:bash|sh) )?seat-merge(?: |$)/, text: /seat-merge / },
  // A head keeps only the program's basename, so `./bin/merge` arrives as `merge`.
  { head: /^(?:(?:bash|sh) )?merge(?: |$)/, text: /bin\/merge/ },
];
