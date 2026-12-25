-- Additive indexes for the console. Safe to re-run. Foreign-key columns used in joins and filters,
-- plus trigram indexes so name/phone search does not scan the whole leads table.
-- CONCURRENTLY statements are run by src/lib/db.ts after the migration transaction commits.

ALTER TABLE campaign_messages ADD COLUMN IF NOT EXISTS claimed_at timestamptz;

CREATE INDEX IF NOT EXISTS users_email_lower_idx ON users (lower(email));
CREATE INDEX IF NOT EXISTS leads_created_by_idx ON leads (created_by);
CREATE INDEX IF NOT EXISTS leads_property_idx ON leads (property_id);
CREATE INDEX IF NOT EXISTS leads_project_idx ON leads (project_id);
CREATE INDEX IF NOT EXISTS leads_unassigned_open_idx ON leads (created_at) WHERE assigned_to IS NULL AND status NOT IN ('Closed won', 'Closed lost');
CREATE INDEX IF NOT EXISTS leads_assigned_status_idx ON leads (assigned_to, status);
CREATE INDEX IF NOT EXISTS prospects_added_by_idx ON prospects (added_by);
CREATE INDEX IF NOT EXISTS prospects_project_idx ON prospects (project_id);
CREATE INDEX IF NOT EXISTS prospects_assigned_status_idx ON prospects (assigned_to, status);
CREATE INDEX IF NOT EXISTS tasks_lead_idx ON tasks (lead_id);
CREATE INDEX IF NOT EXISTS tasks_prospect_idx ON tasks (prospect_id);
CREATE INDEX IF NOT EXISTS tasks_created_by_idx ON tasks (created_by);
CREATE INDEX IF NOT EXISTS tasks_status_due_idx ON tasks (status, due_date);
CREATE INDEX IF NOT EXISTS task_comments_task_idx ON task_comments (task_id);
CREATE INDEX IF NOT EXISTS task_records_lead_idx ON task_records (lead_id);
CREATE INDEX IF NOT EXISTS task_records_prospect_idx ON task_records (prospect_id);
CREATE INDEX IF NOT EXISTS sales_lead_idx ON sales (lead_id);
CREATE INDEX IF NOT EXISTS sales_prospect_idx ON sales (prospect_id);
CREATE INDEX IF NOT EXISTS sales_property_idx ON sales (property_id);
CREATE INDEX IF NOT EXISTS sales_employee_idx ON sales (employee_id);
CREATE INDEX IF NOT EXISTS sales_employee_status_idx ON sales (employee_id, status);
CREATE INDEX IF NOT EXISTS lead_activities_user_created_idx ON lead_activities (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS lead_activities_site_visit_idx ON lead_activities (created_at) WHERE to_status = 'Site visit';
CREATE INDEX IF NOT EXISTS properties_project_idx ON properties (project_id);
CREATE INDEX IF NOT EXISTS property_images_property_idx ON property_images (property_id);
CREATE INDEX IF NOT EXISTS project_configurations_project_idx ON project_configurations (project_id);
CREATE INDEX IF NOT EXISTS project_milestones_project_idx ON project_milestones (project_id);
CREATE INDEX IF NOT EXISTS campaigns_created_by_idx ON campaigns (created_by);
CREATE INDEX IF NOT EXISTS campaigns_status_scheduled_idx ON campaigns (status, scheduled_at);
CREATE INDEX IF NOT EXISTS campaign_messages_prospect_idx ON campaign_messages (prospect_id);
CREATE INDEX IF NOT EXISTS campaign_messages_campaign_status_idx ON campaign_messages (campaign_id, status);
CREATE INDEX IF NOT EXISTS audit_log_user_idx ON audit_log (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS offers_property_idx ON offers (property_id);
CREATE INDEX IF NOT EXISTS offers_project_idx ON offers (project_id);
CREATE INDEX IF NOT EXISTS lead_batches_user_idx ON lead_batches (user_id, created_at DESC);

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX CONCURRENTLY IF NOT EXISTS leads_name_trgm_idx ON leads USING gin (name gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS leads_phone_trgm_idx ON leads USING gin (phone gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS leads_email_trgm_idx ON leads USING gin (email gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS prospects_name_trgm_idx ON prospects USING gin (name gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS prospects_phone_trgm_idx ON prospects USING gin (phone gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS properties_title_trgm_idx ON properties USING gin (title gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS projects_name_trgm_idx ON projects USING gin (name gin_trgm_ops);
