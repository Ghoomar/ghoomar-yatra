import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { marketingError } from "@/lib/marketing/http";
import { isValidIndianPhone, normalizeIndianPhone } from "@/lib/validation/phone";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  const db = await createServerSupabaseClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user)
    return NextResponse.json({ code: "AUTH_REQUIRED" }, { status: 401 });
  const params = request.nextUrl.searchParams;
  const filter = Object.fromEntries(
    [...params].filter(([key]) => key !== "mode"),
  );
  const { data, error } = await db.rpc("marketing_read", {
    p_mode: params.get("mode") || "config",
    p_filter: filter,
  });
  return error
    ? marketingError(error)
    : NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
}
export async function POST(request: NextRequest) {
  const db = await createServerSupabaseClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user)
    return NextResponse.json({ code: "AUTH_REQUIRED" }, { status: 401 });
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: "INVALID_REQUEST" }, { status: 400 });
  }
  if (
    !body ||
    typeof body.action !== "string" ||
    !/^[0-9a-f-]{36}$/i.test(body.request_id || "") ||
    !body.data ||
    typeof body.data !== "object" ||
    Array.isArray(body.data)
  )
    return NextResponse.json({ code: "INVALID_REQUEST" }, { status: 400 });
  if (
    body.action === "driver" ||
    (body.action === "register" && !body.data.driver_id) ||
    body.data.phone !== undefined
  ) {
    const rawPhone = body.data.phone != null ? String(body.data.phone) : "";
    const isRequired = body.action === "driver" || (body.action === "register" && !body.data.driver_id);
    if (!isValidIndianPhone(rawPhone, { required: isRequired })) {
      return NextResponse.json(
        { code: "INVALID_PHONE", error: "Please enter a valid 10-digit mobile number." },
        { status: 400 },
      );
    }
    if (rawPhone.trim()) {
      body.data = { ...body.data, phone: normalizeIndianPhone(rawPhone) };
    }
  }
  const { data, error } = await db.rpc("marketing_mutate", {
    p_action: body.action,
    p_request: body.request_id,
    p_data: body.data,
    p_client_version: body.client_version || 0,
  });
  return error
    ? marketingError(error)
    : NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
}
