/* Story material for the idea helper (소재 도우미): places, events and ready-made themes, and the rules for
   drawing them at random. No AI is asked here; the lists below are all there is.

   TO ADD MATERIAL, add a line to a list. Each entry is "이름" or "이름 | 조건 조건 …".

   Places — conditions are facts about the place that some events need or cannot have:
     power      has electricity or lighting to lose (a blackout can happen)
     small      one room or one car: nobody gets lost in it
     coast      a shore or island someone can be washed up on
     noweather  rain cannot reach it (under the sea, in space, in a dream)

   Events and themes — conditions say when the entry may be offered:
     2+ / 3+    needs at least that many characters          solo   only for a single character
     race       needs a character who is not human (told from the cast's look, see NONHUMAN)
     need:TAG   only in places with that fact                 not:TAG  never in places with that fact

   Keep entries neutral: nothing that presumes a personality (a prankster) or a relationship (friends, lovers,
   rivals). The material is fitted to the characters, never the other way round. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MangaTopics = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const PLACE_LISTS = [
    ["일상", [
      "침실 | power small", "거실 | power small", "욕실 | power small", "주방 | power small", "호텔 | power", "카페 | power small",
      "도서관 | power", "공원", "체육관 | power small", "수영장 | power small", "온천 | power small", "놀이공원 | power",
      "영화관 | power small", "기차 | power small", "지하철 | power", "캠핑장", "산장 | power small", "박물관 | power",
      "쇼핑몰 | power", "옥상 | small", "지하실 | power small", "창고 | power small", "항구 | power", "수족관 | power",
      "학교 | power", "시장", "목욕탕 | power small", "편의점 | power small", "버스 정류장 | small", "등대 | power small",
    ]],
    ["자연", [
      "해변 | coast", "깊은 바닷속 | noweather", "해저 동굴 | noweather", "무인도 | coast", "숲", "정글 | coast", "사막", "설산",
      "폭포", "호수", "강", "화산섬 | coast", "늪지대", "얼어붙은 호수", "산속 동굴", "꽃밭", "절벽 위 초원", "대나무 숲",
    ]],
    ["판타지", [
      "마법 상점 | small", "고대 신전", "지하 미궁", "버려진 성", "마법 호텔 | power", "신비한 숲", "마법 도서관 | power",
      "하늘섬", "지하 도시 | power", "해저 왕국 | noweather", "정령의 숲", "마법 학교 | power", "꿈속 세계 | noweather", "이세계",
      "시간의 방 | small noweather", "숨겨진 유적", "용의 둥지", "떠다니는 시장", "거인의 정원", "버섯 마을",
    ]],
    ["SF·미스터리", [
      "폐쇄된 연구소 | power", "우주선 | power noweather", "낯선 행성", "비밀 기지 | power", "우주 정거장 | power noweather",
      "가상현실 공간 | noweather", "폐쇄된 수족관 | power", "버려진 공장 | power", "무인 시설 | power", "미래 도시 | power",
      "평행세계", "자동화 실험실 | power", "정체불명의 건축물", "심해 기지 | power noweather", "버려진 놀이공원 | power",
    ]],
  ];

  const EVENT_LISTS = [
    ["몸·능력 변화", [
      "종족 변신", "신체 크기 변화", "감각 변화", "투명화", "분신 생성", "종족 본능 발현 | race", "새로운 능력 획득",
      "신체 교환 | 2+", "감각 공유 | 2+", "체온 변화", "목소리 변화", "몸이 가벼워짐", "그림자가 따로 움직임",
      "동물의 말이 들림",
    ]],
    ["마법·초현실", [
      "마법 사고", "정체불명의 물약", "저주", "소원 성취", "시간 반복", "시간 정지", "순간이동", "공간 왜곡", "중력 변화",
      "꿈과 현실의 연결", "살아 움직이는 그림자", "감정에 반응하는 마법", "고대 유물 작동", "속마음이 들리는 마법 | 2+",
      "거짓말을 못 하는 마법 | 2+", "서로의 기억 공유 | 2+", "꿈 공유 | 2+", "물건이 살아 움직임", "말한 대로 이루어짐",
      "떨어질 수 없게 됨 | 2+",
    ]],
    ["발견·탐험", [
      "정체불명의 물건 발견", "신비한 생물 발견", "숨겨진 공간 발견", "의문의 암호 발견", "수상한 편지 발견", "비밀 통로 발견",
      "새로운 세계 발견", "정체불명의 신호 발견", "잃어버린 물건 발견", "의문의 초대장", "오래된 지도 발견", "낯선 알 발견",
      "주인 없는 일기장 발견", "종족 간 차이 발견 | 2+ race",
    ]],
    ["환경·상황", [
      "폭우로 인한 고립 | not:noweather", "갑작스러운 정전 | need:power", "예상치 못한 자연현상", "무인도 표류 | need:coast",
      "길을 잃음 | not:small", "탈출해야 하는 공간", "기억 상실", "의문의 사건 발생", "예상치 못한 실험 결과",
      "예상치 못한 내기 | 2+", "사라진 물건 찾기", "문이 열리지 않음", "갑자기 아무도 없음", "하루만 주어진 임무",
    ]],
  ];

  /* Ready-made themes: a whole subject in one phrase, used on its own (no place or event is drawn with it). */
  const THEME_LISTS = [
    ["혼자일 때", [
      "분신과 마주친 하루 | solo", "살아 움직이는 그림자 | solo", "이상한 꿈 | solo", "마법의 거울 | solo", "투명화 | solo",
      "무인 연구소 | solo", "기억 상실 | solo", "나만 깨어 있는 세계 | solo", "미래의 나에게서 온 편지 | solo",
      "말을 거는 물건 | solo",
    ]],
    ["둘 이상", [
      "감각 공유 | 2+", "신체 교환 | 2+", "공동 마법 실험 | 2+", "예상치 못한 내기 | 2+", "꿈 공유 | 2+",
      "속마음이 들리는 마법 | 2+", "거짓말을 못 하는 마법 | 2+", "공동 탐험 | 2+", "서로의 기억 공유 | 2+",
      "공동으로 해결해야 하는 저주 | 2+", "종족 간 차이 발견 | 2+ race", "떨어질 수 없게 된 하루 | 2+",
      "서로의 목소리가 바뀜 | 2+", "한 사람만 기억하는 어제 | 2+",
    ]],
    ["셋 이상", [
      "한 명만 다른 것을 본다 | 3+", "편을 나눠야 하는 놀이 | 3+", "소원은 하나만 이루어진다 | 3+",
      "차례로 겪는 마법 | 3+", "길이 여러 갈래로 갈린다 | 3+", "한 명씩 맡은 열쇠 | 3+",
    ]],
    ["누구나", [
      "슬라임 동굴 탐험", "수상한 온천", "정체불명의 물약", "종족 변신", "감각 변화", "수중 유적 탐험", "신체 크기 변화",
      "종족 본능 발현 | race", "신비한 해변", "마법의 방", "랜덤 마법 자판기", "신비한 식물 발견", "소원 성취 유물", "시간 반복",
      "정체불명의 생물 발견", "숨겨진 공간 발견", "중력 변화", "공간 왜곡", "꿈과 현실의 연결", "고대 유물 작동",
      "예상치 못한 순간이동", "마법의 열매", "저주받은 장신구", "예상치 못한 마법 사고", "수상한 물건 발견",
      "미스터리 사건 해결", "의문의 암호 발견", "탈출해야 하는 공간", "의문의 초대장", "사라진 물건 찾기", "미지의 세계 탐험",
      "갑작스러운 환경 변화", "정체불명의 신호 발견", "특별한 능력의 발견", "폭우로 인한 고립", "이세계 전이", "무인도 표류",
      "비밀 발견", "하루만 열리는 가게", "멈춰 버린 시계탑", "밤에만 나타나는 길", "주인을 찾는 열쇠",
    ]],
  ];

  /* Words in a character's name or look that mean "not human". Add words freely. */
  const NONHUMAN =
    /furry|anthro|kemono|animal ears|\btail\b|\bscales?\b|\bfins?\b|\bfur\b|\bfangs?\b|\bhorns?\b|\bwings?\b|monster|beast|dragon|shark|wolf|fox|\bcat\b|\bdog\b|rabbit|bunny|\bbird\b|\bfish\b|octopus|tentacle|slime|demon|\belf\b|yordle|orc|goblin|fairy|mermaid|merman|robot|android|alien|ghost|vampire|werewolf|lizard|reptile|insect|수인|퍼리|몬스터|괴물|드래곤|용족|상어|늑대|여우|고양이|강아지|토끼|문어|슬라임|악마|엘프|요들|오크|고블린|요정|인어|로봇|안드로이드|외계인|유령|흡혈귀|정령|종족/i;
  /* In the free text about personality and relations only words that name a species count: "likes cats" is
     not a cat. */
  const NONHUMAN_SAID = /furry|anthro|kemono|수인|퍼리|몬스터|괴물|드래곤|용족|슬라임|악마|엘프|요들|오크|고블린|요정|인어|로봇|안드로이드|외계인|유령|흡혈귀|정령|종족/i;

  const PLACE_TAGS = ["power", "small", "coast", "noweather"];
  function parse(lists, kind) {
    const out = [];
    for (const [group, entries] of lists)
      for (const entry of entries) {
        const [name, rest = ""] = entry.split("|").map((s) => s.trim()),
          words = rest.split(/\s+/).filter(Boolean),
          item = { name, group };
        if (kind === "place") item.tags = words;
        else {
          item.min = words.includes("3+") ? 3 : words.includes("2+") ? 2 : 1;
          item.max = words.includes("solo") ? 1 : Infinity;
          item.race = words.includes("race");
          item.need = words.filter((w) => w.startsWith("need:")).map((w) => w.slice(5));
          item.not = words.filter((w) => w.startsWith("not:")).map((w) => w.slice(4));
        }
        out.push(item);
      }
    return out;
  }
  const PLACES = parse(PLACE_LISTS, "place"),
    EVENTS = parse(EVENT_LISTS, "event"),
    THEMES = parse(THEME_LISTS, "theme");
  const byName = (list) => new Map(list.map((x) => [x.name, x])),
    PLACE = byName(PLACES),
    EVENT = byName(EVENTS),
    THEME = byName(THEMES);

  /* Who the idea is for: how many characters, and whether one of them is not human. */
  const nonhuman = (c) => NONHUMAN.test([c?.name, c?.look].filter(Boolean).join(" ")) || NONHUMAN_SAID.test([c?.personality, c?.relation].filter(Boolean).join(" "));
  const context = (cast) => {
    const people = (Array.isArray(cast) ? cast : []).filter((c) => c && c.kind !== "prop");
    return { count: people.length, race: people.some(nonhuman) };
  };
  /* An entry is offered when the characters can carry it. With nobody registered, anything one person could
     do is offered: the writer then tells it about an unnamed lead. */
  const offered = (item, ctx) => {
    const n = Math.max(1, ctx?.count || 0);
    return n >= item.min && n <= item.max && (!item.race || !!ctx?.race);
  };
  /* A place and an event go together unless the event needs a fact the place lacks, or the place has one the
     event cannot have (a blackout in a forest, being lost in a bedroom, rain under the sea). */
  function fits(placeName, eventName) {
    const place = PLACE.get(placeName),
      event = EVENT.get(eventName);
    if (!place || !event) return false;
    return event.need.every((t) => place.tags.includes(t)) && !event.not.some((t) => place.tags.includes(t));
  }
  const events = (ctx, place = "") => EVENTS.filter((e) => offered(e, ctx) && (!place || fits(place, e.name)));
  const places = (event = "") => PLACES.filter((p) => !event || fits(p.name, event));
  const themes = (ctx) => THEMES.filter((t) => offered(t, ctx));

  const one = (list, avoid, random) => {
    const others = list.filter((x) => x.name !== avoid),
      from = others.length ? others : list;
    return from.length ? from[Math.min(from.length - 1, Math.floor(random() * from.length))].name : "";
  };
  /* Draws again. what: "all" (whatever is not locked), "place" or "event" (that one, lock or not).
     The result always goes together and can be carried by the characters, and differs from what was shown
     whenever there is anything else to show. A locked side never changes. */
  function roll(pick, ctx, what = "all", random = Math.random) {
    let place = PLACE.has(pick?.place) ? pick.place : "",
      event = EVENT.has(pick?.event) && offered(EVENT.get(pick.event), ctx) ? pick.event : "";
    const newPlace = what === "place" || (what === "all" && !pick?.lockPlace) || !place,
      newEvent = what === "event" || (what === "all" && !pick?.lockEvent) || !event;
    if (newPlace && newEvent) {
      place = one(places(), place, random);
      event = one(events(ctx, place), event, random);
    } else if (newPlace) place = one(places(event), place, random);
    else if (newEvent) event = one(events(ctx, place), event, random);
    return { place, event };
  }
  /* Keeps a pick usable after the cast changed or one side was chosen by hand: `keep` ("place" or "event") is
     the side to leave alone; the other is drawn again only if the two no longer go together. */
  function settle(pick, ctx, keep = "", random = Math.random) {
    let place = PLACE.has(pick?.place) ? pick.place : "",
      event = EVENT.has(pick?.event) && offered(EVENT.get(pick.event), ctx) ? pick.event : "";
    if (!place && !event) return roll({}, ctx, "all", random);
    if (!place) return { place: one(places(event), "", random), event };
    if (!event) return { place, event: one(events(ctx, place), pick?.event, random) };
    if (fits(place, event)) return { place, event };
    return keep === "event" || (keep !== "place" && pick?.lockEvent && !pick?.lockPlace)
      ? { place: one(places(event), place, random), event }
      : { place, event: one(events(ctx, place), event, random) };
  }
  const theme = (current, ctx, random = Math.random) => one(themes(ctx), current, random);
  const themeOffered = (name, ctx) => THEME.has(name) && offered(THEME.get(name), ctx);
  /* For lists on screen: [[group, [names]]], groups without entries left out. */
  const grouped = (items) => {
    const out = [];
    for (const item of items) {
      let g = out.find((x) => x[0] === item.group);
      if (!g) out.push((g = [item.group, []]));
      g[1].push(item.name);
    }
    return out;
  };

  return { PLACES, EVENTS, THEMES, PLACE_TAGS, NONHUMAN, context, nonhuman, offered, fits, places, events, themes, roll, settle, theme, themeOffered, grouped };
});
