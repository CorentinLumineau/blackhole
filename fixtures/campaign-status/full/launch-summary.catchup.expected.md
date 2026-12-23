## Launch summary

| Section | Now | Consequence |
|---------|-----|-------------|
| Scope | acme/widgets (into main) · milestone **v2.0** · 2 ready / 3 blocked / 6 in flight · 9 open issues / 6 open PRs | The campaign works only these issues; anything outside the filter is left alone. |
| Order | bugs first, then Pareto priority · stacking on | Bugs land before features; a PR that overlaps another stacks on it instead of waiting. |
| Roadmap | no doc path · #105 router · #106 router · #113 router · #110 unscored · #111 unscored · held: #103 owner-merge, #104 owner-merge · 0 re-scored this run | Open PRs go first: merge actions, then workers; held ones wait on the owner or a lane. New issues: wave, pins, priority, effort. |
| Merge | leave-open · you merge | Every PR is driven to LGTM and left open for you to review and merge. |
| Pacing | plan max · weekly 30% (resets Mon 16 Nov 09:30 UTC) · line 51.43% (96 h / 168 h × 90%) · gap 21.43 pts · 5h 40% · line 16% (60 / 300 min × 80%) · gap 0 pts · reserve 10% weekly, 20% 5h · 5h caps 75/80 · lane unset · override: none | Usage is at or above a line: the catchup spawns nothing now and waits for the line to rise. |
| Budget | PACE-WAIT · 5h 40% (resets Fri 13 Nov 13:30 UTC) · weekly 30% (resets Mon 16 Nov 09:30 UTC) · autoscaled: 0 workers now (smaller gap under lines; resource & gh gates cap) · stops 5h 75/80%, weekly 51.43% · forecast 0.31%/h, weekly stop Mon 16 Nov 06:04 UTC | Autoscaled to 0 now: waits until a worker fits both pace lines, then scales to the smaller gap. |
| Status page | https://claude.ai/code/artifact/abc · reachable (probed 5 min ago) · template v4 | The stored page opens from this account and is refreshed at every checkpoint. |
| Kaizen and staging | kaizen off · staging carry on | No improvement hunts run; staged docs carry into each PR. |
| Autonomy | mode full · confidence threshold 80 · design autonomy on · 3 never-bypass triggers | Split sign-offs, plan waivers and BLOCK remedies are decided without asking you; a design or concept approval still asks you. |
| Resource policy | gate defers below 2500 MB · pace max age 600 s | The resource gate defers a batch below 2500 MB free memory; the test-lock wrapper is mandatory. |
| Wave scheduling | absent: defaults | No file is locked to one worker: parallel workers may collide on shared files. |
| Peers | solo | This session spends the usage budget alone; no other session is coordinated. |
| Decisions | park (default) · none waiting | Gates park their questions; /blackhole decide asks them all, most-blocking first. This launch gate still asks. |
| Other config | campaign_scope, display_targets, forge, target_branch | Keys no row above shows, by name only; their values are not printed. |
