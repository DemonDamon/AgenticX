# Quick start (English)

This skill takes one requirement from a sentence to a release, then writes the result back into the project's knowledge. Eight stages, each with an artifact and a gate. `scripts/rd_flow.py` decides whether a gate passes. It uses only the Python standard library (3.8+). It never pushes, deploys, or rewrites Git history.

## Five rules

1. **Spec before code.** Behaviour is written into a plan first. To change behaviour, change the plan first.
2. **Test before implementation.** Write a failing test, watch it fail, then write the minimal code.
3. **Evidence before claims.** Run the proving command and read its output before saying "passes", "fixed", or "shipped".
4. **The user picks the models.** Ask which model writes the master plan, which writes sub plans, and which implements. Record them. Never choose or invent one.
5. **No scope creep.** Change only what the requirement and the plan name. Ask before touching anything else.

## Stages

| Stage | Artifact | Gate | Details |
| --- | --- | --- | --- |
| 1 Clarify | `brief.md` | brief complete: problem, success criteria, non-goals | [01-clarify.md](01-clarify.md) |
| 2 Research | research ledger, gap analysis, proposal | ledger S0–S8 done and a verdict, or skipped with a reason | [02-research.md](02-research.md) |
| 3 Plan | `*.plan.md` | plans pass lint and leave `pending/`; models recorded | [03-plan.md](03-plan.md) |
| 4 Implement | code and tests | tests for the current item pass | [04-implement.md](04-implement.md) |
| 5 Commit | commits with requirements and trailers | message passes `check-commit` | [05-commit.md](05-commit.md) |
| 6 Review | review report | no must-fix findings | [06-review.md](06-review.md) |
| 7 Ship | ship record | the full test command really ran and exited 0 | [07-ship.md](07-ship.md) |
| 8 Learn | module summaries | what was updated is recorded | [08-knowledge.md](08-knowledge.md) |

Stages 4–6 loop once per work item. The detail files are written in Chinese.

## Size first

| Size | When | Path |
| --- | --- | --- |
| S | cause is clear, one or two files, no interface change | one-paragraph requirement, failing test, fix, formatted commit, verify. No research, no plan |
| M | one feature inside one stack | all stages, a single plan |
| L | two or more stacks, or several delivery waves, or external designs to compare | all stages, a master plan plus sub plans |

## Commands

```bash
python3 scripts/rd_flow.py init                          # once per repository
python3 scripts/rd_flow.py status                        # where am I, what is next
python3 scripts/rd_flow.py start --topic <name> --size S|M|L
python3 scripts/rd_flow.py advance --topic <name>        # check the gate, move on

# planning: models come from the user
python3 scripts/rd_flow.py models --topic <name> --master-plan "<model>" --sub-plan "<model>" --impl "<model>"
python3 scripts/rd_flow.py new-plan --kind master|sub|single --name <name> --plan-model "<model>" --topic <name>
python3 scripts/rd_flow.py check-plan <plan>
python3 scripts/rd_flow.py activate-plan <plan>          # right before implementation
python3 scripts/rd_flow.py link-plan <plan> --topic <name>

# commits: flexible cadence, fixed format
python3 scripts/rd_flow.py commit-msg --type feat --scope <module> --desc "<title>" \
  --why "<what and why>" --fr "<requirement>" --ac "<how to verify>" \
  --plan <plan-id> --impl-model "<model>"
git commit --cleanup=whitespace -F .rdflow/local/COMMIT_MSG
python3 scripts/rd_flow.py check-commit [--rev REV | --range A..B | --plan <plan-id>]
python3 scripts/rd_flow.py trace --plan <plan-id>

# interrupted work
python3 scripts/rd_flow.py freeze --task "<item>" --state red|green|unknown --reason "<why>" --next "<first thing to do>"
python3 scripts/rd_flow.py resume
python3 scripts/rd_flow.py resume --done

# leaving implementation: the script runs the command and requires exit code 0
python3 scripts/rd_flow.py advance --topic <name> --run "<full test command>"
python3 scripts/rd_flow.py advance --topic <name> --outcome merged|pr|released|deployed|kept|discarded --note "<evidence>"

python3 scripts/rd_flow.py self-test                     # before publishing this skill
```

On Windows use `py -3` instead of `python3`.

## Commit format

```text
<type>(<scope>): <english description>

## What & Why
<one to three sentences>

## Requirements
- FR-1: <functional requirement>
- NFR-1: <non-functional requirement, optional>
- AC-1: <acceptance criterion>

Plan-Id: <plan file name without .plan.md>
Plan-File: <plans dir>/<plan file name>
Plan-Model: <model that wrote the plan>
Impl-Model: <model that implemented this change>
Made-with: <signer>
```

Only these five trailers are allowed, in this order. `Impl-Model` is always required. `Plan-Model` is required when `Plan-Id` is present. AI tools are never listed as authors or co-authors.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Step complete. `commit-msg` only writes a draft; nothing is committed |
| 1 | Environment problem: not a Git repository, or `self-test` failed |
| 2 | Bad arguments or a gate refused. The output lists what is missing |
| 3 | A suspected secret in the commit message. Nothing was written |

## Outward actions

Pushing, opening a merge request, tagging, publishing, deploying, and data migrations each need the user's explicit consent. When one of them did not succeed, say "not yet" and show the original error.
