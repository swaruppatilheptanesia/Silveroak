import { useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, CalendarClock, ChevronDown, Loader2, RefreshCw } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ConfirmActionDialog } from '@/components/shared/ConfirmActionDialog';
import { useCrmSyncStatus, useRunCrmSync, useUpdateCrmSyncSettings } from '@/hooks/use-admin-api';
import { formatApiErrorMessage } from '@/lib/apiError';
import { formatDateTime } from '@/lib/formatters';
import type { ApiCrmSyncRun } from '@/types/admin';

function formatClock(hour: number, minute: number): string {
  const suffix = hour < 12 ? 'AM' : 'PM';
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${h}:${String(minute).padStart(2, '0')} ${suffix}`;
}

function formatDuration(run: ApiCrmSyncRun): string | null {
  if (!run.finished_at) return null;
  const seconds = Math.max(0, Math.round((new Date(run.finished_at).getTime() - new Date(run.started_at).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function StatusBadge({ status }: { status: ApiCrmSyncRun['status'] }) {
  if (status === 'running') {
    return (
      <Badge variant="outline" className="gap-1 border-amber-500 text-amber-600 dark:text-amber-400">
        <Loader2 className="h-3 w-3 animate-spin" /> Running
      </Badge>
    );
  }
  if (status === 'completed') return <Badge className="bg-green-600 hover:bg-green-600">Completed</Badge>;
  return <Badge variant="destructive">Failed</Badge>;
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`text-2xl font-semibold ${tone ?? ''}`}>{value}</p>
    </div>
  );
}

export default function CrmSyncTab() {
  const { data, isLoading, error } = useCrmSyncStatus();
  const runSync = useRunCrmSync();
  const updateSettings = useUpdateCrmSyncSettings();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmOffOpen, setConfirmOffOpen] = useState(false);

  const run = data?.last_run ?? null;
  const schedule = data?.schedule;
  const isRunning = run?.status === 'running';

  const handleRun = async () => {
    try {
      await runSync.mutateAsync();
      toast.success('CRM sync started. Progress shows below.');
      setConfirmOpen(false);
    } catch (err) {
      toast.error(formatApiErrorMessage(err, 'Unable to start the CRM sync.'));
    }
  };

  const saveEnabled = async (enabled: boolean) => {
    try {
      await updateSettings.mutateAsync(enabled);
      toast.success(enabled ? 'Nightly CRM sync turned on.' : 'Nightly CRM sync turned off.');
      setConfirmOffOpen(false);
    } catch (err) {
      toast.error(formatApiErrorMessage(err, 'Unable to change the nightly sync setting.'));
    }
  };

  // Turning ON is safe and immediate; turning OFF stops the nightly refresh, so it asks first.
  const handleToggle = (checked: boolean) => {
    if (checked) void saveEnabled(true);
    else setConfirmOffOpen(true);
  };

  if (isLoading) {
    return <Skeleton className="h-64 w-full" />;
  }

  if (error) {
    return (
      <Alert variant="destructive">
        <AlertTriangle className="h-4 w-4" />
        <AlertDescription>{formatApiErrorMessage(error, 'Unable to load the CRM sync status.')}</AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-col gap-4 space-y-0 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1.5">
            <CardTitle>CRM Student Sync</CardTitle>
            <CardDescription>
              Refreshes every student's CRM data: profile, course and branch, semester, SPI/CPI/CGPA, 10th/12th/diploma
              and UG/PG/ITI results. Values the CRM doesn't have are kept as they are. Email, photo, alternate phone and
              LinkedIn are never changed.
            </CardDescription>
          </div>
          <Button onClick={() => setConfirmOpen(true)} disabled={isRunning || runSync.isPending} className="shrink-0">
            {isRunning || runSync.isPending ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-2 h-4 w-4" />
            )}
            {isRunning ? 'Sync running…' : 'Run now'}
          </Button>
        </CardHeader>
        <CardContent>
          <div className="flex items-start justify-between gap-4 rounded-lg border bg-muted/30 p-3 text-sm">
            <div className="flex items-start gap-3">
              <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div className="space-y-1">
                <p className="font-medium">
                  Nightly sync{' '}
                  {schedule ? `at ${formatClock(schedule.time.hour, schedule.time.minute)} IST` : ''}
                </p>
                {schedule?.enabled ? (
                  <p className="text-muted-foreground">
                    On{schedule.next_run_at ? ` · Next run ${formatDateTime(schedule.next_run_at)}` : ''}
                  </p>
                ) : (
                  <p className="text-muted-foreground">Off · CRM data is only refreshed when someone presses Run now.</p>
                )}
                {schedule && !schedule.can_toggle ? (
                  <p className="text-xs text-muted-foreground">
                    Only the designated administrator can turn the nightly sync on or off.
                  </p>
                ) : null}
                {schedule?.source === 'setting' && schedule.updated_by_name ? (
                  <p className="text-xs text-muted-foreground">
                    Turned {schedule.enabled ? 'on' : 'off'} by {schedule.updated_by_name}
                    {schedule.updated_at ? ` · ${formatDateTime(schedule.updated_at)}` : ''}
                  </p>
                ) : null}
              </div>
            </div>
            {schedule?.can_toggle ? (
              <Switch
                checked={schedule.enabled}
                onCheckedChange={handleToggle}
                disabled={updateSettings.isPending}
                aria-label="Nightly CRM sync"
                className="mt-0.5 shrink-0"
              />
            ) : null}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            Last run {run ? <StatusBadge status={run.status} /> : null}
          </CardTitle>
          {run ? (
            <CardDescription>
              {run.trigger === 'scheduled' ? 'Nightly schedule' : `Started manually by ${run.triggered_by_name ?? 'an admin'}`}
              {' · '}
              {formatDateTime(run.started_at)}
              {formatDuration(run) ? ` · took ${formatDuration(run)}` : ''}
            </CardDescription>
          ) : (
            <CardDescription>No sync has run yet.</CardDescription>
          )}
        </CardHeader>
        {run ? (
          <CardContent className="space-y-4">
            {isRunning ? (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  {run.total ? `${run.processed} of ${run.total} students checked` : 'Starting…'}
                </p>
                <Progress value={run.total ? (run.processed / run.total) * 100 : 0} className="h-2 bg-muted" />
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <Stat label="Students" value={run.total} />
              <Stat label="Updated" value={run.updated} tone="text-primary" />
              <Stat label="Unchanged" value={run.unchanged} />
              <Stat label="Not in CRM" value={run.not_found} />
              <Stat label="Failed" value={run.failed} tone={run.failed ? 'text-destructive' : undefined} />
            </div>

            {run.error ? (
              <Alert variant="destructive">
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>{run.error}</AlertDescription>
              </Alert>
            ) : null}

            {run.failures.length > 0 ? (
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <Button variant="outline" size="sm" className="group">
                    <ChevronDown className="mr-2 h-4 w-4 transition-transform group-data-[state=open]:rotate-180" />
                    Show {run.failures.length} failed student{run.failures.length === 1 ? '' : 's'}
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="mt-3">
                  <div className="rounded-md border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Enrollment No</TableHead>
                          <TableHead>Name</TableHead>
                          <TableHead>Error</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {run.failures.map((failure) => (
                          <TableRow key={failure.enrollment_number}>
                            <TableCell className="font-mono text-xs">{failure.enrollment_number}</TableCell>
                            <TableCell>{failure.name}</TableCell>
                            <TableCell className="text-sm text-muted-foreground">{failure.error}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  {run.failed > run.failures.length ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Showing the first {run.failures.length} of {run.failed} failures.
                    </p>
                  ) : null}
                </CollapsibleContent>
              </Collapsible>
            ) : null}
          </CardContent>
        ) : null}
      </Card>

      <ConfirmActionDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Run the CRM sync now?"
        description="This refreshes every student's CRM data now. It runs in the background and can take several minutes."
        confirmLabel="Run now"
        isPending={runSync.isPending}
        onConfirm={handleRun}
      />

      <ConfirmActionDialog
        open={confirmOffOpen}
        onOpenChange={setConfirmOffOpen}
        title="Turn off the nightly CRM sync?"
        description="Student CRM data (marks, semester, branch, UG/PG/ITI…) will no longer refresh automatically each night. You can still use Run now, and turn it back on any time."
        confirmLabel="Turn off"
        confirmVariant="destructive"
        isPending={updateSettings.isPending}
        onConfirm={() => saveEnabled(false)}
      />
    </div>
  );
}
