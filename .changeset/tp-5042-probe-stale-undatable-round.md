---
"@titan-design/factory": patch
---

`titan-factory planner probe owner-contact` now counts a console round with no readable answer time only while its `feedback.json` was last written inside the window (TP-5042). Before, one old broken round made every later planner window active. A round whose file time cannot be read is still reported.
