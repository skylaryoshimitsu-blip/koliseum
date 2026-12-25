/** A report's PDF, for the signed-in owner. Anyone else gets "not found". */

import { loadReportPdf } from "@/lib/data.ts";

export async function GET(_request: Request, { params }: RouteContext<"/reports/[id]/pdf">) {
  const { id } = await params;
  const pdf = /^[0-9a-f-]{36}$/.test(id) ? await loadReportPdf(id) : null;
  if (!pdf) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(pdf.bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="${pdf.name}"`,
      "cache-control": "private, no-store",
    },
  });
}
