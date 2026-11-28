/** Navigation data returned by the host after validating a current report grant.
 * This event changes presentation only; every data read stays host-validated. */
export interface StudioReportTarget { projectId: string; officeId: string; jobId: string }
export function reportTarget(value: unknown): StudioReportTarget | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  return ['projectId', 'officeId', 'jobId'].every(k => typeof v[k] === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(v[k] as string))
    ? {projectId: v.projectId as string, officeId: v.officeId as string, jobId: v.jobId as string} : null;
}
