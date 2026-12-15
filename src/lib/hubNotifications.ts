import { supabase } from '@/lib/supabase';

export interface HubNotificationInput {
  user_id: string;
  type: string;
  title: string;
  body: string;
  link?: string | null;
  read?: boolean;
}

// Inserts in-app (bell) notifications and, by default, pushes each one.
// Pass { push: false } when a notify-* edge function for the same event
// already sends the push — otherwise the person gets it twice.
export async function createHubNotifications(
  notifications: HubNotificationInput[],
  { push = true }: { push?: boolean } = {},
) {
  if (!notifications.length) return;

  const rows = notifications.map((notification) => ({
    ...notification,
    read: notification.read ?? false,
  }));

  const { error } = await supabase.from('hub_notifications').insert(rows);
  if (error) throw error;
  if (!push) return;

  const results = await Promise.allSettled(
    rows.map((notification) =>
      supabase.functions.invoke('send-push', {
        body: {
          user_id: notification.user_id,
          title: notification.title,
          body: notification.body,
          url: notification.link ?? undefined,
        },
      })
    )
  );
  results.forEach((r) => {
    if (r.status === 'rejected') console.error('send-push failed:', r.reason);
  });
}

// Employee hears back when HR completes or rejects a document request by hand.
export async function notifyDocRequestDecision(
  req: { contractor_id: string; doc_type: string; status: string },
  newStatus: string,
  notes?: string | null,
) {
  if (newStatus === req.status || !['completed', 'rejected'].includes(newStatus)) return;
  const done = newStatus === 'completed';
  await createHubNotifications([{
    user_id: req.contractor_id,
    type: 'doc_request_update',
    title: done ? 'Your document is ready' : 'Document request declined',
    body: notes?.trim() ? `${req.doc_type} — ${notes.trim().slice(0, 80)}` : req.doc_type,
    link: '/hub/contractor/documents',
  }]);
}
