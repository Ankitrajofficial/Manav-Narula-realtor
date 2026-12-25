import { notFound } from "next/navigation";
import SimpleRecordProfile from "@/components/console/SimpleRecordProfile";
import { requireUser } from "@/lib/auth";
import { getLeadDetail } from "@/lib/queries/leads";

export default async function LeadDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("employee");
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();
  const detail = await getLeadDetail(id, { userId: user.id });
  if (!detail) notFound();
  return <SimpleRecordProfile kind="lead" record={detail.record} activities={detail.activities} />;
}
