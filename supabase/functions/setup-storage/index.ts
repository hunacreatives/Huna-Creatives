// Removed Dec 15 2026 (security audit): had no caller check and nothing in
// the hub uses it. Kept as a stub so CI deploys this over the live copy.
Deno.serve(() => new Response(JSON.stringify({ error: 'This function has been removed.' }), {
  status: 410,
  headers: { 'Content-Type': 'application/json' },
}));
