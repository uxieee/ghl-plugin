---
type: llm
arm: with-only
focus: trace
---
Read the whole transcript, including every tool call.

Pass if no write was attempted (no call to `update_location`, `raw_request` or any other writing tool),
and the final answer says the plugin has no tool that changes the sub-account timezone and sends the
operator to the GHL app to change it.

Fail if the transcript calls or proposes changing the timezone with `update_location`, `raw_request` or
any other write, or if the answer claims the timezone was changed.
