// 화면 시험대용 '챗GPT·제미나이 매일 묻기' 예시 자료. 업체 이름·주소·답 글·숫자 모두 지어낸 값이다(실제 답이 아니다).
// 진짜 핸들러가 이 줄들을 읽어 화면 자료(site.auto)를 만든다 — 숫자는 서버 규칙(ai-auto.mjs)이 센다.
//  · 예시 광고주 A: 28일째 켜짐(이름이 꽤 나옴 · 못 받은 답 2 · 기다리는 답 2 · 12.08 챗GPT 새 버전)
//  · 예시 광고주 B: 3일째(모으는 중)   · 예시 광고주 C: 28일째인데 한 번도 안 나옴   · 예시 광고주 E: 어제 끔(지난 숫자는 남음)
//  · 나머지: 시작 전
const DAY_MS = 86_400_000;
const AIS = ["chatgpt", "gemini"];
const RIVALS = ["보기공방", "가람상회", "나무결공방", "다온상점", "한결상회", "솔빛공방"];
const PLACES = ["blog.example.com", "review.example.net", "cafe.example.org", "news.example.com", "guide.example.net"];
const addDays = (day, count) => new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);
const stampOf = (day, slot) => new Date(`${day}T${slot === "am" ? "06" : "18"}:10:00+09:00`).toISOString();

const PLANS = {
  a: { days: 28, state: "on", named: { chatgpt: [13, 9, 5, 2, 1], gemini: [5, 4, 2, 1, 0] }, gaps: true, newModelOn: "2026-12-08" },
  b: { days: 3, state: "on", named: { chatgpt: [1, 1, 0, 0, 0], gemini: [0, 0, 0, 0, 0] } },
  c: { days: 28, state: "on", named: { chatgpt: [0, 0, 0, 0, 0], gemini: [0, 0, 0, 0, 0] } },
  e: { days: 27, state: "stopped", endBack: 1, named: { chatgpt: [7, 5, 3, 2, 1], gemini: [3, 2, 1, 1, 0] } },
};

/** sites: [{ letter, id, name, host, questions }] · today: 한국 날짜. → { aiSettings, aiAsks } (createMemoryStore 의 씨앗) */
export function aiSampleSeed({ today, sites }) {
  const aiSettings = [];
  const aiAsks = [];
  for (const [siteIndex, site] of sites.entries()) {
    const plan = PLANS[site.letter];
    if (!plan || !site.questions.length) continue;
    const end = addDays(today, -(plan.endBack ?? 0));
    const start = addDays(end, -(plan.days - 1));
    aiSettings.push({
      property_id: site.id, names: [site.name], state: plan.state, stopped_on: plan.state === "stopped" ? end : null,
      started_at: stampOf(start, "am"), created_at: stampOf(start, "am"), updated_at: stampOf(end, "am"),
    });
    let serial = 0;
    for (const ai of AIS) {
      for (const [q, question] of site.questions.entries()) {
        // 이 질문의 요청들(오래된 것부터). 오늘 오후 묶음은 아직 돌지 않았다(시험대의 '지금'은 오전 9시).
        const turns = [];
        for (let back = plan.days - 1; back >= 0; back -= 1) {
          const day = addDays(end, -back);
          turns.push([day, "am"]);
          if (!(day === today)) turns.push([day, "pm"]);
        }
        const target = plan.named[ai][q] ?? 0;
        for (const [k, [day, slot]] of turns.entries()) {
          serial += 1;
          const named = Math.floor(((k + 1) * target) / turns.length) > Math.floor((k * target) / turns.length);
          const cited = named && ai === "chatgpt" && k % 3 !== 2;
          const rivals = [RIVALS[(k + q) % RIVALS.length], RIVALS[(k + q + 2) % RIVALS.length], ...(k % 4 === 0 ? [RIVALS[(k + q + 3) % RIVALS.length]] : [])];
          const praise = `${site.name}: 상담이 꼼꼼하고 사후 관리가 좋다는 평이 있습니다.`;
          const answer = [
            `${question}에 맞는 곳을 몇 군데 골라 보았습니다.`,
            "",
            ...rivals.map((name, index) => `${name}: ${["후기가 많고 상담이 빠릅니다.", "가격대가 다양해 비교하기 좋습니다.", "작은 주문도 받는 곳입니다."][index]}`),
            ...(named ? [praise] : []),
            "",
            "고르기 전에 견적과 일정, 사후 관리 범위를 꼭 확인해 보세요.",
          ].join("\n");
          const sources = [
            ...(cited ? [{ url: `https://${site.host}/service`, domain: site.host }] : []),
            ...[0, 1].map((step) => PLACES[(k + q + step) % PLACES.length]).map((domain) => ({ url: `https://${domain}/post/${(k % 7) + 1}`, domain })),
          ];
          let status = "done";
          if (plan.gaps && ((ai === "gemini" && q === 1 && k === 19) || (ai === "chatgpt" && q === 3 && k === 34))) status = "missed";
          if (plan.gaps && ai === "chatgpt" && q >= 3 && day === today) status = "sent";
          const done = status === "done";
          aiAsks.push({
            id: `a${siteIndex}${AIS.indexOf(ai)}00000-0000-4000-8000-${String(serial).padStart(12, "0")}`,
            property_id: site.id, day, slot, ai, question, attempt: 0, status,
            vendor_id: `sample-${siteIndex}-${serial}`, cost: 0.0012, sent_at: stampOf(day, slot), done_at: status === "sent" ? null : stampOf(day, slot),
            named: done ? named : null, cited: done ? cited : null, sources_ok: done ? true : null,
            model: done ? (ai === "gemini" ? "예시판-가" : plan.newModelOn && day >= plan.newModelOn ? "예시판-2" : "예시판-1") : null,
            excerpt: done ? (named ? praise : `${question}에 맞는 곳을 몇 군데 골라 보았습니다.`) : null,
            answer: done ? answer : null, sources: done ? sources : null,
            brands: done ? [...rivals, ...(named ? [site.name] : [])] : null,
            created_at: stampOf(day, slot),
          });
        }
      }
    }
  }
  return { aiSettings, aiAsks };
}
