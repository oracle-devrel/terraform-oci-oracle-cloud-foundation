-- Run as FLEETFLOWUSER after 013 and 031 in staging, then during approved rollout.
-- Reinstall the lock-free vector worker using the maintained definition.
WHENEVER SQLERROR EXIT SQL.SQLCODE ROLLBACK
@@031_trip_summary_vector_scheduler.sql

DECLARE
  l_valid NUMBER;
  l_job NUMBER;
BEGIN
  SELECT COUNT(*) INTO l_valid
    FROM user_objects
   WHERE object_type = 'PROCEDURE' AND status = 'VALID'
     AND object_name IN ('PROCESS_REPORT_VECTOR', 'FLEETFLOW_AGENT_PURGE_EXPIRED_REVIEW_CONTEXT');
  IF l_valid <> 2 THEN
    raise_application_error(-20093, 'The FleetFlow worker or evidence purge procedure is invalid.');
  END IF;

  SELECT COUNT(*) INTO l_job FROM user_scheduler_jobs
   WHERE job_name = 'FF_PURGE_REVIEW_CONTEXT';
  IF l_job = 0 THEN
    dbms_scheduler.create_job(
      job_name => 'FF_PURGE_REVIEW_CONTEXT',
      job_type => 'STORED_PROCEDURE',
      job_action => 'FLEETFLOW_AGENT_PURGE_EXPIRED_REVIEW_CONTEXT',
      repeat_interval => 'FREQ=HOURLY;INTERVAL=1',
      start_date => SYSTIMESTAMP + INTERVAL '1' HOUR,
      enabled => FALSE,
      auto_drop => FALSE
    );
  END IF;
END;
/
-- The DBA enables FF_PURGE_REVIEW_CONTEXT after retention approval and validation
-- on synthetic records. Keep the existing one-day policy and alert on job failure.
