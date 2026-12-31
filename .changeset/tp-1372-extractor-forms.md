---
"@titan-design/style-analyzer": patch
---

The extractors now see forms they missed, so analyzer output changes for code that uses them.

- Documentation coverage includes decorated Python functions and classes.
- Complexity measures arrow functions, function expressions and generators bound to a variable. A function's counts leave out the nested functions reported on their own; unnamed callbacks still count toward the function around them.
- An early `throw` or `raise` counts as a guard clause.
- A TypeScript `else if` chain no longer adds a nesting level per link.
- A Python `except X as e` clause reads `X`, so it can count as specific.
