-- Apply only after both workers (matchday and matchday-jobs) run the
-- compare-and-set completeRefreshLease ("where id = ? and status = 'running'").
-- Before that, a run that outlived its lease would overwrite the
-- lease_expired row, this trigger would abort it, and the cron would throw.
-- Only a running lease may change status; a lost race changes no row.
CREATE TRIGGER ingestion_runs_status_final
BEFORE UPDATE OF status ON ingestion_runs
WHEN OLD.status <> 'running'
BEGIN
  SELECT RAISE(ABORT, 'ingestion_runs: status is final once it leaves running');
END;
