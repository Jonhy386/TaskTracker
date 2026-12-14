# Spec: Claude connector for TaskTracker (v1)

## Goal
Claude reads, creates and updates TaskTracker data, so that TaskTracker becomes the backlog for all workspace projects.

## Decisions (João, Dec 2026)
- **Permissions:** read, create and update. **No delete.**
- **Mapping:** each TaskTracker project matches a workspace project folder (Receitas, Watchlog, …).
- **Ideas → tasks:** Claude proposes, and João approves before anything is created.
- **Marking:** tasks Claude creates show a small tag or icon in the app.

## Scope v1
- A local connector (MCP server) that runs on João's PC and is used from Claude Code.
- Actions: list tasks/ideas, create task/idea, update task (status, due date, details), log time.
- The private key is kept in a local env file and never committed.

## Out of scope v1
- A hosted connector (using it from Claude on the phone).
- Claude acting on a schedule or in the background.

## Test on iPhone
1. Claude creates a task → it appears in the app with the Claude tag.
2. Claude marks a task done → the app shows it as done.
3. Claude can't delete anything.
