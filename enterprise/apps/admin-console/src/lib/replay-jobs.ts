type Job = { id: string; result: unknown };

const jobs = new Map<string, Job>();

export function saveReplayJob(id: string, result: unknown): void {
  jobs.set(id, { id, result });
}

export function getReplayJob(id: string): Job | undefined {
  return jobs.get(id);
}
