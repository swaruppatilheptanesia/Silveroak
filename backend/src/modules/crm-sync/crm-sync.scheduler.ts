/**
 * Runs the CRM student sync every night at CRM_SYNC_TIME (IST) — no cron, no extra dependency: a timer
 * armed when the backend starts and re-armed every day. Whether it actually runs is decided AT RUN TIME by the
 * Super Admin on/off switch (app_settings `crm_sync.enabled`; never switched → CRM_SYNC_ENABLED env default,
 * on in production only), so flipping the switch needs no restart. Several instances may arm timers; the
 * sync's own lock lets just one of them run.
 */
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { AppError } from '../../shared/errors';
import { getCrmSyncSetting, markInterruptedRuns, startCrmStudentSync } from './crm-sync.service';

export const CRM_SYNC_TIMEZONE = 'Asia/Kolkata';
const IST_OFFSET_MS = 330 * 60 * 1000; // IST is a fixed UTC+05:30 (no daylight saving)

let timer: NodeJS.Timeout | null = null;
let nextRunAt: Date | null = null;

function parseTime(value: string): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  const hour = match ? Number(match[1]) : NaN;
  const minute = match ? Number(match[2]) : NaN;
  if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) return { hour, minute };
  logger.warn({ value }, 'CRM_SYNC_TIME is not HH:mm — using 02:00');
  return { hour: 2, minute: 0 };
}

/** The next occurrence of HH:mm IST after now. */
export function computeNextRun(time: string, now = Date.now()): Date {
  const { hour, minute } = parseTime(time);
  const ist = new Date(now + IST_OFFSET_MS); // UTC fields of this Date = IST wall clock
  let target = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), hour, minute) - IST_OFFSET_MS;
  if (target <= now) target += 24 * 60 * 60 * 1000;
  return new Date(target);
}

export async function getCrmSyncSchedule() {
  const setting = await getCrmSyncSetting();
  return {
    ...setting,
    time: parseTime(env.crmSyncTime),
    timezone: CRM_SYNC_TIMEZONE,
    next_run_at: setting.enabled ? nextRunAt?.toISOString() ?? null : null,
  };
}

function arm(): void {
  nextRunAt = computeNextRun(env.crmSyncTime);
  const delay = nextRunAt.getTime() - Date.now();
  timer = setTimeout(async () => {
    try {
      if ((await getCrmSyncSetting()).enabled) {
        await startCrmStudentSync('scheduled');
      } else {
        logger.info('Nightly CRM sync skipped — switched off in Super Admin → CRM Sync');
      }
    } catch (err) {
      if (err instanceof AppError && err.code === 'CRM_SYNC_ALREADY_RUNNING') {
        logger.info('Nightly CRM sync skipped — another run is in progress');
      } else {
        logger.error({ err }, 'Nightly CRM sync could not start');
      }
    }
    arm();
  }, delay);
  timer.unref();
  logger.info({ nextRunAt: nextRunAt.toISOString() }, 'Nightly CRM sync timer armed');
}

export async function startCrmSyncScheduler(): Promise<void> {
  await markInterruptedRuns().catch((err) => logger.error({ err }, 'CRM sync: could not close interrupted runs'));
  arm();
}

export function stopCrmSyncScheduler(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  nextRunAt = null;
}
