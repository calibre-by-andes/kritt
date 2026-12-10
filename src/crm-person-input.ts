// The body of POST /api/crm/:ws/companies/:cid/people, checked at the boundary. Only the first name is required. Every other field is
// optional, trimmed and capped. A field that is given but malformed (an email without a domain, a LinkedIn link that is not a LinkedIn
// URL, a phone with letters) is a 400 with one plain line, so nothing half-valid reaches Twenty.
import { HttpError } from "./store.ts";

export type NewPerson = { firstName: string; lastName: string; jobTitle: string; email: string; linkedin: string; phone: string; city: string };

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const PHONE = /^\+?[0-9][0-9 ().-]{4,30}$/;
const LINKEDIN = /^(?:www\.)?linkedin\.com\/(?:in|pub|company)\/[^\s]+$/i;

const text = (v: unknown, max: number, field: string, strict = false): string => {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") throw new HttpError(400, `${field} must be text.`);
  const out = v.replace(/\s+/g, " ").trim();
  if (strict && out.length > max) throw new HttpError(400, `${field} is too long (${max} characters at most).`);
  return out.slice(0, max);
};

/** Strip the scheme so "https://www.linkedin.com/in/x" and "linkedin.com/in/x" are the same link; store it as https. */
function linkedinUrl(raw: string): string {
  if (!raw) return "";
  const bare = raw.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  if (!LINKEDIN.test(bare)) throw new HttpError(400, "The LinkedIn link should look like https://www.linkedin.com/in/name.");
  return `https://${bare}`;
}

export function parseNewPerson(body: unknown): NewPerson {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "Send the person as a JSON object.");
  const b = body as Record<string, unknown>;
  const firstName = text(b.first_name, 80, "First name");
  if (firstName.length < 1) throw new HttpError(400, "Give the person a first name.");
  const email = text(b.email, 254, "Email", true).toLowerCase();
  if (email && !EMAIL.test(email)) throw new HttpError(400, `That email address looks wrong: ${email}`);
  const phone = text(b.phone, 40, "Phone");
  if (phone && !PHONE.test(phone)) throw new HttpError(400, "The phone number should hold digits, spaces and an optional leading +.");
  return {
    firstName,
    lastName: text(b.last_name, 80, "Last name"),
    jobTitle: text(b.job_title, 120, "Job title"),
    email,
    linkedin: linkedinUrl(text(b.linkedin, 300, "LinkedIn", true)),
    phone,
    city: text(b.city, 80, "City"),
  };
}
