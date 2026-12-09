import { Request, Response, NextFunction } from 'express';
import { getLatestCrmSyncRun, startCrmStudentSync } from './crm-sync.service';
import { getCrmSyncSchedule } from './crm-sync.scheduler';

/** GET /admin/crm-sync — the nightly schedule + the latest run. */
export async function getStatus(_req: Request, res: Response, next: NextFunction) {
  try {
    res.json({ schedule: getCrmSyncSchedule(), last_run: await getLatestCrmSyncRun() });
  } catch (err) {
    next(err);
  }
}

/** POST /admin/crm-sync/run — start a sync now (runs in the background). 409 when one is already running. */
export async function runNow(req: Request, res: Response, next: NextFunction) {
  try {
    const run = await startCrmStudentSync('manual', {
      id: req.user!.id,
      name: req.user!.name,
      tenantId: req.user!.tenant_id,
    });
    res.status(202).json(run);
  } catch (err) {
    next(err);
  }
}
