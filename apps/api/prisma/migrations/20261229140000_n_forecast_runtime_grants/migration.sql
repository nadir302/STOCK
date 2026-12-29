-- Additive fix: grant runtime role access to forecast preview tables (missed in k_forecast_preview).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockflow_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."ForecastRun" TO stockflow_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."ForecastPoint" TO stockflow_runtime;
  END IF;
END $$;
