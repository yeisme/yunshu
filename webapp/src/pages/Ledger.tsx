import { Ledger } from "@/lib/api";
import { useApi } from "@/lib/use-api";
import { useWorkspace } from "@/lib/workspace";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { EntriesTable } from "@/components/yunshu/EntriesTable";
import { EmptyState } from "@/components/yunshu/EmptyState";

/** 账本（本轮只读）：全部流水 + 分组/筛选/列显隐。确认、改分类等写操作要 expected_revision，等后端接上再开。 */
export default function LedgerPage() {
  const { version } = useWorkspace();
  const rows = useApi(() => Ledger.entries("", "", "all", 0), [version]);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base font-medium">全部流水</CardTitle>
        <CardDescription>只读：确认、标不计入、改分类需要后端的 expected_revision 与审计，下一轮接上</CardDescription>
      </CardHeader>
      <CardContent>
        {rows.data ? <EntriesTable rows={rows.data.rows} pageSize={50} /> : rows.error ? <EmptyState variant="unavailable" onAction={rows.reload} /> : <Skeleton className="h-96" />}
      </CardContent>
    </Card>
  );
}
