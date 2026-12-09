/**
 * Nightly CRM → student sync. Refreshes every student's CRM-owned data (profile, course/branch, scores, marks,
 * UG/PG/ITI…) from the CRM so nobody has to run backfill scripts on the server.
 *
 * Field ownership: only the columns returned by `crmStudentFields` / `crmAcademicFields` (auth.service) are
 * written, plus User.name / User.phone. Email, photo, alternate phone, LinkedIn and every portal-owned column
 * are never touched. Blank rule: a CRM value that is null/empty KEEPS the stored value — a CRM glitch never
 * wipes data. Exception: the 12th/diploma pair is written together whenever the CRM has a score, so a student
 * re-classified 12th ↔ diploma doesn't keep a stale value in the other column.
 *
 * Runs are recorded in `crm_sync_runs` (shown on the Super Admin → CRM Sync tab). One run at a time, even with
 * several backend instances (advisory lock + "running" row check).
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { AppError, ConflictError } from '../../shared/errors';
import { crmAcademicFields, crmStudentFields, fetchStudentFromCrm } from '../auth/auth.service';
import { recalcProfileCompletion } from '../students/student.service';

const LOCK_KEY = 72_540_011; // pg advisory lock id for "CRM sync start"
const STALE_RUN_MS = 6 * 60 * 60 * 1000;
const CONCURRENCY = 3;
const PROGRESS_EVERY = 25;
const MAX_FAILURES_KEPT = 200;

export type CrmSyncTrigger = 'scheduled' | 'manual';
type Actor = { id: string; name?: string | null; tenantId?: string };
type Failure = { enrollment_number: string; name: string; error: string };

/** Comparable form of a stored or CRM value: Decimal/number → rounded to 2 dp, Date → epoch ms, '' → null. */
function comparable(value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Math.round(value * 100) / 100;
  if (typeof value === 'object' && value !== null && 'toNumber' in value) {
    return Math.round(Number(value) * 100) / 100;
  }
  if (typeof value === 'string') return value.trim() === '' ? null : value.trim();
  return String(value);
}

function isBlank(value: unknown): boolean {
  return comparable(value) === null;
}

/** The fields whose CRM value is real and differs from what's stored (the blank rule). */
function diff(current: Record<string, unknown>, incoming: Record<string, unknown>): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(incoming)) {
    if (isBlank(value)) continue;
    if (comparable(current[key]) !== comparable(value)) changes[key] = value;
  }
  return changes;
}

const STUDENT_SELECT = {
  id: true,
  user_id: true,
  enrollment_number: true,
  full_name: true,
  roll_number: true,
  mobile: true,
  date_of_birth: true,
  gender: true,
  category: true,
  aadhaar_number: true,
  department: true,
  batch: true,
  course: true,
  branch: true,
  institute: true,
  temporary_enrolment_no: true,
  parent_name: true,
  parent_contact_no: true,
  blood_group: true,
  program_name: true,
  admission_year: true,
  current_semester: true,
  current_semester_spi: true,
  current_semester_cpi: true,
  current_semester_cgpa: true,
  exam_form_status: true,
  overall_attendance_percentage: true,
  board10: true,
  passing_year10: true,
  board12_or_diploma: true,
  passing_year12_or_diploma: true,
  board_ug: true,
  passing_year_ug: true,
  ug_percentage: true,
  board_pg: true,
  passing_year_pg: true,
  pg_percentage: true,
  board_iti: true,
  passing_year_iti: true,
  iti_percentage: true,
  pass_out_date: true,
  residential_address: true,
  permanent_address: true,
  user: { select: { name: true, phone: true } },
  academic_profile: {
    select: {
      id: true,
      cgpa: true,
      tenth_percentage: true,
      twelfth_percentage: true,
      diploma_percentage: true,
      backlog_count: true,
      active_backlogs: true,
      semester: true,
      year_of_study: true,
      course_duration: true,
    },
  },
} satisfies Prisma.StudentSelect;

type SyncStudent = Prisma.StudentGetPayload<{ select: typeof STUDENT_SELECT }>;
type StudentOutcome = 'updated' | 'unchanged' | 'not_found';

const RETRY_DELAYS_MS = [1000, 3000];

/** CRM lookup with retries — the CRM intermittently answers HTTP 500 for a request that succeeds moments later. */
async function fetchWithRetry(enrollmentNo: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchStudentFromCrm(enrollmentNo);
    } catch (err) {
      const transient = err instanceof AppError && err.code === 'CRM_LOOKUP_FAILED';
      if (!transient || attempt >= RETRY_DELAYS_MS.length) throw err;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
    }
  }
}

/** Fetch one student's CRM detail and write whatever changed. Throws on CRM/DB errors (counted as failed). */
async function syncOneStudent(student: SyncStudent): Promise<StudentOutcome> {
  let crm;
  try {
    crm = await fetchWithRetry(student.enrollment_number);
  } catch (err) {
    if (err instanceof AppError && err.code === 'CRM_STUDENT_NOT_FOUND') return 'not_found';
    throw err;
  }

  const { user, academic_profile: profile, ...stored } = student;
  const crmFields = crmStudentFields(crm, student.enrollment_number);
  const studentChanges = diff(stored, crmFields);

  const academic = crmAcademicFields(crm);
  const academicChanges = diff(profile ?? {}, academic);
  // 12th/diploma are one CRM score: when the CRM has it, write the pair so the other column is cleared.
  if (academic.twelfth_percentage !== null || academic.diploma_percentage !== null) {
    for (const key of ['twelfth_percentage', 'diploma_percentage'] as const) {
      if (comparable(profile?.[key]) !== comparable(academic[key])) academicChanges[key] = academic[key];
    }
  }

  const userChanges = diff(user, { name: crmFields.full_name, phone: crmFields.mobile });

  const hasStudent = Object.keys(studentChanges).length > 0;
  const hasAcademic = Object.keys(academicChanges).length > 0;
  const hasUser = Object.keys(userChanges).length > 0;
  if (!hasStudent && !hasAcademic && !hasUser) return 'unchanged';

  const writes: Prisma.PrismaPromise<unknown>[] = [];
  if (hasStudent) {
    writes.push(prisma.student.update({ where: { id: student.id }, data: studentChanges as Prisma.StudentUpdateInput }));
  }
  if (hasAcademic) {
    writes.push(
      profile
        ? prisma.academicProfile.update({ where: { id: profile.id }, data: academicChanges as Prisma.AcademicProfileUpdateInput })
        : prisma.academicProfile.create({
            data: { student_id: student.id, ...(academicChanges as Omit<Prisma.AcademicProfileUncheckedCreateInput, 'student_id'>) },
          }),
    );
  }
  if (hasUser) {
    writes.push(prisma.user.update({ where: { id: student.user_id }, data: userChanges as Prisma.UserUpdateInput }));
  }
  await prisma.$transaction(writes);

  if (hasAcademic) {
    await recalcProfileCompletion(student.id).catch((err) =>
      logger.warn({ err, studentId: student.id }, 'CRM sync: profile completion recalc failed'),
    );
  }
  return 'updated';
}

/** Create the "running" row — refuses (409) when another run is in progress, across backend instances. */
async function claimRun(trigger: CrmSyncTrigger, actor?: Actor) {
  return prisma.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(${LOCK_KEY}::bigint) AS locked`;
    if (!lock?.locked) throw new ConflictError('A CRM sync is already starting', 'CRM_SYNC_ALREADY_RUNNING');
    const active = await tx.crmSyncRun.findFirst({
      where: { status: 'running', started_at: { gte: new Date(Date.now() - STALE_RUN_MS) } },
      select: { id: true },
    });
    if (active) throw new ConflictError('A CRM sync is already running', 'CRM_SYNC_ALREADY_RUNNING');
    return tx.crmSyncRun.create({
      data: {
        trigger,
        status: 'running',
        triggered_by: actor?.id ?? null,
        triggered_by_name: actor?.name ?? null,
      },
    });
  });
}

async function executeRun(runId: string): Promise<void> {
  const counts = { processed: 0, updated: 0, unchanged: 0, not_found: 0, failed: 0 };
  const failures: Failure[] = [];
  const startedAt = Date.now();

  try {
    const students = await prisma.student.findMany({
      where: { enrollment_number: { not: '' } },
      select: STUDENT_SELECT,
      orderBy: { enrollment_number: 'asc' },
    });
    await prisma.crmSyncRun.update({ where: { id: runId }, data: { total: students.length } });

    let next = 0;
    const saveProgress = () =>
      prisma.crmSyncRun
        .update({ where: { id: runId }, data: { ...counts, failures: failures as unknown as Prisma.InputJsonValue } })
        .catch((err) => logger.warn({ err }, 'CRM sync: progress update failed'));

    const worker = async () => {
      while (next < students.length) {
        const student = students[next++];
        try {
          counts[await syncOneStudent(student)] += 1;
        } catch (err) {
          counts.failed += 1;
          if (failures.length < MAX_FAILURES_KEPT) {
            failures.push({
              enrollment_number: student.enrollment_number,
              name: student.full_name,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
        counts.processed += 1;
        if (counts.processed % PROGRESS_EVERY === 0) await saveProgress();
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));

    await prisma.crmSyncRun.update({
      where: { id: runId },
      data: { ...counts, failures: failures as unknown as Prisma.InputJsonValue, status: 'completed', finished_at: new Date() },
    });
    logger.info({ runId, ...counts, ms: Date.now() - startedAt }, 'CRM sync completed');
  } catch (err) {
    logger.error({ err, runId }, 'CRM sync failed');
    await prisma.crmSyncRun
      .update({
        where: { id: runId },
        data: {
          ...counts,
          failures: failures as unknown as Prisma.InputJsonValue,
          status: 'failed',
          finished_at: new Date(),
          error: err instanceof Error ? err.message : String(err),
        },
      })
      .catch((e) => logger.error({ err: e, runId }, 'CRM sync: could not record failure'));
  }
}

/**
 * Start a sync in the background and return its run row immediately. Throws 409 CRM_SYNC_ALREADY_RUNNING when
 * one is in progress. A manual start by an admin is also written to the audit log.
 */
export async function startCrmStudentSync(trigger: CrmSyncTrigger, actor?: Actor) {
  const run = await claimRun(trigger, actor);
  logger.info({ runId: run.id, trigger }, 'CRM sync started');

  if (actor?.tenantId) {
    await prisma.auditLog
      .create({
        data: {
          tenant_id: actor.tenantId,
          user_id: actor.id,
          user_name: actor.name ?? undefined,
          action: 'crm_sync_run',
          module: 'students',
          target_type: 'crm_sync_run',
          target_id: run.id,
          details: 'Started a CRM student sync manually',
        },
      })
      .catch((err) => logger.warn({ err }, 'CRM sync: audit log failed'));
  }

  void executeRun(run.id);
  return run;
}

/** Latest run (or null). */
export async function getLatestCrmSyncRun() {
  return prisma.crmSyncRun.findFirst({ orderBy: { started_at: 'desc' } });
}

/** On boot: a run still "running" was cut off by a restart/crash — close it so the next one can start. */
export async function markInterruptedRuns(): Promise<void> {
  const { count } = await prisma.crmSyncRun.updateMany({
    where: { status: 'running' },
    data: { status: 'failed', finished_at: new Date(), error: 'Interrupted by a server restart' },
  });
  if (count) logger.warn({ count }, 'CRM sync: marked interrupted runs as failed');
}

// ── Nightly on/off switch (Super Admin → CRM Sync) ──────────────────────────────

const ENABLED_KEY = 'crm_sync.enabled';

/** Only the configured emails (CRM_SYNC_TOGGLE_EMAILS) may switch the nightly run on/off. */
export function canToggleCrmSync(email: string | null | undefined): boolean {
  return Boolean(email) && env.crmSyncToggleEmails.includes(email!.trim().toLowerCase());
}

export type CrmSyncSetting = {
  enabled: boolean;
  /** 'setting' = switched in the portal; 'default' = never switched, CRM_SYNC_ENABLED env default applies. */
  source: 'setting' | 'default';
  updated_by_name: string | null;
  updated_at: string | null;
};

/** Whether the nightly run is on: the portal switch when it has been set, else the env default. */
export async function getCrmSyncSetting(): Promise<CrmSyncSetting> {
  const row = await prisma.appSetting.findUnique({ where: { key: ENABLED_KEY } });
  if (!row || typeof row.value !== 'boolean') {
    return { enabled: env.crmSyncEnabled, source: 'default', updated_by_name: null, updated_at: null };
  }
  return {
    enabled: row.value,
    source: 'setting',
    updated_by_name: row.updated_by_name,
    updated_at: row.updated_at.toISOString(),
  };
}

/** Turn the nightly run on/off from the portal. Takes effect at the next scheduled time — no restart. */
export async function setCrmSyncEnabled(enabled: boolean, actor: Actor): Promise<CrmSyncSetting> {
  await prisma.appSetting.upsert({
    where: { key: ENABLED_KEY },
    create: { key: ENABLED_KEY, value: enabled, updated_by: actor.id, updated_by_name: actor.name ?? null },
    update: { value: enabled, updated_by: actor.id, updated_by_name: actor.name ?? null },
  });
  logger.info({ enabled, by: actor.name }, 'Nightly CRM sync switched');
  if (actor.tenantId) {
    await prisma.auditLog
      .create({
        data: {
          tenant_id: actor.tenantId,
          user_id: actor.id,
          user_name: actor.name ?? undefined,
          action: enabled ? 'crm_sync_enabled' : 'crm_sync_disabled',
          module: 'students',
          target_type: 'app_setting',
          target_id: ENABLED_KEY,
          details: `Nightly CRM sync turned ${enabled ? 'on' : 'off'}`,
        },
      })
      .catch((err) => logger.warn({ err }, 'CRM sync: audit log failed'));
  }
  return getCrmSyncSetting();
}
