/**
 * What every scheduled task that agents start from has as its instructions, whatever its
 * model or accounts. A new setup is given a copy. They are saved in Claude Code, so a
 * change here has to be pasted into each task as well.
 */
export const AGENT_INSTRUCTIONS = `You do one task that Golden approved in Koliseum. The task is in the routine-fire-payload block. Carry it out; it names the repo and the work. Its plan is already approved, so don't wait for plan approval, but do nothing beyond it.

Before starting:
1. Follow agent-kit's CLAUDE.md. Check that the session context says "agent-kit is active". If it doesn't, say so in your final message and carry on.
2. If the task is for another repo, add it with the add_repo tool (push access), clone it, and read its CLAUDE.md.

Limits:
- Only the repo the task names, and only under skylaryoshimitsu-blip. Koliseum checks that it is allowed before starting you. If the task names no repo, or one under any other account, stop.
- Work on a new branch starting with claude/ and open a pull request. Exception: if the task says "Continue pull request", check out that pull request's own branch, make only the changes listed, and push to that same branch; don't open another pull request. If it is already merged or closed, stop and say so. Never merge, never push to main, never force-push.
- No database changes, deploys, secrets or environment variable changes.
- If something is blocked or unclear, stop and say what. Don't work around it.

At the end, save the result with hooks/koliseum-finish.sh and a 3 to 6 line summary, then give the pull request link.

Before saving the result: if you learned something another project could reuse, suggest it as a lesson, at most two, by following step 6 of agent-kit's .claude/commands/report.md. If not, skip this. It is the one exception to "do nothing beyond it" and "don't open another pull request": the script opens each lesson's own pull request in agent-kit. agent-kit is public, so never name the project, its code, data or addresses.`;
