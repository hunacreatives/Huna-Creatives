-- READ-ONLY. Shows what's behind the Retainer Clients list. Changes nothing.
select jsonb_pretty(jsonb_build_object(
  'clients', (
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.client_name, 'internal', c.is_internal, 'status', c.status,
      'platform', c.platform, 'value', c.contract_value, 'created', c.created_at::date,
      'projects', (select jsonb_agg(p.id || ' ' || p.project_type || ' · ' || p.project_name || ' · ' || p.status)
                     from hub_projects p where p.client_id = c.id)
    ) order by c.id)
    from hub_clients c),
  'retainer_and_internal_projects', (
    select jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', p.project_name, 'client', p.client_name, 'type', p.project_type,
      'status', p.status, 'stage', p.stage, 'archived', p.archived_at, 'created', p.created_at,
      'price', p.contract_price, 'monthly', p.monthly_rate, 'service', p.service,
      'tasks', (select count(*) from hub_project_tasks t where t.project_id = p.id),
      'team', (select count(*) from hub_project_contractors pc where pc.project_id = p.id),
      'chat_msgs', (select count(*) from hub_chat_messages m join hub_chat_conversations cv on cv.id = m.conversation_id where cv.project_id = p.id)
    ) order by p.id)
    from hub_projects p
    where p.project_type in ('retainer', 'internal') or p.client_name ilike '%huna%'),
  'audit_since_oct25', (
    select jsonb_agg(jsonb_build_object('at', a.created_at, 'who', a.actor_name, 'action', a.action, 'what', a.description) order by a.created_at)
    from hub_audit_log a
    where a.created_at >= '2026-10-25'
      and a.entity_type = 'project'
      and (a.action in ('delete', 'archive', 'update') or a.description ilike '%huna%' or a.description ilike '%internal%'))
)) as report;
