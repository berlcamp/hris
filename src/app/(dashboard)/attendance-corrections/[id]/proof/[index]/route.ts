import { NextResponse, type NextRequest } from "next/server";
import { getCorrectionRequest } from "@/lib/actions/attendance-correction-actions";

// Opens one proof file of a correction request. The detail page links here
// instead of to a Storage signed URL: a signed URL baked into the page expires
// (Storage answers `InvalidJWT: "exp" claim timestamp check failed`) once the
// page has been open longer than its lifetime. Signing at click time, behind
// the same access check as the detail page, keeps the link good for as long as
// the tab is open.
export async function GET(
  _request: NextRequest,
  ctx: RouteContext<"/attendance-corrections/[id]/proof/[index]">,
) {
  const { id, index } = await ctx.params;
  const i = Number(index);

  let detail: Awaited<ReturnType<typeof getCorrectionRequest>>;
  try {
    detail = await getCorrectionRequest(id);
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }

  const url = Number.isInteger(i) ? detail.proofs[i]?.url : null;
  if (!url) return new NextResponse("Not found", { status: 404 });

  return NextResponse.redirect(url, {
    status: 302,
    headers: { "Cache-Control": "no-store" },
  });
}
