// Old page addresses that now live somewhere else. Every one answers a redirect, so no saved link or email breaks.
// /cases -> /deals, /deals/triage -> the Triage view of /deals, /deals/:ws/:id -> the Case for that deal, /intake -> the Add a meeting
// dialog over the Deals board (/deals?add=1, with the workspace and the deal when the old link named them).
// A prep case that belongs to a deal has no page of its own any more: /prep/:id, /prep/:id/script and /rehearse/:id open the
// Prep tab of that deal's Case. The server looks the deal up for the signed-in owner and passes it in as `resolvePrep`.
// Prep cases with no deal keep their standalone pages (resolvePrep answers null).
// /station?board=:id is gone: it opens the live screen of the board's deal, or the board itself when the board has no deal.
// The server looks the board up for the signed-in owner and passes the answer in as `resolveStation`.

const SEGMENT = /^[A-Za-z0-9_-]{1,80}$/;

/** The deal a prep case is linked to, or null when it has none (or the caller may not see it). */
export type PrepDeal = { ws: string; deal: string } | null;
export type PrepResolver = (caseId: string) => PrepDeal;
/** Where a board's station went: the deal it belongs to, "board" when it has none, null when the caller may not see it. */
export type StationTarget = { ws: string; deal: string } | "board" | null;
export type StationResolver = (boardId: string) => StationTarget;

/** Where a GET for this page now belongs, or null when the path is not a moved page. */
export function legacyRedirect(pathname: string, search: URLSearchParams, resolvePrep?: PrepResolver, resolveStation?: StationResolver): string | null {
  const parts = pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  const ws = search.get("ws");
  const keepWs = ws && SEGMENT.test(ws) ? `ws=${encodeURIComponent(ws)}` : "";
  const withQuery = (base: string, ...q: string[]) => {
    const query = q.filter(Boolean).join("&");
    return query ? `${base}?${query}` : base;
  };
  if (parts.length === 1 && parts[0] === "cases") return withQuery("/deals", keepWs);
  if (parts.length === 1 && parts[0] === "intake") {
    const deal = search.get("deal");
    return withQuery("/deals", "add=1", keepWs, deal && SEGMENT.test(deal) ? `deal=${encodeURIComponent(deal)}` : "");
  }
  if (parts.length === 1 && parts[0] === "station") return stationRedirect(search, resolveStation);
  if (parts[0] === "prep" || parts[0] === "rehearse") return prepRedirect(parts, search, resolvePrep);
  if (parts[0] !== "deals") return null;
  if (parts.length === 2 && parts[1] === "triage") return withQuery("/deals", "view=triage", keepWs);
  if (parts.length === 3 && SEGMENT.test(parts[1]) && SEGMENT.test(parts[2]) && parts[1] !== "triage") {
    return `/case/${encodeURIComponent(parts[1])}/${encodeURIComponent(parts[2])}`;
  }
  return null;
}

/** /prep/:id, /prep/:id/script and /rehearse/:id -> /case/:ws/:deal#prep. A rehearsal link (?r=) keeps its run id so the replay opens. */
function prepRedirect(parts: string[], search: URLSearchParams, resolvePrep?: PrepResolver): string | null {
  if (!resolvePrep) return null;
  const isPrep = parts[0] === "prep" && (parts.length === 2 || (parts.length === 3 && parts[2] === "script"));
  const isRehearse = parts[0] === "rehearse" && parts.length === 2;
  if (!isPrep && !isRehearse) return null;
  const id = parts[1];
  if (!SEGMENT.test(id) || id === "new") return null;
  const found = resolvePrep(id);
  if (!found || !SEGMENT.test(found.ws) || !SEGMENT.test(found.deal)) return null;
  const run = isRehearse ? search.get("r") : null;
  const query = run && SEGMENT.test(run) ? `?r=${encodeURIComponent(run)}` : "";
  return `/case/${encodeURIComponent(found.ws)}/${encodeURIComponent(found.deal)}${query}#prep`;
}

/** /station?board=:id -> the live screen of the board's deal, the board when it has no deal, /deals otherwise. */
function stationRedirect(search: URLSearchParams, resolveStation?: StationResolver): string {
  const board = search.get("board");
  if (!board || !SEGMENT.test(board) || !resolveStation) return "/deals";
  const found = resolveStation(board);
  if (found === "board") return `/#/b/${encodeURIComponent(board)}`;
  if (found && SEGMENT.test(found.ws) && SEGMENT.test(found.deal)) return `/case/${encodeURIComponent(found.ws)}/${encodeURIComponent(found.deal)}/live`;
  return "/deals";
}
