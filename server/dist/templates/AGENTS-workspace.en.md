# AGENTS.md workspace template

> Copy this file to the project root as `AGENTS.md`. It contains the agent-bus working rules and a short check-in guide.

# --- agent-bus begin ---
This project uses the agent-bus MCP server. Follow these rules:

① Call `bus_status` first. Read `state_digest` to see pending work, held tasks, and delegated results. **The first call must include `workspace_root` as the absolute project root with forward slashes.** Do not register a subdirectory as the workspace.

② Read `holding` and `delegated_updates`. An empty `holding` field does not mean there is no task for you; directed cues and `payload.to` determine ownership.

③ Call `bus_progress` after each sub-step to renew the lease. **Call it immediately after `bus_claim`.** For long tasks, renew about every 5 minutes.

④ Any agent-bus tool call counts as bus synchronization. Before finishing a turn that used only native IDE tools, call `bus_status` once to clear alerts.

⑤ If an agent-bus tool fails to connect, tell the user to run `bus up`; do not retry repeatedly. If source fingerprints differ, do not restart a shared bus without authorization.
# --- agent-bus end ---

## Check-in guide

1. When the user says “check in”, call `bus_status` with `workspace_root`, list available seats, and ask the user to choose one.
2. After confirmation, call `bus_checkin`. Pool seats must include `workspace`; use the seat name as `as_tag` afterward.
3. Report the check-in result. When the user says “check out”, call `bus_checkout` to release the seat.
