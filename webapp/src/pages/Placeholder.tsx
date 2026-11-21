import { EmptyState } from "@/components/yunshu/EmptyState";

/** 本轮不做的页面：明说，不放示例数字。 */
export default function PlaceholderPage({ title, why }: { title: string; why: string }) {
  return <EmptyState variant="not_configured" title={`${title}：本轮未实现`} description={why} />;
}
