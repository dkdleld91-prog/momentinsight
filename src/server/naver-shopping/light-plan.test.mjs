import assert from "node:assert/strict";
import test from "node:test";

import { lightNotFoundMessage, lightRetryAt, lightTwiceDaily, nextLightCheckAt } from "./light-plan.mjs";

const kst = (text) => new Date(`${text}:00+09:00`);
const show = (iso) => new Date(Date.parse(iso) + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " ");

test("순위가 있으면 아침 · 저녁, 없으면 다음 날 아침", () => {
  const twice = { twice: true };
  assert.equal(show(nextLightCheckAt(12, kst("2027-01-05T08:40"), twice)), "2027-01-05 18:00");
  assert.equal(show(nextLightCheckAt(12, kst("2027-01-05T18:20"), twice)), "2027-01-06 08:00");
  assert.equal(show(nextLightCheckAt(200, kst("2027-01-05T14:10"), twice)), "2027-01-05 18:00");
  assert.equal(show(nextLightCheckAt(201, kst("2027-01-05T08:40"), twice)), "2027-01-06 08:00");
  assert.equal(show(nextLightCheckAt(null, kst("2027-01-05T08:40"), twice)), "2027-01-06 08:00");
  // 방금 잰 것을 한 시간 안에 또 재지 않는다
  assert.equal(show(nextLightCheckAt(12, kst("2027-01-05T17:30"), twice)), "2027-01-06 08:00");
  assert.equal(show(nextLightCheckAt(12, kst("2027-01-05T00:30"), twice)), "2027-01-05 08:00");
});

test("처음 며칠은 순위가 있어도 하루 한 번", () => {
  assert.equal(show(nextLightCheckAt(12, kst("2027-01-02T08:40"), { twice: false })), "2027-01-03 08:00");
  const env = { MI_NAVER_SHOPPING_TWICE_DAILY_FROM: "2027-01-05" };
  assert.equal(lightTwiceDaily(kst("2027-01-04T23:59"), env), false);
  assert.equal(lightTwiceDaily(kst("2027-01-05T00:00"), env), true);
  for (const bad of ["", "내일", "2027-1-5"]) assert.equal(lightTwiceDaily(kst("2028-01-01T00:00"), { MI_NAVER_SHOPPING_TWICE_DAILY_FROM: bad }), false);
});

test("못 잰 것은 2시간 뒤 한 번만 더, 그다음은 다음 자리로", () => {
  const twice = { twice: true };
  assert.equal(show(lightRetryAt(0, 12, kst("2027-01-05T09:00"), twice)), "2027-01-05 11:00");
  assert.equal(show(lightRetryAt(1, 12, kst("2027-01-05T11:00"), twice)), "2027-01-05 18:00");
  assert.equal(show(lightRetryAt(0, null, kst("2027-01-05T23:00"), twice)), "2027-01-06 08:00");
  assert.equal(show(lightRetryAt(0, 12, kst("2027-01-05T16:30"), twice)), "2027-01-05 18:00");
});

test("확인한 만큼만 말한다", () => {
  assert.equal(lightNotFoundMessage({ depth: 80, end: "depth" }, 80), "80위까지 확인했지만 대상 상품을 찾지 못했습니다.");
  assert.equal(lightNotFoundMessage({ depth: 200, end: "market_end" }, 55), "이 검색어에 나온 상품 55개를 모두 확인했지만 대상 상품을 찾지 못했습니다.");
});
