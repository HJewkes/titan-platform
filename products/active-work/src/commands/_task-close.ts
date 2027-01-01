import type { Task } from '../schemas/task.js';
import { nowIso } from '../utils/today.js';
import { filedOrigins } from './_task-provenance.js';

/** The closer's reason, marked as filed; closing without one keeps whatever the task carried. */
function doneReason(task: Task, reason: Task['done_reason']): Partial<Task> {
  if (reason === undefined) return {};
  return { done_reason: reason, field_origin: filedOrigins(task.field_origin, ['done_reason']) };
}

/** Closing a done task again keeps its done_at, which dates archiving and throughput. */
export function closeTask(task: Task, reason?: Task['done_reason']): Task {
  const doneAt = task.status === 'done' && task.done_at ? task.done_at : nowIso();
  return { ...task, status: 'done', done_at: doneAt, ...doneReason(task, reason) };
}
