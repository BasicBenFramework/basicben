/**
 * Run a job without the request waiting for it, and never let it throw.
 *
 * The catch is the point: an unhandled rejection here would take the process
 * down on Node's default settings, over an email or a sync. On a serverless
 * host the function may be frozen before the job finishes; every caller is
 * work that is retried or resumed later (a queue, a dirty flag), or a
 * notification that is best-effort by design.
 *
 * @param label - names the job in the log line: `[label] failed: …`
 */
export function inBackground(label: string, job: () => Promise<unknown>): void {
  Promise.resolve()
    .then(job)
    .catch((err) => console.error(`[${label}] failed:`, (err as Error)?.message ?? err))
}
