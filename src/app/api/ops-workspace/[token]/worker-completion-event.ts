export function workerCompletionEventType(role: string, taskKey: string) {
  return ({ cleaner: 'cleaner.task_completed', linen_worker: 'linen.task_completed', consumables: 'consumables.task_completed', inspector: taskKey.endsWith(':checkout:inspector') ? 'checkout.inspection_completed' : 'inspection.completed', maintenance_technician: 'maintenance.task_completed' }[role] ?? 'worker.task_completed');
}
