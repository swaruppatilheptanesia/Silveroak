import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { getLatestCrmSyncRun, setCrmSyncEnabled, startCrmStudentSync } from './crm-sync.service';
import { getCrmSyncSchedule } from './crm-sync.scheduler';

/** GET /admin/crm-sync — the nightly schedule + the latest run. */
export async function getStatus(_req: Request, res: Response, next: NextFunction) {
  try {
    res.json({ schedule: await getCrmSyncSchedule(), last_run: await getLatestCrmSyncRun() });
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

export const updateCrmSyncSettingsSchema = z.object({ enabled: z.boolean() }).strict();

/** PUT /admin/crm-sync/settings — turn the nightly run on/off ({ enabled }). Returns the new schedule. */
export async function updateSettings(req: Request, res: Response, next: NextFunction) {
  try {
    const { enabled } = req.validated!.body as z.infer<typeof updateCrmSyncSettingsSchema>;
    await setCrmSyncEnabled(enabled, { id: req.user!.id, name: req.user!.name, tenantId: req.user!.tenant_id });
    res.json(await getCrmSyncSchedule());
  } catch (err) {
    next(err);
  }
}
