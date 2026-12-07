import { NextResponse } from "next/server";

export const maxDuration = 30;

export async function POST(request: Request) {
  let body: unknown;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: "Invalid JSON request." }, { status: 400 }); }
  const backend = process.env.ALGORITHM_B_BACKEND_URL || "http://127.0.0.1:3022";
  try {
    const response = await fetch(`${backend}/v1/algorithm-b/layout/cache/clear`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: request.signal,
    });
    const responseText = await response.text();
    let payload: unknown;
    try { payload = JSON.parse(responseText); }
    catch { payload = { error: responseText || "Node.js backend returned an empty response." }; }
    return NextResponse.json(payload, { status: response.status, headers: { "cache-control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: `Algorithm B Node.js backend is unavailable: ${message}` }, { status: 503 });
  }
}
