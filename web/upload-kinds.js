// What a picked file is, and whether it fits. Pure, so the server and the tests share it: the 30 MB limit lives here once.
// The file inputs carry no `accept` list: phones grey out files that an extension/wildcard mix does not name. We check after the pick instead.

export const UPLOAD_MAX_MB = 30;
/** The most one upload may hold: a recording, or a .docx transcript. */
export const UPLOAD_MAX_BYTES = UPLOAD_MAX_MB * 1024 * 1024;

const AUDIO_EXT = "m4a mp3 wav mp4 webm ogg oga aac caf mov m4v 3gp 3gpp amr opus flac wma aiff aif mka mkv".split(" ");
const TEXT_EXT = "txt md vtt srt docx".split(" ");
export const SUPPORTED_MESSAGE = "This file type is not supported. Pick a recording (m4a, mp3, wav, mp4, aac, mov and similar) or a transcript (.txt, .md, .vtt, .srt, .docx).";

const extOf = (name) => (/\.([a-z0-9]+)$/i.exec(String(name || "")) || [])[1]?.toLowerCase() || "";

/** "audio" (a recording to transcribe), "transcript" (text we read) or "other". The MIME type counts first, then the extension, so an empty type still works. */
export function classifyFile(file) {
  const type = String(file?.type || "").toLowerCase();
  const ext = extOf(file?.name);
  if (/^(audio|video)\//.test(type) || AUDIO_EXT.includes(ext)) return "audio";
  if (TEXT_EXT.includes(ext)) return "transcript";
  return "other";
}

/** "812 KB" under a megabyte, "41.3 MB" above it. */
export function sizeText(bytes) {
  return bytes > 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** A plain message when the file is not usable (too big, or a kind we cannot read). An empty string means go ahead. */
export function fileProblem(file) {
  if (classifyFile(file) === "other") return SUPPORTED_MESSAGE;
  if (file.size > UPLOAD_MAX_BYTES) return `This file is ${sizeText(file.size)}. The limit is ${UPLOAD_MAX_MB} MB.`;
  return "";
}
