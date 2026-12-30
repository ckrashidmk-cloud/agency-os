// Every migration after GRANTS_RULE_AFTER must state its own grants (grant or revoke) for
// service_role, authenticated and anon on each table, view, sequence and function it
// creates in public. It must never rely on Supabase's automatic access (see AGENTS.md).

export const GRANTS_RULE_AFTER = "20270119000000_task_approval.sql";
export const GRANT_ROLES = ["service_role", "authenticated", "anon"];

/** Drops comments and $tag$ … $tag$ bodies, so text inside a function never counts. */
function plainSql(text) {
  return text
    .replace(/\$([a-z_0-9]*)\$[\s\S]*?\$\1\$/gi, "''")
    .replace(/--[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
}

function createdObjects(sql) {
  const found = [];
  const add = (kind, name) => {
    if (!found.some((item) => item.kind === kind && item.name === name)) found.push({ kind, name });
  };
  for (const [, name] of sql.matchAll(/\bcreate\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?public\.([a-z_0-9]+)/gi)) add("table", name.toLowerCase());
  for (const [, name] of sql.matchAll(/\bcreate\s+(?:or\s+replace\s+)?(?:materialized\s+)?view\s+(?:if\s+not\s+exists\s+)?public\.([a-z_0-9]+)/gi)) add("table", name.toLowerCase());
  for (const [, name] of sql.matchAll(/\bcreate\s+sequence\s+(?:if\s+not\s+exists\s+)?public\.([a-z_0-9]+)/gi)) add("sequence", name.toLowerCase());
  for (const [, name] of sql.matchAll(/\bcreate\s+(?:or\s+replace\s+)?function\s+public\.([a-z_0-9]+)\s*\(/gi)) add("function", name.toLowerCase());
  if (/\b(?:small|big)?serial\b/i.test(sql)) add("sequence", "(the serial column's sequence)");
  return found;
}

function grantStatements(sql) {
  const statements = [];
  for (const [text] of sql.matchAll(/\b(?:grant|revoke)\b[^;]*;/gi)) {
    const match = text.match(/^([\s\S]*)\s(?:to|from)\s([\s\S]*)$/i);
    if (!match || !/\bon\b/i.test(match[1])) continue; // role-to-role grants have no "on"
    const target = match[1].toLowerCase().replace(/\s+/g, " ");
    const roles = match[2].toLowerCase()
      .replace(/\b(with grant option|granted by \S+|cascade|restrict)\b/g, "")
      .replace(/;/g, "").split(",").map((role) => role.trim()).filter(Boolean);
    const kind = /\bon (?:function|all functions)\b/.test(target) ? "function"
      : /\bon (?:sequence|all sequences)\b/.test(target) ? "sequence" : "table";
    statements.push({ target, roles, kind });
  }
  return statements;
}

function covers(statement, object) {
  if (statement.kind !== object.kind) return false;
  if (/\bon all (?:tables|sequences|functions) in schema public\b/.test(statement.target)) return true;
  if (object.name.startsWith("(")) return true; // any sequence grant covers a serial column
  return new RegExp(`\\bpublic\\.${object.name}(?![a-z_0-9])`).test(statement.target);
}

/** Problems in one migration's text: one line per object and role with no grant or revoke. */
export function missingGrants(text) {
  const sql = plainSql(text);
  const statements = grantStatements(sql);
  const problems = [];
  for (const object of createdObjects(sql)) {
    const missing = GRANT_ROLES.filter((role) =>
      !statements.some((statement) => statement.roles.includes(role) && covers(statement, object)));
    if (missing.length) problems.push(`${object.kind} public.${object.name}: no grant or revoke for ${missing.join(", ")}`);
  }
  return problems;
}
