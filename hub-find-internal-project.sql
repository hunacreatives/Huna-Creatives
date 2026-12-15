-- READ-ONLY. Looks for the missing Huna internal project. Changes nothing.
select jsonb_pretty(jsonb_build_object(
  'all_projects', (
    select jsonb_agg(p.id || ' | ' || p.project_type || ' | ' || p.project_name || ' | client: ' || coalesce(p.client_name, '-')
                     || ' | ' || p.status || coalesce(' | archived ' || p.archived_at::date, '') order by p.id)
    from hub_projects p),
  'project_deletes_ever', (
    select jsonb_agg(a.created_at::date || ' | ' || coalesce(a.actor_name, '?') || ' | ' || a.description order by a.created_at)
    from hub_audit_log a
    where a.entity_type = 'project' and a.action = 'delete'),
  'huna_or_internal_mentions', (
    select jsonb_agg(a.created_at::date || ' | ' || coalesce(a.actor_name, '?') || ' | ' || a.action || ' | ' || a.description order by a.created_at)
    from hub_audit_log a
    where a.description ilike '%internal%' or a.description ilike '%huna creatives%'),
  'missing_ids_in_audit', (
    select jsonb_agg(a.created_at::date || ' | ' || a.action || ' | id ' || a.entity_id || ' | ' || a.description order by a.created_at)
    from hub_audit_log a
    where a.entity_type = 'project' and a.entity_id in ('4','5','16','17','18','24','26'))
)) as report;
