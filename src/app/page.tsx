"use client";

import { reportError } from "@/lib/reportError";
import { Suspense, useEffect, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { User } from "firebase/auth";
import {
  isGuestTeacher,
  markGuestTeacher,
  signInStudentAnonymously,
  signInTeacherAsGuest,
  signInTeacherWithGoogle,
  subscribeToAuthState,
} from "@/lib/firebase/auth";
import { gameExists } from "@/lib/firestore/games";
import { resolveRoomCode } from "@/lib/firestore/roomCodes";
import StageSkeleton from "@/components/StageSkeleton";
import BrandMark from "@/components/BrandMark";

export default function Home() {
  return (
    <Suspense fallback={<StageSkeleton />}>
      <HomePortal />
    </Suspense>
  );
}

function HomePortal() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [user, setUser] = useState<User | null>(null);
  const [code, setCode] = useState(() => searchParams.get("room")?.trim().toUpperCase() ?? "");
  const [nickname, setNickname] = useState("");
  const [joining, setJoining] = useState(false);
  const [studentError, setStudentError] = useState<string | null>(null);
  const [teacherError, setTeacherError] = useState<string | null>(null);
  const [teacherModalOpen, setTeacherModalOpen] = useState(false);
  const [guestStarting, setGuestStarting] = useState(false);

  useEffect(() => subscribeToAuthState(setUser), []);

  useEffect(() => {
    // Google teachers (non-anonymous) always go to the dashboard. A guest
    // teacher is anonymous but flagged locally; a plain anonymous student is not
    // flagged and stays on the landing.
    if (user && (!user.isAnonymous || isGuestTeacher())) router.replace("/dashboard");
  }, [user, router]);

  async function handleGoogleSignIn() {
    setTeacherError(null);
    try {
      await signInTeacherWithGoogle();
      // auth state change → redirect effect handles navigation
    } catch (err) {
      reportError("teacher.login", err);
      const authError = err as { code?: string; message?: string };
      if (authError.code === "auth/unauthorized-domain") {
        setTeacherError(
          "Firebase 인증 허용 도메인에 현재 주소를 추가해야 해요. Firebase Console > Authentication > Settings > Authorized domains에서 localhost와 배포 도메인을 등록해 주세요.",
        );
        return;
      }
      setTeacherError(err instanceof Error ? err.message : "로그인에 실패했습니다.");
    }
  }

  async function handleGuestStart() {
    setTeacherError(null);
    setGuestStarting(true);
    try {
      await signInTeacherAsGuest();
      markGuestTeacher();
      router.push("/dashboard");
    } catch (err) {
      reportError("teacher.guest", err);
      setGuestStarting(false);
      setTeacherError(err instanceof Error ? err.message : "게스트로 시작하지 못했습니다.");
    }
  }

  async function handleStudentJoin(e: FormEvent) {
    e.preventDefault();
    setStudentError(null);

    const trimmedCode = code.trim().toUpperCase();
    const trimmedNickname = nickname.trim();
    if (!trimmedCode) {
      setStudentError("방/게임 코드를 입력해 주세요.");
      return;
    }
    if (!trimmedNickname) {
      setStudentError("이름(닉네임)을 입력해 주세요.");
      return;
    }

    setJoining(true);
    try {
      await signInStudentAnonymously();

      const [teacherUid, hasGame] = await Promise.all([
        resolveRoomCode(trimmedCode),
        gameExists(trimmedCode),
      ]);

      const q = `code=${encodeURIComponent(trimmedCode)}&nickname=${encodeURIComponent(trimmedNickname)}`;

      if (hasGame) {
        router.push(`/play?${q}`);
        return;
      }
      if (teacherUid) {
        router.push(`/submit?${q}`);
        return;
      }

      setStudentError("코드를 찾을 수 없어요. 선생님께 다시 확인해 주세요.");
      setJoining(false);
    } catch (err) {
      reportError("student.lookup", err);
      setStudentError(err instanceof Error ? err.message : "입장하지 못했습니다.");
      setJoining(false);
    }
  }

  // the effect above redirects signed-in teachers (Google or flagged guest) to
  // /dashboard; show the neutral loading shell (not a blank screen) while that
  // navigation happens
  if (user && (!user.isAnonymous || isGuestTeacher())) {
    return <StageSkeleton />;
  }

  return (
    <div className="stage-shell">
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <span className="absolute left-[11%] top-[26%] h-5 w-5 rotate-45 rounded-sm bg-[var(--primary)]" />
        <span className="absolute left-[7%] top-[54%] h-6 w-6 rotate-12 rounded-sm bg-[var(--warning)]" />
        <span className="absolute left-[2%] top-[70%] h-5 w-5 -rotate-12 rounded-sm bg-[var(--primary)]/60" />
        <span className="absolute right-[7%] top-[52%] h-6 w-6 -rotate-12 rounded-sm bg-[var(--error)]" />
        <span className="absolute right-[15%] top-[16%] text-2xl text-[var(--warning)]">✦</span>
        <span className="absolute right-[5%] top-[8%] h-2 w-2 rounded-full bg-white/50" />
        <span className="absolute bottom-[6%] right-[5%] text-6xl text-[var(--primary)]">✦</span>
      </div>

      <div className="stage-content portal-stage relative flex min-h-screen flex-col justify-center gap-10 py-8 sm:py-12">
        <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-10">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <BrandMark className="h-9 w-9 flex-none" />
              <span className="brand-wordmark text-2xl text-white">JIHOOT</span>
            </div>

            <div className="flex flex-col items-end gap-2">
              <button
                onClick={() => {
                  setTeacherError(null);
                  setTeacherModalOpen(true);
                }}
                className="secondary-button inline-flex items-center gap-2"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="8" r="4" />
                  <path d="M4 21c0-4 3.5-7 8-7s8 3 8 7" />
                </svg>
                교사 로그인
              </button>
              {teacherError && (
                <p className="status-banner max-w-[18rem] text-xs" data-tone="error">
                  {teacherError}
                </p>
              )}
            </div>
          </div>

          <div className="mx-auto flex max-w-2xl flex-col items-center gap-3 text-center">
            <h1 className="display-font text-4xl leading-[1.15] text-white sm:text-[2.9rem] lg:text-[3.4rem]">
              지금,
              <br />
              우리 반 <span className="text-[var(--primary)]">퀴즈</span>를 시작해요!
            </h1>
            <p className="text-base text-[color:var(--foreground-muted)] sm:text-lg">
              학생이 만들고, 함께 푸는 참여형 퀴즈
            </p>
          </div>

          <div className="mx-auto w-full max-w-xl rounded-[28px] border border-white/10 bg-[var(--surface)] p-6 sm:p-8">
            <form onSubmit={handleStudentJoin} className="flex flex-col gap-4">
              <label className="flex flex-col gap-1.5">
                <span className="text-sm font-bold text-white/80">방 코드</span>
                <div className="relative">
                  <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-lg font-bold text-white/60">
                    #
                  </span>
                  <input
                    value={code}
                    // room codes are A-Z/0-9 only — uppercase as the user types and
                    // strip anything else (한글·공백·기호), so Korean IME input never lands
                    onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
                    placeholder="예: ABC123"
                    maxLength={6}
                    autoCapitalize="characters"
                    className="h-14 w-full rounded-2xl border border-white/20 bg-white/[0.08] pl-11 pr-4 text-lg font-bold text-white transition-colors placeholder:font-normal placeholder:text-white/60 hover:border-white/30 focus-visible:border-[var(--primary)] focus-visible:bg-white/[0.12] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[rgba(50,0,224,0.25)]"
                  />
                </div>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-sm font-bold text-white/80">이름</span>
                <div className="relative">
                  <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-white/60">
                    <svg
                      width="18"
                      height="18"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <circle cx="12" cy="8" r="4" />
                      <path d="M4 21c0-4 3.5-7 8-7s8 3 8 7" />
                    </svg>
                  </span>
                  <input
                    value={nickname}
                    onChange={(e) => setNickname(e.target.value)}
                    placeholder="이름을 입력하세요"
                    className="h-14 w-full rounded-2xl border border-white/20 bg-white/[0.08] pl-11 pr-4 text-lg font-bold text-white transition-colors placeholder:font-normal placeholder:text-white/60 hover:border-white/30 focus-visible:border-[var(--primary)] focus-visible:bg-white/[0.12] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[rgba(50,0,224,0.25)]"
                  />
                </div>
              </label>

              {studentError && (
                <p className="status-banner" data-tone="error">
                  {studentError}
                </p>
              )}

              <button
                type="submit"
                disabled={joining}
                className="primary-button w-full items-center justify-center gap-2"
              >
                {joining ? "코드 확인 중..." : "입장하기"}
                {!joining && (
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M5 12h14M13 6l6 6-6 6" />
                  </svg>
                )}
              </button>
            </form>
          </div>

          <div className="mx-auto grid w-full max-w-3xl gap-4 sm:grid-cols-3">
            {[
              {
                title: "직접 문제 만들기",
                desc: "내가 만드는 우리 반 퀴즈",
                bg: "bg-[var(--error)]",
                icon: (
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                  </svg>
                ),
              },
              {
                title: "실시간으로 함께 풀기",
                desc: "친구들과 바로바로 참여해요",
                bg: "bg-[var(--primary)]",
                icon: (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M8 5v14l11-7Z" />
                  </svg>
                ),
              },
              {
                title: "랭킹으로 더 재미있게",
                desc: "실시간 순위를 확인해요",
                bg: "bg-[var(--warning)] text-[#4a2c00]",
                icon: (
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M8 21h8" />
                    <path d="M12 17v4" />
                    <path d="M7 4h10v5a5 5 0 0 1-10 0Z" />
                    <path d="M17 5h3a3 3 0 0 1-3 4" />
                    <path d="M7 5H4a3 3 0 0 0 3 4" />
                  </svg>
                ),
              },
            ].map(({ title, desc, bg, icon }) => (
              <div
                key={title}
                className="flex flex-col items-center gap-3 rounded-[24px] bg-[var(--surface)] p-6 text-center"
              >
                <span
                  className={`inline-flex h-14 w-14 items-center justify-center rounded-full text-white ${bg}`}
                >
                  {icon}
                </span>
                <p className="display-font text-lg text-white">{title}</p>
                <p className="text-sm leading-6 text-[color:var(--foreground-muted)]">{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </div>

      {teacherModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="교사 로그인 방식 선택"
        >
          <button
            type="button"
            aria-label="닫기"
            onClick={() => {
              if (!guestStarting) setTeacherModalOpen(false);
            }}
            className="absolute inset-0 cursor-default bg-black/70"
          />
          <div className="relative w-full max-w-sm rounded-[28px] border border-white/10 bg-[var(--surface)] p-7 text-center shadow-2xl">
            <h2 className="display-font text-2xl text-white">교사로 시작하기</h2>
            <p className="mt-2 text-sm leading-6 text-[color:var(--foreground-muted)]">
              로그인 방식을 선택하세요.
            </p>

            <div className="mt-6 flex flex-col gap-3">
              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={guestStarting}
                className="primary-button w-full items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-60"
              >
                구글 계정으로 로그인
              </button>
              <button
                type="button"
                onClick={handleGuestStart}
                disabled={guestStarting}
                className="secondary-button w-full items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {guestStarting ? "시작하는 중..." : "게스트로 시작"}
              </button>
            </div>

            <p className="mt-4 text-xs leading-5 text-white/45">
              게스트는 로그인 없이 바로 시작할 수 있어요. 다만{" "}
              <span className="font-bold text-white/70">이 브라우저에서만</span> 유지되며,
              나중에 대시보드에서 구글 계정으로 저장할 수 있어요.
            </p>

            {teacherError && (
              <p className="status-banner mt-4 text-left text-xs" data-tone="error">
                {teacherError}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
