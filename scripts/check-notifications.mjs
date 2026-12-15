// Build guard: one user action → one notification.
//
// Fails the build when a single handler (a named function, method or inline
// JSX handler) can fire two different notifiers, e.g. both `notify-admin` and
// `notify-internal-request` for one leave request. Each notifier pushes on its
// own, so the person gets the same alert twice (Dec 15 2026: every leave
// request arrived as "Leave request" + "Time Off Request").
//
// Notifiers: supabase.functions.invoke('notify-*' | 'send-push'), and
// createHubNotifications(...) unless it is called with { push: false }.
//
// If two notifiers in one handler are on purpose (different people, or one is
// a channel post), put `// notify-ok: <why>` inside that handler.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DIRS = ['src', 'supabase/functions'];
const EXT = /\.(ts|tsx)$/;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (EXT.test(entry.name)) out.push(full);
  }
  return out;
}

const isFn = (n) =>
  ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n);

// A "handler" is a function someone names or wires to an event. Anonymous
// callbacks (.then, .map, IIFEs) belong to the handler they sit in.
function isHandler(n) {
  if (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) return true;
  const p = n.parent;
  return !!p && (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isJsxExpression(p));
}

function notifierOf(call, sf) {
  const callee = call.expression;
  // supabase.functions.invoke('name', ...)
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'invoke') {
    const arg = call.arguments[0];
    if (arg && ts.isStringLiteralLike(arg) && (arg.text.startsWith('notify-') || arg.text === 'send-push')) return arg.text;
  }
  // notifyXxx(...) helpers wrap a notifier (e.g. notifyDocRequestDecision)
  if (ts.isIdentifier(callee) && /^notify[A-Z]/.test(callee.text)) return callee.text;
  // createHubNotifications(rows[, { push: false }])
  if (ts.isIdentifier(callee) && callee.text === 'createHubNotifications') {
    const opts = call.arguments[1];
    if (opts && /push\s*:\s*false/.test(opts.getText(sf))) return null;
    return 'createHubNotifications';
  }
  return null;
}

const problems = [];
const crashes = [];

// supabase.from(...).insert(...).catch(...) throws "catch is not a function":
// query builders only implement then(). The crash skips every notification
// after it (Dec 15 2026: leave/overtime/credential decisions, task assigned
// and due reminders all silently failed this way).
const BUILDER = new Set(['insert', 'update', 'upsert', 'delete', 'select', 'eq', 'neq', 'in', 'match', 'single', 'maybeSingle', 'order', 'limit', 'is', 'gte', 'lte', 'gt', 'lt', 'filter', 'rpc']);
function isBuilderCatch(call) {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'catch') return false;
  let node = callee.expression;
  // Walk down the chain until .from( / .rpc( ; any .then( means it's a real Promise.
  while (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const name = node.expression.name.text;
    if (name === 'then' || name === 'invoke') return false;
    if (!BUILDER.has(name) && name !== 'from') return false;
    if (name === 'from' || name === 'rpc') return true;
    node = node.expression.expression;
  }
  return false;
}

for (const dir of DIRS) {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) continue;
  for (const file of walk(abs)) {
    const text = fs.readFileSync(file, 'utf8');
    if (!/functions\.invoke|createHubNotifications|notify[A-Z]|\.catch\(/.test(text)) continue;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

    const visitHandler = (handler) => {
      const found = new Map(); // notifier → first line
      const scan = (n) => {
        if (n !== handler && isFn(n) && isHandler(n)) { visitHandler(n); return; }
        if (ts.isCallExpression(n)) {
          if (isBuilderCatch(n)) crashes.push(`${path.relative(ROOT, file)}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`);
          const name = notifierOf(n, sf);
          if (name && !found.has(name)) found.set(name, sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1);
        }
        ts.forEachChild(n, scan);
      };
      ts.forEachChild(handler, scan);
      if (found.size > 1 && !handler.getText(sf).includes('notify-ok:')) {
        const line = sf.getLineAndCharacterOfPosition(handler.getStart(sf)).line + 1;
        problems.push(`${path.relative(ROOT, file)}:${line}  ${[...found].map(([n, l]) => `${n} (line ${l})`).join(' + ')}`);
      }
    };

    // Top-level code counts as one handler; nested named functions get their own.
    visitHandler(sf);
  }
}

if (crashes.length) {
  console.error('\n✖ .catch() on a Supabase query throws (builders have no catch) and skips everything after it:\n');
  for (const c of crashes) console.error('  ' + c);
  console.error('\nUse `const { error } = await supabase.from(...)...; if (error) console.error(error);`\n');
}
if (problems.length) {
  console.error('\n✖ One action fires more than one notification (each one pushes separately):\n');
  for (const p of problems) console.error('  ' + p);
  console.error('\nSend each event through ONE notify function. If both are intended (different');
  console.error('people, or one is only a Slack channel post), add `// notify-ok: <why>` in that handler.\n');
}
if (problems.length || crashes.length) process.exit(1);
console.log('✓ notifications: one notifier per action, no .catch() on queries');
