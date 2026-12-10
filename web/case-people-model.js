// Pure helpers for the People tab, kept free of page imports so the tests can load them.

/** One line into its fields. A tab or a | splits it when the line has one; otherwise it is CSV, where a quoted field may hold commas. */
export function splitPeopleLine(line) {
  const text = String(line || "");
  if (text.includes("\t")) return text.split("\t").map((x) => x.trim());
  if (text.includes("|")) return text.split("|").map((x) => x.trim());
  const out = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"' && !field.trim()) { quoted = true; field = ""; } else if (c === ",") { out.push(field.trim()); field = ""; } else field += c;
  }
  out.push(field.trim());
  return out;
}

/** The lines of the Add people box that name someone, at most 25. */
export const peopleLines = (text) => String(text || "").split(/\r?\n/).filter((line) => splitPeopleLine(line)[0]).slice(0, 25);

/** One line into the body of a new person: the first word of the name is the first name, the rest the last name. Empty fields are left out. */
export function parsePeopleLine(line) {
  const [name, job_title, email, linkedin, phone, city] = splitPeopleLine(line);
  const [first_name, ...rest] = name.split(/\s+/);
  const out = { first_name, last_name: rest.join(" ") };
  for (const [k, v] of Object.entries({ job_title, email, linkedin, phone, city })) if (v) out[k] = v;
  return out;
}

/**
 * The Add people box: one person per line, "Name, job title, email, LinkedIn, phone, city". Only the name is needed; a field left empty
 * is skipped. Fields are split by commas (a quoted field may hold commas), or by tabs, or by |. Lines without a name are dropped.
 */
export const parsePeopleLines = (text) => peopleLines(text).map(parsePeopleLine);
