-- ==============================================================================
-- Migration: 20261129104000_harden_salary_summary_view.sql
-- Description: Harden public.employee_salary_summary view with security_invoker
--              and revoke residual DML privileges (M1 advisory remediation).
-- ==============================================================================

ALTER VIEW public.employee_salary_summary SET (security_invoker = true);

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.employee_salary_summary FROM authenticated, PUBLIC, anon;
GRANT SELECT ON TABLE public.employee_salary_summary TO authenticated, service_role;
