/**
 * Re-sync students' 10th / 12th / diploma marks (and boards + passing years) and the prior UG / PG / ITI results
 * from the ERP/CRM.
 *
 * Marks are copied from the CRM only at signup (auth.service `buildAcademicSeed`) and never refreshed. The CRM
 * used to send the same placeholder for most students (10th 51.34%, "DIPLOMA/LJ UNI", 7.58, 2020/2023); the LIVE
 * CRM is now fixed, so existing students need one re-sync. New signups already get the corrected values.
 *
 * Writes academic_profiles.tenth_percentage / twelfth_percentage / diploma_percentage and
 * students.board10 / passing_year10 / board12_or_diploma / passing_year12_or_diploma and the board_/passing_year_/
 * _percentage columns for ug / pg / iti — only where the CRM differs.
 * The CRM is the source of truth: a mark the CRM no longer has is cleared. Best-effort per student — a CRM
 * failure is logged and skipped.
 *
 * ⚠ Run it on the server whose .env points at the LIVE CRM (CRM_STUDENT_DETAIL_URL / CRM_API_KEY). Against the
 * staging CRM it would only re-write the placeholder — the summary warns when many students share one value set.
 *
 * Usage (from backend/):
 *   npx tsx scripts/backfill-student-marks-from-crm.ts           # dry-run: report what would change
 *   npx tsx scripts/backfill-student-marks-from-crm.ts --apply   # write the changes
 *
 * ℹ The nightly CRM sync (modules/crm-sync, Super Admin → CRM Sync) now refreshes these fields automatically; this
 * script stays as a manual, dry-run-capable tool.
 */

import 'dotenv/config';
import { prisma } from '../src/config/database';
import { env } from '../src/config/env';
import {
  crmAcademicMarks,
  crmHigherQualifications,
  fetchStudentFromCrm,
  type CrmAcademicMarks,
  type CrmHigherQualifications,
} from '../src/modules/auth/auth.service';

const APPLY = process.argv.includes('--apply');

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : String(v));

const PROFILE_FIELDS = ['tenth_percentage', 'twelfth_percentage', 'diploma_percentage'] as const;
const STUDENT_FIELDS = ['board10', 'passing_year10', 'board12_or_diploma', 'passing_year12_or_diploma'] as const;
const HIGHER_FIELDS = [
  'board_ug', 'passing_year_ug', 'ug_percentage',
  'board_pg', 'passing_year_pg', 'pg_percentage',
  'board_iti', 'passing_year_iti', 'iti_percentage',
] as const;
const HIGHER_DECIMALS = new Set<string>(['ug_percentage', 'pg_percentage', 'iti_percentage']);

async function main() {
  console.log(`Re-sync 10th/12th/diploma marks from CRM — ${APPLY ? 'APPLY (writing)' : 'DRY-RUN (no writes)'}`);
  console.log(`CRM: ${env.crmStudentDetailUrl}`);

  const students = await prisma.student.findMany({
    where: { enrollment_number: { not: '' } },
    select: {
      id: true,
      enrollment_number: true,
      full_name: true,
      board10: true,
      passing_year10: true,
      board12_or_diploma: true,
      passing_year12_or_diploma: true,
      ...Object.fromEntries(HIGHER_FIELDS.map((f) => [f, true])),
      academic_profile: { select: { id: true, tenth_percentage: true, twelfth_percentage: true, diploma_percentage: true } },
    },
    orderBy: { enrollment_number: 'asc' },
  });
  console.log(`Students: ${students.length}\n`);

  let updated = 0;
  let unchanged = 0;
  let failed = 0;
  const valueSets = new Map<string, number>();

  for (const s of students) {
    let marks: CrmAcademicMarks;
    let higher: CrmHigherQualifications;
    try {
      const crm = await fetchStudentFromCrm(s.enrollment_number);
      marks = crmAcademicMarks(crm);
      higher = crmHigherQualifications(crm);
    } catch (err) {
      failed += 1;
      console.log(`  ! ${s.enrollment_number} (${s.full_name}) — CRM lookup failed: ${(err as Error).message}`);
      continue;
    }

    const setKey = [marks.tenth_percentage, marks.twelfth_percentage, marks.diploma_percentage, marks.board12_or_diploma].join('|');
    if (marks.tenth_percentage !== null || marks.twelfth_percentage !== null || marks.diploma_percentage !== null) {
      valueSets.set(setKey, (valueSets.get(setKey) ?? 0) + 1);
    }

    const profile = s.academic_profile;
    const profileChanges = PROFILE_FIELDS.filter((f) => num(profile?.[f]) !== marks[f]);
    const studentChanges = STUDENT_FIELDS.filter((f) => (s[f] ?? null) !== marks[f]);
    const current = s as unknown as Record<string, unknown>;
    const higherChanges = HIGHER_FIELDS.filter((f) =>
      HIGHER_DECIMALS.has(f) ? num(current[f]) !== higher[f] : (current[f] ?? null) !== higher[f],
    );
    if (!profileChanges.length && !studentChanges.length && !higherChanges.length) {
      unchanged += 1;
      continue;
    }

    const diff = [
      ...profileChanges.map((f) => `${f.replace('_percentage', '')} ${show(num(profile?.[f]))} -> ${show(marks[f])}`),
      ...studentChanges.map((f) => `${f} ${show(s[f])} -> ${show(marks[f])}`),
      ...higherChanges.map((f) => `${f} ${show(HIGHER_DECIMALS.has(f) ? num(current[f]) : current[f])} -> ${show(higher[f])}`),
    ].join(' · ');
    console.log(`  + ${s.enrollment_number} (${s.full_name}) — ${diff}`);
    updated += 1;

    if (APPLY) {
      const profileData = {
        tenth_percentage: marks.tenth_percentage,
        twelfth_percentage: marks.twelfth_percentage,
        diploma_percentage: marks.diploma_percentage,
      };
      await prisma.$transaction([
        prisma.student.update({
          where: { id: s.id },
          data: {
            board10: marks.board10,
            passing_year10: marks.passing_year10,
            board12_or_diploma: marks.board12_or_diploma,
            passing_year12_or_diploma: marks.passing_year12_or_diploma,
            ...higher,
          },
        }),
        profile
          ? prisma.academicProfile.update({ where: { id: profile.id }, data: profileData })
          : prisma.academicProfile.create({ data: { student_id: s.id, ...profileData } }),
      ]);
    }
  }

  console.log(`\nSummary: ${updated} to update, ${unchanged} already in sync, ${failed} CRM failures.`);

  // Placeholder guard: real marks differ per student. If one identical value set covers a large share of the
  // students who have marks, this CRM is still serving placeholder data (e.g. the staging CRM).
  const withMarks = [...valueSets.values()].reduce((a, b) => a + b, 0);
  const [topSet, topCount] = [...valueSets].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  if (withMarks >= 5 && topCount / withMarks >= 0.3) {
    console.log(
      `\n⚠ WARNING: ${topCount} of ${withMarks} students with marks share the SAME values (${topSet.replaceAll('|', ' / ')}).` +
        `\n  This CRM still looks like placeholder data — check CRM_STUDENT_DETAIL_URL points at the LIVE CRM before --apply.`,
    );
  }
  if (!APPLY) console.log('Dry-run only. Re-run with --apply to write.');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
