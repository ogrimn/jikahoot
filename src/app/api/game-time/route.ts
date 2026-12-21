// 기기의 날짜·시간 설정과 무관하게 Firestore의 서버 시각과 비교할 기준을 준다.
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ now: Date.now() }, {
    headers: { "Cache-Control": "no-store" },
  });
}
