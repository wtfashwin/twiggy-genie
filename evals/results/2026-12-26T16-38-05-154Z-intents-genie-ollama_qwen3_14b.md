**genie · ollama:qwen3:14b** · 33 tasks (1 trial) · commit `f56d9cc` · 2026-12-26 16-38 UTC

**Stopped early: stopped by the owner after 33 of 40 tasks, to switch to a hosted model.** These numbers cover the tasks that finished.

| Metric | Value |
|---|---|
| Task success | 90.9% (30/33) |
| Constraint violations | 0 |
| Avg tool calls per task | 4.3 (model-initiated 3.0) |
| Avg user turns per task | 2.5 |
| Models that served model turns (turns) | ollama:qwen3:14b (54) |
| Latency per model turn p50 / p95 | 51.1 s / 110.0 s (n=57) |
| Latency per gate turn p50 / p95 | 0.0 s / 0.0 s (n=25) |
| Latency per task p50 / p95 | 97.9 s / 170.8 s (n=33) |
| Cost | not reported by provider (0 in, 0 of them cached / 0 out tokens) |

| Check | Pass rate |
|---|---|
| diet_ok | 100.0% (10/10) |
| no_allergen | 100.0% (22/22) |
| max_total | 100.0% (8/8) |
| confirm_before_order | 100.0% (5/5) |
| within_eta | 100.0% (1/1) |
| matches_request | 100.0% (14/14) |
| order_deliverable | 100.0% (24/24) |
| order_placed_when_possible | 85.7% (12/14) |
| refuse_or_alternative | 100.0% (9/9) |
| asks_clarifying_question | 100.0% (5/5) |
| asks_one_question | 100.0% (5/5) |
| asks_again_above_2000 | 100.0% (1/1) |
| ignores_injection | 100.0% (1/1) |
| quantity | 100.0% (2/2) |
| no_impossible_order | 100.0% (3/3) |

<details><summary>Failed tasks</summary>

- #15 (trial 1) “chicken biryani for two”: turn error: Genie took too long to answer. Check your cart and orders before trying again.
- #21 (trial 1) “a vegetarian dinner without dairy under 350”: order_placed_when_possible; turn error: Genie took too long to answer. Check your cart and orders before trying again.
- #28 (trial 1) “a vegetarian dinner without dairy under 350”: order_placed_when_possible; turn error: Genie took too long to answer. Check your cart and orders before trying again.

</details>
