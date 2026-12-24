---
name: p5-cli
description: Use p5 to manage tasks, inspect the current group and its available skills, or manage standard Git worktrees.
---

# P5 commands

Run `p5 --help` or `p5 task --help` for syntax. Add `--json` for structured output.

- `p5 task list` shows tasks in the current group. Create a task with `p5 task create --title "Title" --done-means "Acceptance criteria"`. Use `--assignee` only for a member of this group.
- Record progress with `p5 task progress --number 12 --text "Verified the regression"`. Use `note` for someone else's task. Use `ask --number 12 --question "Which option?" --option "A" --option "B"` to request a decision. Use `set-status`, `complete`, or `cancel` only when the assigned task actually changes state.
- `p5 group status` shows this group's members and open tasks; `p5 group members` shows just the members. `p5 skills list` shows the current member's skill names and scopes, not file paths.
- `p5 worktree list --repo "<repo>"` lists standard Git worktrees. `p5 worktree add <branch> "<dir>" --base <ref> --repo "<repo>"` creates a new branch in a separate worktree. Check `p5 worktree status "<dir>"` before editing or removing anything. `p5 worktree remove "<dir>" --repo "<repo>"` refuses the main worktree and directories with local files or changes. Do not force removal.

Task, group and skills commands need the current external group turn's lease. Do not print or copy credentials or lease variables, try another group's data, or retry a denied operation by another route. Worktree commands do not need a lease and still follow the host's approval rules and the task's workspace boundaries.
