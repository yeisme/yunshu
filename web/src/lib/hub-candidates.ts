export type HubCandidate = {
  url: string;
  kind?: string;
  reachable?: boolean;
  ignored?: boolean;
  reason?: string;
};
export function candidateKindLabel(kind?: string): string {
  switch (kind) {
    case "tailscale":
      return "Tailscale · 推荐";
    case "lan":
      return "局域网";
    case "public":
      return "公网";
    case "cgnat":
      return "疑似 CGNAT";
    case "loopback":
      return "本机";
    default:
      return kind || "连接地址";
  }
}
export function isPwaRecommendedCandidate(candidate: HubCandidate): boolean {
  return (
    candidate.kind === "tailscale" ||
    (candidate.kind === "public" && candidate.url.startsWith("https://"))
  );
}
export function ignoredVirtualNetworkLabel(candidates: HubCandidate[]): string {
  const n = candidates.filter(
    (candidate) => candidate.ignored || candidate.kind === "virtual",
  ).length;
  return n ? `已忽略 ${n} 个虚拟网卡地址` : "";
}
export function isSameOriginCandidate(
  currentOrigin: string,
  candidates: HubCandidate[] | string[],
): boolean {
  try {
    const current = new URL(currentOrigin).origin;
    return candidates.some(
      (candidate) =>
        new URL(typeof candidate === "string" ? candidate : candidate.url)
          .origin === current,
    );
  } catch {
    return false;
  }
}
