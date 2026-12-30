// JAVA_TOOL_OPTIONS="-Duser.language=en -Duser.country=US" npx firebase-tools emulators:exec --only firestore --project demo-jihoot "node --test tests/roster.rules.mjs"
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { deleteApp, initializeApp } from "firebase/app";
import {
  collection, connectFirestoreEmulator, doc, getDocFromServer, getDocsFromServer,
  getFirestore, onSnapshot, orderBy, query, serverTimestamp, setDoc, updateDoc,
} from "firebase/firestore";

function checkDenied(error) {
  assert.equal(error.code, "permission-denied");
  // 에뮬레이터는 게임 문서를 참조하면 중간 평가 메시지도 붙인다.
  // #45의 null 오류 없이 최종 조건이 false로 결정됐는지 확인한다.
  assert.doesNotMatch(error.message, /null value error/i);
  assert.match(error.message, /false for '(list|get)'/);
  return true;
}

test("게임 시작 시 9팀의 명단 접근만 평가 오류 없이 닫힌다", { timeout: 30000 }, async t => {
  const address = process.env.FIRESTORE_EMULATOR_HOST;
  assert.match(address ?? "", /^(127\.0\.0\.1|localhost):\d+$/, "로컬 Firestore 에뮬레이터가 필요합니다.");
  const code = randomUUID();
  function client(uid) {
    const app = initializeApp({ projectId: "demo-jihoot" }, uid);
    t.after(() => deleteApp(app));
    const db = getFirestore(app);
    connectFirestoreEmulator(db, "127.0.0.1", Number(address.split(":")[1]), {
      mockUserToken: { sub: uid, user_id: uid },
    });
    const game = doc(db, "games", code);
    const player = id => doc(game, "players", id);
    const roster = query(collection(game, "players"), orderBy("joinedAt"));
    return { uid, game, player, roster };
  }

  const host = client("teacher");
  const teams = Array.from({ length: 9 }, (_, i) => client(`team-${i}`));
  await setDoc(host.game, { teacherUid: host.uid, status: "lobby", currentQuestionIndex: -1 });
  await Promise.all(teams.map(({ uid, player }) =>
    setDoc(player(uid), { joinedAt: serverTimestamp(), totalScore: 0 })));

  // 화면 전환이 늦어져 명단 구독이 남아 있어도 점수는 전달되면 안 된다.
  const listeners = teams.map(({ game, roster }) => {
    const ready = Promise.withResolvers();
    const closed = Promise.withResolvers();
    const started = Promise.withResolvers();
    const stopRoster = onSnapshot(roster, { includeMetadataChanges: true }, snapshot => {
      if (snapshot.docs.some(row => row.data().totalScore > 0)) closed.resolve(null);
      if (!snapshot.metadata.fromCache) ready.resolve(snapshot.size);
    }, error => {
      ready.reject(error);
      closed.resolve(error);
    });
    const stopGame = onSnapshot(game, snapshot => {
      if (snapshot.data()?.status === "active") started.resolve(snapshot.data().currentQuestionIndex);
    }, started.reject);
    t.after(() => { stopRoster(); stopGame(); });
    return { ready: ready.promise, closed: closed.promise, started: started.promise };
  });
  for (const listener of listeners) assert.equal(await listener.ready, teams.length);
  await updateDoc(host.game, { status: "active", currentQuestionIndex: 0 });
  for (const listener of listeners) assert.equal(await listener.started, 0);
  assert.equal((await getDocsFromServer(host.roster)).size, teams.length);
  await updateDoc(host.player(teams[0].uid), { totalScore: 5 });
  for (const listener of listeners) {
    const error = await listener.closed;
    assert.ok(error, "명단 구독에 게임 중 점수가 전달됐습니다.");
    checkDenied(error);
  }
  await Promise.all(teams.map(async ({ uid, player, roster }, i) => {
    await assert.rejects(getDocsFromServer(roster), checkDenied);
    await assert.rejects(getDocFromServer(player(teams[(i + 1) % teams.length].uid)), checkDenied);
    assert.equal((await getDocFromServer(player(uid))).data().totalScore, i === 0 ? 5 : 0);
    await setDoc(doc(player(uid), "answers", "0"), {
      choiceId: "a", answeredAt: serverTimestamp(), isCorrect: null, pointsEarned: null,
    });
  }));
  await updateDoc(host.game, { status: "finished" });
  for (const team of teams) assert.equal((await getDocsFromServer(team.roster)).size, teams.length);
});
