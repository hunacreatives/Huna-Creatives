-- READ-ONLY. History of project #7 ("The RSVP Studio"). Changes nothing.
select jsonb_pretty(jsonb_build_object(
  'audit', (
    select jsonb_agg(a.created_at::date || ' | ' || coalesce(a.actor_name, '?') || ' | ' || a.action || ' | ' || a.description
                     || coalesce(' | ' || a.metadata::text, '') order by a.created_at)
    from hub_audit_log a
    where a.entity_type = 'project' and a.entity_id = '7'),
  'tasks', (
    select jsonb_agg(t.created_at::date || ' | ' || t.status || ' | ' || t.title || case when t.deleted_at is not null then ' | (trash)' else '' end order by t.created_at)
    from hub_project_tasks t
    where t.project_id = 7)
)) as report;
