import { isIP } from "node:net";
export const BLOCKED_DOMAINS=["linkedin.com","facebook.com","instagram.com","x.com","twitter.com",
  "tiktok.com","threads.net","reddit.com","whitepages.com","peoplefinder.com","spokeo.com","pipl.com","pastebin.com","paste.ee"] as const;
export function validBlockedDomains(hosts:readonly string[]) {
  return hosts.length>=1&&hosts.length<=64&&new Set(hosts).size===hosts.length&&hosts.every(h=>
    /^[a-z0-9](?:[a-z0-9-]{0,62}\.)+[a-z][a-z0-9-]*$/.test(h));
}
export function blockedDomain(host:string) {
  const h=host.replace(/^\[|\]$/g,"").replace(/\.$/,"").toLowerCase();
  return !h.includes(".")||isIP(h)>0||h.endsWith(".local")||h.endsWith(".internal")||
    BLOCKED_DOMAINS.some(b=>h===b||h.endsWith("."+b));
}
