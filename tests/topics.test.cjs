/* Unit tests for the idea helper's material (topics.js): the lists themselves, who an entry is offered to,
   which place and event go together, and drawing at random with locks. */
const assert = require("node:assert/strict");
const M = require("../topics.js");
let checks = 0;
const ok = (v, m) => (checks++, assert.ok(v, m));
const eq = (a, b, m) => (checks++, assert.deepEqual(a, b, m));
// a repeatable random source
const seeded = (seed) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0), seed / 4294967296);
const names = (list) => list.map((x) => x.name);

// ---- the lists
for (const [label, list] of [["places", M.PLACES], ["events", M.EVENTS], ["themes", M.THEMES]]) {
  eq(names(list).filter((n, i, all) => all.indexOf(n) !== i), [], `no ${label} entry is listed twice`);
  ok(list.every((x) => x.name && x.name === x.name.trim() && x.name.length <= 24 && x.group), `${label} have short names and a group`);
}
ok(M.PLACES.length >= 80 && M.EVENTS.length >= 60 && M.THEMES.length >= 70, `plenty of material: ${M.PLACES.length} places, ${M.EVENTS.length} events, ${M.THEMES.length} themes`);
ok(M.PLACES.every((p) => p.tags.every((t) => M.PLACE_TAGS.includes(t))), "places only carry known facts");
ok(M.EVENTS.every((e) => [...e.need, ...e.not].every((t) => M.PLACE_TAGS.includes(t))), "events only ask about known facts");
eq([...new Set(M.PLACES.map((p) => p.group))], ["일상", "자연", "판타지", "SF·미스터리"], "places come in four kinds");
// nothing that presumes a personality or a relationship
const presumes = /장난꾸러기|소꿉친구|연인|앙숙|라이벌|짝사랑|친구에서|원수|커플|남매|형제|자매/;
eq([...M.EVENTS, ...M.THEMES].filter((x) => presumes.test(x.name)).map((x) => x.name), [], "no entry presumes a personality or a relationship");
for (const n of ["폐쇄된 연구소", "해저 왕국", "침실", "무인도"]) ok(M.PLACES.some((p) => p.name === n), `place from the request is there: ${n}`);
for (const n of ["정체불명의 물약", "신체 교환", "감각 공유", "폭우로 인한 고립", "갑작스러운 정전"]) ok(M.EVENTS.some((e) => e.name === n), `event from the request is there: ${n}`);
for (const n of ["슬라임 동굴 탐험", "마법의 거울", "신체 교환", "거짓말을 못 하는 마법", "의문의 초대장"]) ok(M.THEMES.some((t) => t.name === n), `theme from the request is there: ${n}`);

// ---- who an entry is offered to
const human = { id: 1, name: "민우", kind: "character", look: "boy, short white hair" },
  shark = { id: 2, name: "무샤", kind: "character", look: "shark furry, grey skin" },
  third = { id: 3, name: "하람", kind: "character", look: "girl, long hair", personality: "고양이를 좋아함" },
  rod = { id: 4, name: "낚싯대", kind: "prop", look: "fishing rod" };
eq([M.context([]), M.context([human]), M.context([human, rod]), M.context([human, shark, rod]), M.context([human, third])],
  [{ count: 0, race: false }, { count: 1, race: false }, { count: 1, race: false }, { count: 2, race: true }, { count: 2, race: false }],
  "characters are counted without props; a species is read from the look, and liking cats does not make a cat");
eq([M.nonhuman({ name: "루", personality: "늑대 수인이라 귀가 밝다" }), M.nonhuman({ name: "지수", look: "girl, holding fishing rod" }), M.nonhuman({ name: "피즈", look: "blue yordle, fins" })], [true, false, true], "수인 in the personality counts; a fishing rod is not a fish");
const solo = M.context([human]), duo = M.context([human, third]), duoRace = M.context([human, shark]), trio = M.context([human, third, shark]);
const offeredEvents = (ctx) => names(M.events(ctx));
ok(!offeredEvents(solo).includes("신체 교환") && !offeredEvents(solo).includes("감각 공유") && !offeredEvents(solo).includes("속마음이 들리는 마법") && offeredEvents(solo).includes("정체불명의 물약"),
  "one character: events that need a partner are left out");
ok(offeredEvents(duo).includes("신체 교환") && offeredEvents(duo).includes("감각 공유"), "two characters: they are offered");
ok(!offeredEvents(duo).includes("종족 본능 발현") && !offeredEvents(duo).includes("종족 간 차이 발견") && offeredEvents(duoRace).includes("종족 본능 발현") && offeredEvents(duoRace).includes("종족 간 차이 발견"),
  "species events only when someone is not human");
ok(!offeredEvents(M.context([shark])).includes("종족 간 차이 발견") && offeredEvents(M.context([shark])).includes("종족 본능 발현"), "a difference between species needs two");
eq(offeredEvents(M.context([])), offeredEvents(solo), "with nobody registered, what one person could do is offered");
const themeGroups = (ctx) => M.grouped(M.themes(ctx)).map(([g]) => g);
eq([themeGroups(solo), themeGroups(duo), themeGroups(trio)], [["혼자일 때", "누구나"], ["둘 이상", "누구나"], ["둘 이상", "셋 이상", "누구나"]], "themes follow the number of characters: solo, two or more, three or more, and the ones for anybody");
ok(M.themes(solo).every((t) => t.min === 1) && M.themes(duo).every((t) => t.max > 1) && M.themes(trio).some((t) => t.min === 3) && !M.themes(duo).some((t) => t.min === 3), "no theme is offered to a cast it does not fit");
ok(M.themeOffered("마법의 거울", solo) && !M.themeOffered("마법의 거울", duo) && !M.themeOffered("신체 교환", solo) && !M.themeOffered("없는 주제", solo), "a chosen theme can be checked against the cast");

// ---- which place and event go together
eq([M.fits("침실", "무인도 표류"), M.fits("무인도", "무인도 표류"), M.fits("해변", "무인도 표류"), M.fits("도서관", "무인도 표류")], [false, true, true, false], "castaways need a shore");
eq([M.fits("숲", "갑작스러운 정전"), M.fits("폐쇄된 연구소", "갑작스러운 정전"), M.fits("우주선", "갑작스러운 정전")], [false, true, true], "a blackout needs electricity");
eq([M.fits("깊은 바닷속", "폭우로 인한 고립"), M.fits("우주 정거장", "폭우로 인한 고립"), M.fits("산장", "폭우로 인한 고립"), M.fits("꿈속 세계", "폭우로 인한 고립")], [false, false, true, false], "rain does not reach the sea floor, space or a dream");
eq([M.fits("침실", "길을 잃음"), M.fits("숲", "길을 잃음"), M.fits("지하 미궁", "길을 잃음")], [false, true, true], "nobody gets lost in one room");
eq([M.fits("폐쇄된 연구소", "정체불명의 물약"), M.fits("없는 곳", "저주"), M.fits("숲", "없는 사건")], [true, false, false], "ordinary pairs go together; unknown names never do");
ok(M.EVENTS.every((e) => M.places(e.name).length >= 4), "every event has several places it can happen in");
ok(M.PLACES.every((p) => M.events(solo, p.name).length >= 40), "every place has plenty of events for a single character");
ok(names(M.events(duo, "침실")).includes("신체 교환") && !names(M.events(duo, "침실")).includes("무인도 표류"), "the event list for a place leaves out what cannot happen there");
ok(names(M.places("갑작스러운 정전")).every((p) => M.fits(p, "갑작스러운 정전")) && !names(M.places("갑작스러운 정전")).includes("사막"), "and the place list for an event likewise");

// ---- drawing
let random = seeded(7);
let pick = M.roll({}, solo, "all", random);
ok(M.fits(pick.place, pick.event) && offeredEvents(solo).includes(pick.event), `a first draw gives a place and an event that go together: ${pick.place} + ${pick.event}`);
let same = 0, bad = 0, partner = 0;
for (let i = 0; i < 3000; i++) {
  const next = M.roll(pick, solo, "all", random);
  if (next.place === pick.place || next.event === pick.event) same++;
  if (!M.fits(next.place, next.event)) bad++;
  if (!offeredEvents(solo).includes(next.event)) partner++;
  pick = next;
}
eq([same, bad, partner], [0, 0, 0], "3000 draws for one character: never the same place or event twice in a row, always a pair that goes together, never an event that needs a partner");
// locks
pick = { place: "폐쇄된 연구소", event: "정체불명의 물약", lockPlace: true, lockEvent: false };
const seenEvents = new Set();
for (let i = 0; i < 400; i++) {
  const next = M.roll(pick, duo, "all", random);
  assert.equal(next.place, "폐쇄된 연구소"); assert.notEqual(next.event, pick.event); assert.ok(M.fits(next.place, next.event));
  seenEvents.add(next.event);
  pick = { ...pick, ...next };
}
checks++;
ok(seenEvents.size > 30 && !seenEvents.has("무인도 표류") && !seenEvents.has("종족 본능 발현"), `with the place locked only the event changes, among those that fit it (${seenEvents.size} different ones)`);
pick = { place: "숲", event: "갑작스러운 정전", lockPlace: false, lockEvent: true };
const seenPlaces = new Set();
for (let i = 0; i < 400; i++) {
  const next = M.roll(pick, duo, "all", random);
  assert.equal(next.event, "갑작스러운 정전"); assert.notEqual(next.place, pick.place); assert.ok(M.fits(next.place, next.event));
  seenPlaces.add(next.place);
  pick = { ...pick, ...next };
}
checks++;
ok(seenPlaces.size > 20 && !seenPlaces.has("숲") && !seenPlaces.has("사막"), `with the event locked only the place changes, among those it can happen in (${seenPlaces.size})`);
eq(M.roll({ place: "숲", event: "저주", lockPlace: true, lockEvent: true }, duo, "all", random), { place: "숲", event: "저주" }, "both locked: nothing changes");
let only = M.roll({ place: "숲", event: "저주", lockPlace: true, lockEvent: true }, duo, "event", random);
ok(only.place === "숲" && only.event !== "저주", "‘event only’ draws the event again");
only = M.roll({ place: "숲", event: "저주" }, duo, "place", random);
ok(only.event === "저주" && only.place !== "숲", "‘place only’ draws the place again");
only = M.roll({ place: "숲", event: "무인도 표류" }, duo, "place", random);
ok(M.fits(only.place, "무인도 표류"), `‘place only’ stays among places the event can happen in: ${only.place}`);
// a pick kept usable
eq(M.settle({ place: "숲", event: "저주" }, duo, "", random), { place: "숲", event: "저주" }, "a pick that still works is left alone");
let kept = M.settle({ place: "숲", event: "신체 교환", lockEvent: true }, solo, "", random);
ok(kept.place === "숲" && kept.event !== "신체 교환" && offeredEvents(solo).includes(kept.event), `when a character leaves, an event that needs a partner is drawn again even if locked: ${kept.event}`);
kept = M.settle({ place: "침실", event: "무인도 표류" }, duo, "event", random);
ok(kept.event === "무인도 표류" && M.fits(kept.place, kept.event), `an event chosen by hand moves the place if needed: ${kept.place}`);
kept = M.settle({ place: "침실", event: "무인도 표류" }, duo, "place", random);
ok(kept.place === "침실" && M.fits(kept.place, kept.event), `a place chosen by hand moves the event if needed: ${kept.event}`);
kept = M.settle({}, solo, "", random);
ok(kept.place && kept.event && M.fits(kept.place, kept.event), "an empty pick is filled");
kept = M.settle({ place: "지워진 장소", event: "저주" }, solo, "", random);
ok(kept.event === "저주" && M.fits(kept.place, "저주"), "a place that no longer exists is replaced");
// themes
let theme = "";
const seenThemes = new Set();
for (let i = 0; i < 300; i++) {
  const next = M.theme(theme, solo, random);
  assert.notEqual(next, theme); assert.ok(M.themeOffered(next, solo));
  seenThemes.add(next);
  theme = next;
}
checks++;
ok(seenThemes.size > 30, `a random theme is never the same twice in a row and fits the cast (${seenThemes.size} different ones)`);
eq(M.grouped([{ name: "a", group: "x" }, { name: "b", group: "y" }, { name: "c", group: "x" }]), [["x", ["a", "c"]], ["y", ["b"]]], "entries are grouped for the lists on screen");

console.log(`PASS: ${checks} idea-helper material assertions (lists, who is offered what, place and event pairs, draws with locks).`);
