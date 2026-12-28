import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getCountFromServer,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore'
import { db } from '@/lib/firebase/client'
import type { Choice, Question } from '@/types/firestore'

export type QuestionWithId = Question & { id: string }

function questionBankRef(roomId: string) {
  return collection(db, 'rooms', roomId, 'questionBank')
}

export function buildChoices(texts: string[]): Choice[] {
  return texts.map((text, index) => ({ id: `c${index}`, text }))
}

export function subscribeToQuestionBank(
  roomId: string,
  callback: (questions: QuestionWithId[]) => void,
  options?: { waitForServer?: boolean; onError?: (error: Error) => void },
) {
  const q = query(questionBankRef(roomId), orderBy('createdAt', 'desc'))
  const waitForServer = options?.waitForServer ?? false
  // 채점 과정에서 일부 문서만 캐시에 남을 수 있다. 최초 서버 확인은
  // 내용이 같아도 도착하도록 메타데이터 변경을 함께 구독한다.
  return onSnapshot(q, { includeMetadataChanges: waitForServer }, (snapshot) => {
    if (waitForServer && snapshot.metadata.fromCache) return
    callback(snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as Question) })))
  }, options?.onError)
}

export function createTeacherQuestion(
  roomId: string,
  input: { text: string; choices: Choice[]; correctChoiceId: string },
) {
  return addDoc(questionBankRef(roomId), {
    text: input.text,
    choices: input.choices,
    correctChoiceId: input.correctChoiceId,
    createdBy: 'teacher',
    authorUid: null,
    authorNickname: null,
    status: 'approved',
    createdAt: serverTimestamp(),
    reviewedAt: serverTimestamp(),
  })
}

export function submitStudentQuestion(
  roomId: string,
  input: {
    text: string
    choices: Choice[]
    correctChoiceId: string
    authorUid: string
    authorNickname: string
  },
) {
  return addDoc(questionBankRef(roomId), {
    text: input.text,
    choices: input.choices,
    correctChoiceId: input.correctChoiceId,
    createdBy: 'student',
    authorUid: input.authorUid,
    authorNickname: input.authorNickname,
    status: 'pending',
    createdAt: serverTimestamp(),
    reviewedAt: null,
  })
}

export function updateQuestion(
  roomId: string,
  questionId: string,
  patch: Partial<Pick<Question, 'text' | 'choices' | 'correctChoiceId'>>,
) {
  return updateDoc(doc(db, 'rooms', roomId, 'questionBank', questionId), patch)
}

export function deleteQuestion(roomId: string, questionId: string) {
  return deleteDoc(doc(db, 'rooms', roomId, 'questionBank', questionId))
}

export function approveQuestion(roomId: string, questionId: string) {
  return updateDoc(doc(db, 'rooms', roomId, 'questionBank', questionId), {
    status: 'approved',
    reviewedAt: serverTimestamp(),
  })
}

export function rejectQuestion(roomId: string, questionId: string) {
  return updateDoc(doc(db, 'rooms', roomId, 'questionBank', questionId), {
    status: 'rejected',
    reviewedAt: serverTimestamp(),
  })
}

export type RoomQuestionStats = { total: number; pending: number; rejected: number }

// Aggregate counts for a room card (문제 수 / 승인 대기 / 검토 필요). Uses server
// count aggregation so it's cheap even across many rooms — a one-shot snapshot,
// not a live subscription.
export async function getRoomQuestionStats(roomId: string): Promise<RoomQuestionStats> {
  const base = questionBankRef(roomId)
  const [total, pending, rejected] = await Promise.all([
    getCountFromServer(base),
    getCountFromServer(query(base, where('status', '==', 'pending'))),
    getCountFromServer(query(base, where('status', '==', 'rejected'))),
  ])
  return {
    total: total.data().count,
    pending: pending.data().count,
    rejected: rejected.data().count,
  }
}
