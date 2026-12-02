// The board carries two kinds of rows that look alike and behave nothing alike:
// Team task board rows (team_task_create) and the Lead's own todo_write rows.
// Only the first kind can ever be claimed, owned or completed — the host does not
// even register team_task_* unless Agent Teams is enabled for the session. These
// tests pin the split so the anchor can never again tell a Lead to claim a todo row.
import assert from 'node:assert/strict';
import test from 'node:test';

import { isTodoRow, readyTasks, realTasks, todoProgress, todoRows } from '../lib/lead/board.mjs';
import { nextActionFor } from '../lib/lead/guard.mjs';

const row = (id, over = {}) => ({ id, subject: '', status: 'pending', owner: null, writeScopes: [], blockedBy: [], ...over });

test('isTodoRow only matches the todo prefix', () => {
  assert.equal(isTodoRow(row('todo:0')), true);
  assert.equal(isTodoRow(row('task-1')), false);
  assert.equal(isTodoRow(row('todox:1')), false);
  assert.equal(isTodoRow(null), false);
  assert.equal(isTodoRow({}), false);
});

test('realTasks keeps the team board and todoRows keeps the personal list', () => {
  const board = [row('task-1'), row('todo:0'), row('task-2', { status: 'completed' }), row('todo:1', { owner: 'lead' })];
  assert.deepEqual(realTasks(board).map(task => task.id), ['task-1', 'task-2']);
  assert.deepEqual(todoRows(board).map(task => task.id), ['todo:0', 'todo:1']);
  assert.deepEqual(realTasks(undefined), []);
  assert.deepEqual(todoRows(undefined), []);
});

test('readyTasks is the assignable subset, never a todo row', () => {
  const board = [
    row('todo:0'),
    row('task-1'),
    row('task-2', { owner: 'mate' }),
    row('task-3', { blockedBy: ['task-1'] }),
    row('task-4', { status: 'in_progress' }),
    row('task-5', { status: 'pending', ownerName: 'mate-2' }),
  ];
  assert.deepEqual(readyTasks(board).map(task => task.id), ['task-1']);
});

test('todoProgress counts the checklist, not the board', () => {
  assert.deepEqual(todoProgress([row('todo:0', { status: 'completed' }), row('todo:1'), row('task-1')]), { total: 2, done: 1 });
  assert.deepEqual(todoProgress([]), { total: 0, done: 0 });
});

test('nextActionFor never points at a todo row it cannot assign', () => {
  const todosOnly = [row('todo:0'), row('todo:1'), row('todo:2')];
  const advice = nextActionFor({ board: todosOnly, members: [] });
  assert.ok(!advice.includes('todo:'), 'a todo row is not assignable advice');
  assert.match(advice, /差距|交付|验收/, 'falls through to the gap check');
  // A real ready task still wins over the checklist.
  const mixed = [...todosOnly, row('task-7')];
  assert.match(nextActionFor({ board: mixed, members: [] }), /task-7/);
});
