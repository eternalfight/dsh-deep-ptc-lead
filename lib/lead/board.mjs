// Splitting the ledger board into its two very different halves.
// state.board carries BOTH the Team task board (team_task_create rows) and the
// Lead's own todo_write rows (ids prefixed `todo:`). They look alike in the fold
// but behave nothing alike: only a real task can be claimed, owned or completed
// through team_task_update, and that tool does not even exist unless Agent Teams
// is enabled for the session (dsh-tool-agent-team gates every team_task_* tool on
// agentTeams.isEnabled). Rendering a todo row as "待认领" therefore hands the Lead
// an instruction it can never carry out — observed in a live session where the
// anchor repeated "todo:1待认领" every step while the model wrote "the board
// parser isn't recognizing my text claim" in its reasoning.
//
// Pure helpers, no host imports: the anchor, the guards and the radar all read
// the same board and must agree on which rows are real tasks.

export const TODO_PREFIX = 'todo:';

export const isTodoRow = row => String(row?.id ?? '').startsWith(TODO_PREFIX);

export const statusOf = task => task?.status ?? task?.state;

/** The Team task board only — the rows a teammate can actually be assigned. */
export const realTasks = board => (Array.isArray(board) ? board.filter(row => !isTodoRow(row)) : []);

/** The Lead's personal todo_write rows. */
export const todoRows = board => (Array.isArray(board) ? board.filter(isTodoRow) : []);

/** Pending, unowned, unblocked real tasks: assignable right now. */
export const readyTasks = board => realTasks(board)
  .filter(task => statusOf(task) === 'pending' && !(task.blockedBy ?? []).length && !(task.owner ?? task.ownerName));

/** How far the Lead's own checklist got, for a one-line summary. */
export function todoProgress(board) {
  const rows = todoRows(board);
  return { total: rows.length, done: rows.filter(row => statusOf(row) === 'completed').length };
}
