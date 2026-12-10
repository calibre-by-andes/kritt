/**
 * Text out of the files of a prep case: docx, pdf, pptx (slide text and speaker notes), md and txt. Reuses the prep.ts
 * readers (zip, docx, the PDF worker with its timeout). Document text is never logged.
 */
import { docxText, pdfText, zipEntry, zipNames } from "./prep.ts";
import { HttpError } from "./store.ts";

export const CASE_MAX_FILES = 20;
export const CASE_MAX_BYTES = 25 * 1024 * 1024;
export const CASE_MAX_CHARS = 200_000;
export const CASE_TYPES = ["docx", "pdf", "pptx", "md", "txt"] as const;
export type CaseFileType = (typeof CASE_TYPES)[number] | "note";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_m, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? "";
  });

/** Paragraph text of a DrawingML part: <a:t> runs joined per <a:p>. Shapes of the given placeholder types are skipped. */
function drawingText(xml: string, skip: RegExp | null): string {
  const shapes = xml.match(/<p:sp\b[\s\S]*?<\/p:sp>|<p:graphicFrame\b[\s\S]*?<\/p:graphicFrame>/g) ?? [xml];
  const out: string[] = [];
  for (const shape of shapes) {
    if (skip && skip.test(shape)) continue;
    const paras = shape.match(/<a:p\b[\s\S]*?<\/a:p>/g) ?? [];
    for (const p of paras) {
      const runs = [...p.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)].map((m) => decode(m[1]));
      const line = runs.join("").trim();
      if (line) out.push(line);
    }
  }
  return out.join("\n");
}

const numOf = (name: string, re: RegExp) => Number(name.match(re)?.[1] ?? 0);

/** Slide text and speaker notes of a pptx, slide by slide. Notes are matched to slides through the slide's relationships. */
export function pptxText(zip: Buffer): string {
  const names = zipNames(zip);
  const slides = names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => numOf(a, /slide(\d+)\.xml$/) - numOf(b, /slide(\d+)\.xml$/));
  if (!slides.length) throw new HttpError(400, "Could not read that PowerPoint file.");
  const notesNames = new Set(names.filter((n) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n)));
  const SKIP_SLIDE = /<p:ph\b[^>]*type="(sldNum|dt|ftr|hdr)"/;
  const SKIP_NOTES = /<p:ph\b[^>]*type="(sldNum|dt|ftr|hdr|sldImg)"/;
  const out: string[] = [];
  slides.slice(0, 400).forEach((name, i) => {
    const n = numOf(name, /slide(\d+)\.xml$/);
    const body = zipEntry(zip, name)?.toString("utf8") ?? "";
    const parts = [`## Slide ${i + 1}`, drawingText(body, SKIP_SLIDE)];
    const rels = zipEntry(zip, `ppt/slides/_rels/slide${n}.xml.rels`)?.toString("utf8") ?? "";
    const target = rels.match(/Target="[^"]*?(notesSlide\d+\.xml)"/)?.[1];
    const notesName = target ? `ppt/notesSlides/${target}` : `ppt/notesSlides/notesSlide${n}.xml`;
    if (notesNames.has(notesName)) {
      const notes = drawingText(zipEntry(zip, notesName)?.toString("utf8") ?? "", SKIP_NOTES);
      if (notes) parts.push(`Speaker notes: ${notes}`);
    }
    out.push(parts.filter(Boolean).join("\n"));
  });
  return out.join("\n\n");
}

const clean = (text: string) => text.replace(/\u0000/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

/** A safe display name: no path, no control characters, at most 200 characters. */
export function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  return base.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
}

export function fileType(filename: string): CaseFileType | null {
  const ext = filename.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  return (CASE_TYPES as readonly string[]).includes(ext ?? "") ? (ext as CaseFileType) : null;
}

/**
 * Extract one uploaded file. `maxChars` is what the case still has room for; the text may come back up to one character
 * longer so the caller can tell that it did not fit.
 */
export async function extractCaseFile(filename: string, bytes: Buffer, maxChars: number): Promise<{ filename: string; type: CaseFileType; text: string }> {
  const name = safeName(filename);
  const type = name ? fileType(name) : null;
  if (!name || !type) throw new HttpError(415, "Send a .docx, .pdf, .pptx, .md or .txt file, or paste notes.");
  let text: string;
  if (type === "md" || type === "txt") text = bytes.toString("utf8");
  else if (type === "docx") text = docxText(bytes);
  else if (type === "pptx") text = pptxText(bytes);
  else text = await pdfText(bytes, Math.max(1, maxChars + 1));
  text = clean(text).slice(0, Math.max(1, maxChars + 1));
  if (!text) throw new HttpError(400, "No readable text found in that file.");
  return { filename: name, type, text };
}

/** Make a name unique among the names already in the case: "Notes.md", "Notes (2).md". */
export function uniqueName(name: string, taken: string[]): string {
  const have = new Set(taken.map((t) => t.toLowerCase()));
  if (!have.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 2; n < 100; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!have.has(candidate.toLowerCase())) return candidate;
  }
  return `${stem} (${Date.now()})${ext}`;
}
